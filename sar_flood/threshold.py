"""Phase 2 classical classifier: Otsu water threshold + pre/post change detection + exclusion masks.

A pixel is mapped as FLOOD when all of these hold:
  1. post-event VV (dB) is below the Otsu threshold of the post image  -> looks like open water now
  2. VV dropped by at least CHANGE_DB from pre to post                -> it was NOT water before
  3. it is not permanent water (JRC seasonality >= 10 months)
  4. terrain slope is <= SLOPE_MAX_DEG (radar shadow on hills mimics water)
VV is used because open-water/land contrast in VV is generally stronger than in VH for
Sentinel-1; VH is kept in the exports for later (U-Net uses both).
"""
from __future__ import annotations

import numpy as np

NODATA = 255  # value written to mask GeoTIFFs where there is no valid pre AND post data


def otsu_threshold(values: np.ndarray, value_range: tuple[float, float], bins: int = 256) -> float:
    """Otsu's threshold: the cut that maximises between-class variance of the histogram.

    NaN values are ignored and values are clipped to `value_range` first.
    """
    v = values[np.isfinite(values)]
    if v.size == 0:
        raise ValueError("no finite values for Otsu")
    hist, edges = np.histogram(np.clip(v, *value_range), bins=bins, range=value_range)
    centers = (edges[:-1] + edges[1:]) / 2
    p = hist.astype(np.float64) / hist.sum()
    w0 = np.cumsum(p)                       # weight of the "below" class at each cut
    mu = np.cumsum(p * centers)
    mu_t = mu[-1]
    with np.errstate(invalid="ignore", divide="ignore"):
        between = (mu_t * w0 - mu) ** 2 / (w0 * (1 - w0))
    between[~np.isfinite(between)] = -1
    return float(centers[int(np.argmax(between))])


def flood_mask(post_db: np.ndarray, pre_db: np.ndarray, water_threshold_db: float,
               change_db: float, permanent_water: np.ndarray, steep: np.ndarray) -> np.ndarray:
    """Combine the four rules into a uint8 mask: 1 flood, 0 not flood, NODATA no valid data."""
    valid = np.isfinite(post_db) & np.isfinite(pre_db)
    with np.errstate(invalid="ignore"):
        water_now = post_db < water_threshold_db
        dropped = (post_db - pre_db) <= change_db
    flood = valid & water_now & dropped & ~permanent_water & ~steep
    out = np.zeros(post_db.shape, dtype=np.uint8)
    out[flood] = 1
    out[~valid] = NODATA
    return out


def _split_stats(v: np.ndarray, t: float) -> tuple[float, float]:
    """Otsu separability eta and smaller-class fraction for values v split at t.

    eta = between-class variance / total variance (0..1). Splitting a single Gaussian at its
    mean gives eta = 2/pi ~ 0.64, so a high eta means two genuinely separate groups.
    """
    a, b = v[v < t], v[v >= t]
    if a.size < 2 or b.size < 2 or v.var() == 0:
        return 0.0, 0.0
    wa, wb = a.size / v.size, b.size / v.size
    eta = wa * wb * (a.mean() - b.mean()) ** 2 / v.var()
    return float(eta), min(wa, wb)


def tiled_otsu_threshold(img: np.ndarray, value_range: tuple[float, float], tile: int,
                         min_valid: float, eta_min: float, min_class_fraction: float
                         ) -> tuple[float, int, int]:
    """Otsu computed only on tiles that are clearly bimodal (water + land).

    A tile is kept when it is at least `min_valid` finite, its own Otsu split gives
    separability eta >= `eta_min`, and the smaller class holds >= `min_class_fraction` of its pixels.
    The returned threshold is Otsu on all pixels of the kept tiles pooled together.
    Returns (threshold, tiles_kept, tiles_tested). If no tile qualifies, falls back to the
    global Otsu and tiles_kept is 0 (so the caller can report the fallback).
    """
    kept: list[np.ndarray] = []
    tested = 0
    h, w = img.shape
    for r in range(0, h - tile + 1, tile):
        for c in range(0, w - tile + 1, tile):
            t = img[r:r + tile, c:c + tile]
            v = np.clip(t[np.isfinite(t)], *value_range)
            if v.size < min_valid * tile * tile:
                continue
            tested += 1
            d, frac = _split_stats(v, otsu_threshold(v, value_range))
            if d >= eta_min and frac >= min_class_fraction:
                kept.append(v)
    if not kept:
        return otsu_threshold(img, value_range), 0, tested
    return otsu_threshold(np.concatenate(kept), value_range), len(kept), tested
