"""Phase 5: per-event flood masks, flooded area in km², Bronze Parquet and map polygons.

Area and CRS. Masks are on a 30 m grid in EPSG:32644 (WGS 84 / UTM 44N), a projected CRS in
metres whose zone (78-84°E) contains most of the AOI. UTM is conformal, not equal-area: a 30 x 30
m map pixel covers 900 / k² m² on the ground, where k² is the areal scale factor. The AOI spans
~77.7-79.8°E, up to ~3.3° west of the 81°E central meridian, so k² is not exactly 1. Instead of
ignoring it, every pixel's area is divided by pyproj's exact `areal_scale` at its centre. The size
of that correction is recorded per event (area_scale_min/max) so it can be checked.

Per event, the track masks (same grid) are combined: a pixel is FLOOD if any track marked it as
flood, OBSERVED if any track had valid data there. Tracks can have different dates; the dates are
kept in the table.

Writes
  sar_flood/results/event_masks/<event>.tif               uint8 1/0/255, EPSG:32644, 30 m
  sar_flood/results/flood_polygons/<event>.geojson        EPSG:4326 polygons for the dashboard map
  sar_flood/results/flood_area.csv                        same rows as the Bronze table
  lakehouse/bronze/sar_flood_area/part.parquet            one row per event (+ per track)

Run:  python -m sar_flood.area
"""
from __future__ import annotations

import json
from datetime import datetime, timezone
from pathlib import Path

import numpy as np
import pandas as pd
import rasterio
from pyproj import CRS, Proj, Transformer
from rasterio import features

from sar_flood import config
from sar_flood.threshold import NODATA

EVENT_MASK_DIR = config.RESULTS_DIR / "event_masks"
POLY_DIR = config.RESULTS_DIR / "flood_polygons"
BRONZE_DIR = Path("lakehouse/bronze/sar_flood_area")
MIN_POLY_PIXELS = 4          # drop flood specks smaller than 4 pixels (0.36 ha) from map polygons only
POLY_SIMPLIFY_M = 15.0       # half a pixel; map display only, areas come from the raster
POLY_DECIMALS = 5            # ~1 m in degrees


def combine_tracks(masks: list[np.ndarray]) -> np.ndarray:
    """Union of track masks on the same grid: 1 if any track says flood, 255 if none has data."""
    stack = np.stack(masks)
    flood = (stack == 1).any(axis=0)
    observed = (stack != NODATA).any(axis=0)
    out = np.zeros(stack.shape[1:], dtype=np.uint8)
    out[flood] = 1
    out[~observed] = NODATA
    return out


def areal_scale_rows(transform: rasterio.Affine, crs: str, height: int, width: int) -> np.ndarray:
    """Exact areal scale factor k² of `crs` at every pixel centre, as a (height, width) array.

    k² depends almost only on longitude within a 3-4 km tall row band at this scale, but computing
    it per pixel is cheap enough (36 M points are evaluated on a 10x coarser grid and repeated).
    """
    step = 10
    rows = np.arange(0, height, step) + 0.5
    cols = np.arange(0, width, step) + 0.5
    cc, rr = np.meshgrid(cols, rows)
    x, y = transform @ (cc, rr)
    lon, lat = Transformer.from_crs(crs, 4326, always_xy=True).transform(x, y)
    k2 = np.asarray(Proj(CRS.from_user_input(crs)).get_factors(lon, lat).areal_scale)
    full = np.repeat(np.repeat(k2, step, axis=0), step, axis=1)
    return full[:height, :width]


def area_km2(mask: np.ndarray, value: int | None, pixel_m2: float, k2: np.ndarray) -> float:
    """Ground area (km²) of pixels equal to `value` (or of all non-NODATA pixels if value is None)."""
    sel = (mask != NODATA) if value is None else (mask == value)
    return float((pixel_m2 / k2[sel]).sum() / 1e6)


def polygons(mask: np.ndarray, transform: rasterio.Affine, crs: str) -> dict:
    """Flood pixels as an EPSG:4326 GeoJSON FeatureCollection (specks < MIN_POLY_PIXELS removed)."""
    from rasterio.features import sieve
    from shapely.geometry import mapping, shape
    from shapely.ops import transform as shp_transform

    flood = sieve((mask == 1).astype(np.uint8), size=MIN_POLY_PIXELS)
    to_wgs = Transformer.from_crs(crs, 4326, always_xy=True).transform
    from shapely import set_precision
    feats = []
    for geom, val in features.shapes(flood, mask=flood == 1, transform=transform):
        g = shape(geom).simplify(POLY_SIMPLIFY_M, preserve_topology=True)
        g = set_precision(shp_transform(to_wgs, g), 10 ** -POLY_DECIMALS)
        if not g.is_empty:
            feats.append({"type": "Feature", "properties": {}, "geometry": mapping(g)})
    return {"type": "FeatureCollection", "features": feats}


def main() -> None:
    EVENT_MASK_DIR.mkdir(parents=True, exist_ok=True)
    POLY_DIR.mkdir(parents=True, exist_ok=True)
    BRONZE_DIR.mkdir(parents=True, exist_ok=True)
    report = pd.read_csv(config.RESULTS_DIR / "pair_report.csv")
    report = report[report.exportable].copy()
    report["track"] = report.orbit_pass.str[0] + report.relative_orbit.map("{:03d}".format)
    stats = pd.read_csv(config.RESULTS_DIR / "detection_stats.csv")
    aoi_km2 = json.loads((config.RESULTS_DIR / "aoi_cauvery_river.geojson").read_text())
    aoi_km2 = next(v for k, v in _walk(aoi_km2) if k == "area_km2_geodesic")
    k2 = None
    now = datetime.now(timezone.utc).isoformat(timespec="seconds")
    rows = []
    for event, g in report.groupby("event_id"):
        masks, transform, crs = [], None, None
        for r in g.itertuples():
            with rasterio.open(config.MASK_DIR / f"{event}_{r.track}.tif") as d:
                masks.append(d.read(1)); transform, crs = d.transform, d.crs.to_string()
        if k2 is None:
            k2 = areal_scale_rows(transform, crs, *masks[0].shape)
        px_m2 = abs(transform.a * transform.e)
        track_rows = []
        for r, m in zip(g.itertuples(), masks):
            s = stats[(stats.event_id == event) & (stats.track == r.track)].iloc[0]
            track_rows.append({
                "event_id": event, "scope": r.track, "tracks": r.track,
                "pre_dates": r.pre_date, "post_dates": r.post_date,
                "post_within_event_dates": bool(r.post_within_event_dates),
                "flooded_area_km2": round(area_km2(m, 1, px_m2, k2), 3),
                "observed_area_km2": round(area_km2(m, None, px_m2, k2), 3),
                "otsu_threshold_db": float(s.otsu_threshold_db),
            })
        event_mask = combine_tracks(masks)
        sel = event_mask != NODATA
        with rasterio.open(EVENT_MASK_DIR / f"{event}.tif", "w", driver="GTiff", width=event_mask.shape[1],
                           height=event_mask.shape[0], count=1, dtype="uint8", crs=crs, transform=transform,
                           nodata=NODATA, compress="deflate") as dst:
            dst.write(event_mask, 1)
        (POLY_DIR / f"{event}.geojson").write_text(json.dumps(polygons(event_mask, transform, crs)), encoding="utf-8")
        union = {
            "event_id": event, "scope": "EVENT", "tracks": ",".join(g.track),
            "pre_dates": ",".join(g.pre_date), "post_dates": ",".join(g.post_date),
            "post_within_event_dates": bool(g.post_within_event_dates.all()),
            "flooded_area_km2": round(area_km2(event_mask, 1, px_m2, k2), 3),
            "observed_area_km2": round(area_km2(event_mask, None, px_m2, k2), 3),
            "otsu_threshold_db": None,
        }
        rows += [union] + track_rows
        print(event, union["flooded_area_km2"], "km² flooded of", union["observed_area_km2"], "km² observed", flush=True)
    df = pd.DataFrame(rows)
    df["aoi_area_km2"] = aoi_km2
    df["observed_share_of_aoi"] = (df.observed_area_km2 / aoi_km2).round(4)
    df["crs"] = "EPSG:32644"
    df["pixel_size_m"] = config.PROCESS_SCALE_M
    df["area_scale_min"] = round(float(k2[np.isfinite(k2)].min()), 6)
    df["area_scale_max"] = round(float(k2[np.isfinite(k2)].max()), 6)
    df["method"] = "Phase 2 classical: Lee + tile Otsu (VV) + >=3 dB drop, minus JRC permanent water and SRTM slope > 5 deg"
    df["generated_at"] = now
    df.to_csv(config.RESULTS_DIR / "flood_area.csv", index=False)
    df.to_parquet(BRONZE_DIR / "part.parquet", index=False)
    print(f"wrote {len(df)} rows to {BRONZE_DIR / 'part.parquet'}; areal scale k² range "
          f"{df.area_scale_min[0]}..{df.area_scale_max[0]}")


def _walk(obj, key=None):
    """Yield (key, value) pairs from nested JSON."""
    if isinstance(obj, dict):
        for k, v in obj.items():
            yield k, v
            yield from _walk(v, k)
    elif isinstance(obj, list):
        for v in obj:
            yield from _walk(v, key)


if __name__ == "__main__":
    main()
