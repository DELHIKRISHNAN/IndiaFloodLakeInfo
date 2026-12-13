"""Download the permanent-water and slope layers onto the exact 30 m processing grid.

Band 1 = JRC GSW v1.4 seasonality (months/year with water, 0-12; 0 where JRC has no data).
Band 2 = SRTM slope in whole degrees (0-90).
Both are fetched with ee.data.computePixels in 2048x2048 blocks (small requests, no Drive
needed) and written as one uint8 GeoTIFF under data/raw/sar/ancillary/ (git-ignored).

Run:  python -m sar_flood.ancillary
"""
from __future__ import annotations

import ee
import numpy as np
import rasterio
from rasterio.transform import Affine

from sar_flood import config
from sar_flood.preprocess import scene_name, scene_tiles

BLOCK = 2048


def processing_grid() -> tuple[Affine, int, int, str]:
    """The 30 m grid that preprocess.load_scene produces (derived from any exported scene)."""
    names = sorted({scene_name(p.name) for p in config.RAW_SAR_DIR.rglob("S1_*.tif")})
    srcs = [rasterio.open(t) for t in scene_tiles(names[0])]
    try:
        t0 = srcs[0].transform
        x0 = min(s.transform.c for s in srcs)
        y0 = max(s.transform.f for s in srcs)
        width = round((max(s.transform.c + s.width * t0.a for s in srcs) - x0) / t0.a)
        height = round((y0 - min(s.transform.f + s.height * t0.e for s in srcs)) / -t0.e)
        b = config.PROCESS_BLOCK
        return Affine(t0.a * b, 0, x0, 0, t0.e * b, y0), height // b, width // b, srcs[0].crs.to_string()
    finally:
        for s in srcs:
            s.close()


def ancillary_image() -> ee.Image:
    season = ee.Image(config.JRC_GSW_ASSET).select("seasonality").unmask(0)
    slope = ee.Terrain.slope(ee.Image(config.DEM_ASSET).select("elevation"))
    return season.addBands(slope.round()).toUint8().rename(["seasonality", "slope_deg"])


def main() -> None:
    ee.Initialize(project=config.EE_PROJECT)
    transform, h, w, crs = processing_grid()
    img = ancillary_image()
    out = np.zeros((2, h, w), dtype=np.uint8)
    for r in range(0, h, BLOCK):
        for c in range(0, w, BLOCK):
            bh, bw = min(BLOCK, h - r), min(BLOCK, w - c)
            x, y = transform * (c, r)
            arr = ee.data.computePixels({
                "expression": img,
                "fileFormat": "NUMPY_NDARRAY",
                "grid": {"dimensions": {"width": bw, "height": bh},
                         "affineTransform": {"scaleX": transform.a, "shearX": 0, "translateX": x,
                                             "shearY": 0, "scaleY": transform.e, "translateY": y},
                         "crsCode": crs},
            })
            out[0, r:r + bh, c:c + bw] = arr["seasonality"]
            out[1, r:r + bh, c:c + bw] = arr["slope_deg"]
            print(f"block row {r} col {c} done", flush=True)
    config.ANCILLARY_TIF.parent.mkdir(parents=True, exist_ok=True)
    with rasterio.open(config.ANCILLARY_TIF, "w", driver="GTiff", width=w, height=h, count=2,
                       dtype="uint8", crs=crs, transform=transform, compress="deflate") as dst:
        dst.write(out)
        dst.set_band_description(1, "JRC GSW1_4 seasonality (months)")
        dst.set_band_description(2, "SRTMGL1_003 slope (degrees)")
    print(f"wrote {config.ANCILLARY_TIF} {w}x{h} {crs}")


if __name__ == "__main__":
    main()
