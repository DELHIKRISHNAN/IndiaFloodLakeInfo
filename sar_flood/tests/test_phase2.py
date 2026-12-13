"""Synthetic-raster tests for Phase 2 preprocessing and thresholding (no real data needed)."""
import numpy as np
import pytest

from sar_flood.preprocess import block_mean, db_to_linear, lee_filter, linear_to_db, scene_name
from sar_flood.threshold import NODATA, flood_mask, otsu_threshold


def test_db_linear_roundtrip():
    db = np.array([-20.0, -10.0, 0.0, 3.0], dtype=np.float32)
    assert np.allclose(linear_to_db(db_to_linear(db)), db, atol=1e-5)
    assert np.isclose(db_to_linear(np.array([-10.0]))[0], 0.1)


def test_linear_to_db_nonpositive_is_nan():
    assert np.isnan(linear_to_db(np.array([0.0, -1.0], dtype=np.float32))).all()


def test_block_mean_ignores_nan_and_keeps_all_nan_blocks_nan():
    a = np.array([[1, 3, np.nan, np.nan],
                  [np.nan, 2, np.nan, np.nan]], dtype=np.float32)
    out = block_mean(a, 2)
    assert out.shape == (1, 2)
    assert out[0, 0] == pytest.approx(2.0)
    assert np.isnan(out[0, 1])


def test_lee_keeps_constant_image_and_reduces_speckle():
    flat = np.full((40, 40), 0.05, dtype=np.float32)
    assert np.allclose(lee_filter(flat, 5), 0.05)
    rng = np.random.default_rng(0)
    speckled = (0.05 * rng.exponential(1.0, (200, 200))).astype(np.float32)  # 1-look speckle
    filt = lee_filter(speckled, 5)
    assert filt.std() < 0.5 * speckled.std()
    assert filt.mean() == pytest.approx(speckled.mean(), rel=0.05)


def test_lee_preserves_nan():
    a = np.full((20, 20), 0.1, dtype=np.float32)
    a[5, 5] = np.nan
    out = lee_filter(a, 5)
    assert np.isnan(out[5, 5]) and np.isfinite(out[6, 6])


def test_otsu_splits_bimodal_water_land():
    rng = np.random.default_rng(1)
    water = rng.normal(-22, 1.5, 3000)
    land = rng.normal(-9, 1.5, 7000)
    t = otsu_threshold(np.concatenate([water, land, [np.nan]]), (-30, 0))
    assert -19 < t < -12


def test_otsu_rejects_empty():
    with pytest.raises(ValueError):
        otsu_threshold(np.array([np.nan]), (-30, 0))


def test_flood_mask_rules():
    #             new flood, was water already, permanent, steep, not dark, nodata
    post = np.array([[-20, -20, -20, -20, -8, np.nan]])
    pre = np.array([[-8, -19, -8, -8, -8, -8]])
    perm = np.array([[0, 0, 1, 0, 0, 0]], dtype=bool)
    steep = np.array([[0, 0, 0, 1, 0, 0]], dtype=bool)
    m = flood_mask(post, pre, -15.0, -3.0, perm, steep)
    assert m.tolist() == [[1, 0, 0, 0, 0, NODATA]]


def test_scene_name_strips_only_tile_suffix():
    assert scene_name("S1_CAU-2018-07_D092_pre_20180711-0000000000-0000023296.tif") == \
        "S1_CAU-2018-07_D092_pre_20180711"
    assert scene_name("S1_CAU-2018-07_D092_pre_20180711.tif") == "S1_CAU-2018-07_D092_pre_20180711"



def test_tiled_otsu_finds_water_threshold_when_water_is_rare():
    from sar_flood.threshold import tiled_otsu_threshold
    rng = np.random.default_rng(2)
    img = rng.normal(-9, 2.5, (400, 400))           # mostly land with texture
    img[:100, :50] = rng.normal(-22, 1.5, (100, 50))  # ~3% water, all in one tile
    t, kept, tested = tiled_otsu_threshold(img, (-30, 0), 100, 0.5, 0.8, 0.1)
    assert kept == 1 and tested == 16
    assert -19 < t < -12


def test_tiled_otsu_falls_back_when_no_bimodal_tile():
    from sar_flood.threshold import tiled_otsu_threshold
    rng = np.random.default_rng(3)
    img = rng.normal(-9, 2.5, (200, 200))
    t, kept, tested = tiled_otsu_threshold(img, (-30, 0), 100, 0.5, 0.8, 0.1)
    assert kept == 0 and tested == 4
    assert t == otsu_threshold(img, (-30, 0))


# --- Phase 3: Sen1Floods11 normalisation and Cauvery chips ---------------------------------------
import json
from pathlib import Path

from sar_flood.model import normalize as N

NOTEBOOK = Path(__file__).resolve().parents[1] / "notebooks" / "sar_unet_sen1floods11.ipynb"


def test_normalize_matches_official_formula():
    x = np.zeros((2, 2, 2), dtype=np.float32)
    x[0] = -50.0                     # clip floor -> 0 after rescale
    x[1] = 5.0                       # above clip ceiling 1 -> 1 after rescale
    x[1, 0, 0] = np.nan              # nan_to_num -> 0 dB -> 50/51
    out = N.normalize_s1(x)
    assert np.allclose(out[0], (0 - N.MEAN[0]) / N.STD[0])
    assert np.allclose(out[1, 1, 1], (1 - N.MEAN[1]) / N.STD[1])
    assert np.isclose(out[1, 0, 0], (50 / 51 - N.MEAN[1]) / N.STD[1])


def test_label_to_target_ignores_nodata():
    assert N.label_to_target(np.array([-1, 0, 1])).tolist() == [N.IGNORE_INDEX, 0, 1]


def test_notebook_constants_match_module():
    src = "".join(c["source"] for c in json.loads(NOTEBOOK.read_text(encoding="utf-8"))["cells"])
    for line in (f"CLIP_DB = {N.CLIP_DB}", f"MEAN = {N.MEAN}", f"STD = {N.STD}",
                 f"IGNORE_INDEX = {N.IGNORE_INDEX}", f"CLASS_WEIGHTS = {N.CLASS_WEIGHTS}"):
        assert line in src, line


def test_chip_origins_keeps_only_valid_chips():
    from sar_flood.chips import chip_origins
    valid = np.zeros((8, 12), dtype=bool)
    valid[:4, 4:8] = True                     # chip (0,4) fully valid
    valid[4, 0] = True                        # chip (4,0) only 1/16 valid
    assert chip_origins(valid, chip=4, min_valid=0.2) == [(0, 4)]


# --- Phase 4: metrics -------------------------------------------------------------------------
def test_scores_known_counts():
    from sar_flood.evaluate import scores
    s = scores(tp=6, fp=2, fn=2, tn=90)
    assert s["iou"] == 0.6 and s["precision"] == 0.75 and s["recall"] == 0.75 and s["f1"] == 0.75


def test_scores_undefined_is_none():
    from sar_flood.evaluate import scores
    assert scores(0, 0, 0, 10)["iou"] is None


def test_confusion_ignores_nodata_label():
    from sar_flood.evaluate import confusion
    pred = np.array([True, True, False, False, True])
    label = np.array([1, 0, 1, 0, -1])
    assert confusion(pred, label) == [1, 1, 1, 1]


def test_summarise_pools_pixels():
    import pandas as pd
    from sar_flood.evaluate import summarise
    df = pd.DataFrame({"tp": [10, 0], "fp": [0, 5], "fn": [10, 0], "tn": [80, 95]})
    s = summarise(df)
    assert s["iou"] == round(10 / 25, 4) and s["chips_with_water"] == 1
    assert s["mean_chip_iou_water_chips"] == 0.5


# --- Phase 4: labelling tool helpers ----------------------------------------------------------
def test_sample_tiles_reproducible_and_capped():
    from sar_flood.label_tiles import sample_tiles
    a = sample_tiles({"s1": 10, "s2": 1}, per_scene=3)
    assert a.equals(sample_tiles({"s1": 10, "s2": 1}, per_scene=3))
    assert (a.scene == "s1").sum() == 3 and (a.scene == "s2").sum() == 1


def test_paint_disk():
    from sar_flood.label_tiles import paint
    lab = np.zeros((11, 11), dtype=np.int8)
    paint(lab, 5, 5, 2, 1)
    assert lab[5, 5] == 1 and lab[5, 7] == 1 and lab[5, 8] == 0 and lab.sum() == 13


def test_mask_on_chip_maps_30m_to_10m():
    from sar_flood.label_tiles import mask_on_chip
    m30 = np.zeros((400, 400), dtype=np.uint8)
    m30[1, 2] = 1                                   # covers 10 m rows 3-5, cols 6-8
    out = mask_on_chip(m30, 0, 0)
    assert out[3:6, 6:9].all() and out.sum() == 9
    edge = mask_on_chip(m30, 1000, 1000)            # chip runs past the 30 m grid -> NODATA
    assert edge[-1, -1] == NODATA and edge[0, 0] == 0


# --- Phase 5: area -----------------------------------------------------------------------------
def test_combine_tracks_union_and_nodata():
    from sar_flood.area import combine_tracks
    a = np.array([[1, 0, NODATA, NODATA]], dtype=np.uint8)
    b = np.array([[0, NODATA, 1, NODATA]], dtype=np.uint8)
    assert combine_tracks([a, b]).tolist() == [[1, 0, 1, NODATA]]


def test_area_km2_synthetic_raster():
    from sar_flood.area import area_km2
    m = np.zeros((100, 100), dtype=np.uint8)
    m[:10, :10] = 1                       # 100 flood pixels
    m[-1, :] = NODATA                     # 100 no-data pixels
    k2 = np.ones(m.shape)
    assert area_km2(m, 1, 900.0, k2) == pytest.approx(0.09)          # 100 * 900 m²
    assert area_km2(m, None, 900.0, k2) == pytest.approx(9900 * 900 / 1e6)
    assert area_km2(m, 1, 900.0, k2 * 1.002) == pytest.approx(0.09 / 1.002)  # scale correction


def test_areal_scale_is_one_near_central_meridian_and_larger_away():
    from rasterio.transform import from_origin
    from sar_flood.area import areal_scale_rows
    # UTM 44N central meridian 81°E is easting 500000; k0² = 0.9996² there.
    k = areal_scale_rows(from_origin(500000, 1250000, 30, 30), "EPSG:32644", 20, 20)
    assert k[0, 0] == pytest.approx(0.9996 ** 2, abs=1e-5)
    far = areal_scale_rows(from_origin(150000, 1250000, 30, 30), "EPSG:32644", 20, 20)
    assert far[0, 0] > k[0, 0]
