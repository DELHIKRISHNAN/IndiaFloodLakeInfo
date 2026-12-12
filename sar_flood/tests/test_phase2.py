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
