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
