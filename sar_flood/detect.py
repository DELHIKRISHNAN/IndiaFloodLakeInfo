"""Phase 2 runner: classical flood mask for every exported pre/post pair.

For each pair in results/export_tasks.json:
  load pre & post (30 m multilook) -> Lee filter -> dB -> Otsu on post VV -> change + exclusions
and write
  results/masks/<event>_<track>.tif        uint8: 1 flood, 0 not flood, 255 no data
  results/previews/<event>_<track>.png     pre VV | post VV | mask
  results/detection_stats.csv              thresholds and pixel counts (generated, never typed)

Run:  python -m sar_flood.detect
"""
from __future__ import annotations

import json
import re

import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np
import pandas as pd
import rasterio

from sar_flood import config
from sar_flood.preprocess import lee_filter, linear_to_db, load_scene
from sar_flood.threshold import NODATA, flood_mask, otsu_threshold, tiled_otsu_threshold

NAME_RE = re.compile(r"^S1_(?P<event>.+)_(?P<track>[AD]\d{3})_(?P<kind>pre|post)_(?P<day>\d{8})$")


def pairs_from_tasks() -> dict[tuple[str, str], dict[str, str]]:
    """{(event, track): {'pre': name, 'post': name}} from the recorded export task names."""
    out: dict[tuple[str, str], dict[str, str]] = {}
    for t in json.loads((config.RESULTS_DIR / "export_tasks.json").read_text(encoding="utf-8")):
        m = NAME_RE.match(t["name"])
        if not m:
            raise ValueError(f"unexpected export name {t['name']}")
        out.setdefault((m["event"], m["track"]), {})[m["kind"]] = t["name"]
    return out


def vv_db(name: str):
    vv, _vh, transform, crs = load_scene(name)
    return linear_to_db(lee_filter(vv, config.LEE_WINDOW)), transform, crs


def save_preview(path, pre, post, mask, title) -> None:
    # Crop to the rows/cols that hold data so the river is not a thin line in a big empty frame.
    rows_ok = np.where((mask != NODATA).any(axis=1))[0]
    cols_ok = np.where((mask != NODATA).any(axis=0))[0]
    if rows_ok.size:
        sl = (slice(rows_ok[0], rows_ok[-1] + 1), slice(cols_ok[0], cols_ok[-1] + 1))
        pre, post, mask = pre[sl], post[sl], mask[sl]
    s = 2  # show every 2nd pixel (60 m) to keep PNGs small
    fig, ax = plt.subplots(1, 3, figsize=(15, 4.2), constrained_layout=True)
    for a, img, t in ((ax[0], pre, "pre VV (dB)"), (ax[1], post, "post VV (dB)")):
        im = a.imshow(img[::s, ::s], cmap="gray", vmin=-25, vmax=0)
        a.set_title(t)
    fig.colorbar(im, ax=ax[:2], shrink=0.7)
    m = mask[::s, ::s].astype(float)
    shown = np.where(m == NODATA, np.nan, m)
    ax[2].imshow(shown, cmap=matplotlib.colors.ListedColormap(["#dddddd", "#1f5fbf"]), vmin=0, vmax=1,
                 interpolation="nearest")
    ax[2].set_title("flood mask (blue = flood)")
    for a in ax:
        a.set_xticks([]); a.set_yticks([])
    fig.suptitle(title)
    fig.savefig(path, dpi=90)
    plt.close(fig)


def main() -> None:
    config.MASK_DIR.mkdir(parents=True, exist_ok=True)
    config.PREVIEW_DIR.mkdir(parents=True, exist_ok=True)
    with rasterio.open(config.ANCILLARY_TIF) as a:
        season, slope = a.read(1), a.read(2)
        anc_transform = a.transform
    permanent = season >= config.PERMANENT_WATER_MIN_MONTHS
    steep = slope > config.SLOPE_MAX_DEG
    rows = []
    for (event, track), names in sorted(pairs_from_tasks().items()):
        pre, transform, crs = vv_db(names["pre"])
        post, _, _ = vv_db(names["post"])
        if transform != anc_transform or pre.shape != permanent.shape:
            raise ValueError(f"{event} {track}: grid differs from ancillary layer")
        thr_global = otsu_threshold(post, config.OTSU_DB_RANGE)   # kept only for comparison
        thr, kept, tested = tiled_otsu_threshold(post, config.OTSU_DB_RANGE, config.OTSU_TILE_PX,
                                                 config.OTSU_TILE_MIN_VALID, config.OTSU_ETA_MIN,
                                                 config.OTSU_MIN_CLASS_FRACTION)
        mask = flood_mask(post, pre, thr, config.CHANGE_DB, permanent, steep)
        # Same rules without the exclusions, to count what each exclusion removed.
        raw = flood_mask(post, pre, thr, config.CHANGE_DB, np.zeros_like(permanent), np.zeros_like(steep)) == 1
        out = config.MASK_DIR / f"{event}_{track}.tif"
        with rasterio.open(out, "w", driver="GTiff", width=mask.shape[1], height=mask.shape[0], count=1,
                           dtype="uint8", crs=crs, transform=transform, nodata=NODATA, compress="deflate") as dst:
            dst.write(mask, 1)
        save_preview(config.PREVIEW_DIR / f"{event}_{track}.png", pre, post, mask,
                     f"{event} {track}: pre {names['pre'][-8:]} / post {names['post'][-8:]}, Otsu {thr:.2f} dB")
        rows.append({
            "event_id": event, "track": track, "pre_scene": names["pre"], "post_scene": names["post"],
            "otsu_threshold_db": round(thr, 3), "otsu_method": "tiled" if kept else "global_fallback",
            "otsu_tiles_kept": kept, "otsu_tiles_tested": tested, "otsu_global_db": round(thr_global, 3), "change_db": config.CHANGE_DB,
            "valid_px": int((mask != NODATA).sum()), "flood_px": int((mask == 1).sum()),
            "removed_permanent_water_px": int((raw & permanent).sum()),
            "removed_steep_px": int((raw & steep & ~permanent).sum()),
            "pixel_size_m": config.PROCESS_SCALE_M,
        })
        print(f"{event} {track}: otsu {thr:.2f} dB, flood_px {rows[-1]['flood_px']}", flush=True)
    pd.DataFrame(rows).to_csv(config.RESULTS_DIR / "detection_stats.csv", index=False)


if __name__ == "__main__":
    main()
