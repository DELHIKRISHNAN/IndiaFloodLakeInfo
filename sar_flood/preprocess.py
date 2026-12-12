"""Phase 2 preprocessing: read exported Sentinel-1 tiles, multilook to 30 m, Lee speckle filter.

All filtering is done on LINEAR backscatter (power), never on dB, because averaging logarithms
biases the result. GEE's S1_GRD values are in dB (checked in Phase 1), so we convert first.
Pixels outside the AOI / outside the satellite footprint are NaN and stay NaN.
"""
from __future__ import annotations

from pathlib import Path

import numpy as np
import rasterio
from rasterio.transform import Affine
from scipy.ndimage import uniform_filter

from sar_flood import config


def db_to_linear(db: np.ndarray) -> np.ndarray:
    """Convert decibels to linear power: 10^(dB/10)."""
    return np.power(10.0, db / 10.0, dtype=np.float32)


def linear_to_db(lin: np.ndarray) -> np.ndarray:
    """Convert linear power to decibels: 10*log10(x). Non-positive values become NaN."""
    with np.errstate(divide="ignore", invalid="ignore"):
        out = 10.0 * np.log10(lin, dtype=np.float32)
    out[~np.isfinite(out)] = np.nan
    return out


def block_mean(a: np.ndarray, block: int) -> np.ndarray:
    """Average non-overlapping block x block windows, ignoring NaN.

    A block is NaN only if all its pixels are NaN. Edges that do not fill a whole block are
    dropped (at most block-1 rows/cols, i.e. < 30 m here).
    """
    h, w = (a.shape[0] // block) * block, (a.shape[1] // block) * block
    v = a[:h, :w].reshape(h // block, block, w // block, block)
    with np.errstate(invalid="ignore"):
        s = np.nansum(v, axis=(1, 3))
        n = np.sum(np.isfinite(v), axis=(1, 3))
        out = (s / n).astype(np.float32)
    out[n == 0] = np.nan
    return out


def lee_filter(lin: np.ndarray, window: int) -> np.ndarray:
    """Classic Lee speckle filter on linear power, NaN-aware.

    out = mean + k * (x - mean), with k = var_signal / var_local and the speckle noise variance
    estimated as the mean of local variances over the whole image (a common simple estimate).
    Flat areas (k≈0) are smoothed to the local mean; edges (k≈1) keep their original value.
    """
    valid = np.isfinite(lin)
    x = np.where(valid, lin, 0.0).astype(np.float64)
    wv = uniform_filter(valid.astype(np.float64), window)
    with np.errstate(invalid="ignore", divide="ignore"):
        mean = uniform_filter(x, window) / wv
        sq = uniform_filter(x * x, window) / wv
    var = np.maximum(sq - mean * mean, 0.0)
    noise = np.nanmean(var[valid]) if valid.any() else 0.0
    with np.errstate(invalid="ignore", divide="ignore"):
        k = np.clip((var - noise) / var, 0.0, 1.0)
    k[~np.isfinite(k)] = 0.0
    out = (mean + k * (x - mean)).astype(np.float32)
    out[~valid] = np.nan
    return out


def scene_name(tile_filename: str) -> str:
    """Export task name from a tile file name.

    GEE splits big exports into tiles named NAME-RRRRRRRRRR-CCCCCCCCCC.tif (row/col offsets).
    Event ids contain '-' too (CAU-2018-07), so strip only that fixed-width tile suffix.
    """
    stem = tile_filename.removesuffix(".tif")
    parts = stem.rsplit("-", 2)
    if len(parts) == 3 and all(len(x) == 10 and x.isdigit() for x in parts[1:]):
        return parts[0]
    return stem


def scene_tiles(name: str, root: Path = config.RAW_SAR_DIR) -> list[Path]:
    """All GeoTIFF tiles that GEE wrote for one export task name (searched recursively)."""
    return sorted(p for p in root.rglob(f"{name}*.tif") if scene_name(p.name) == name)


def load_scene(name: str, root: Path = config.RAW_SAR_DIR, block: int = config.PROCESS_BLOCK
               ) -> tuple[np.ndarray, np.ndarray, Affine, str]:
    """Mosaic one scene's tiles and multilook to `block`x coarser pixels.

    Returns (vv_linear, vh_linear, transform, crs) on the coarse grid. Rows are read in strips so
    the 10 m data (~1.3 GB per band) never has to be in memory at once.
    """
    tiles = scene_tiles(name, root)
    if not tiles:
        raise FileNotFoundError(f"no tiles for {name} under {root}")
    srcs = [rasterio.open(t) for t in tiles]
    try:
        t0 = srcs[0].transform
        x0 = min(s.transform.c for s in srcs)
        y0 = max(s.transform.f for s in srcs)
        right = max(s.transform.c + s.width * s.transform.a for s in srcs)
        bottom = min(s.transform.f + s.height * s.transform.e for s in srcs)
        width = round((right - x0) / t0.a)
        height = round((y0 - bottom) / -t0.e)
        hc, wc = height // block, width // block
        out = np.full((2, hc, wc), np.nan, dtype=np.float32)
        strip = block * 512                                  # 10 m rows read per pass
        for r in range(0, hc * block, strip):
            nrows = min(strip, hc * block - r)
            buf = np.full((2, nrows, width), np.nan, dtype=np.float32)
            for s in srcs:
                col = round((s.transform.c - x0) / t0.a)
                row = round((y0 - s.transform.f) / -t0.e)
                r0, r1 = max(r, row), min(r + nrows, row + s.height)
                if r0 >= r1:
                    continue
                win = ((r0 - row, r1 - row), (0, s.width))
                buf[:, r0 - r:r1 - r, col:col + s.width] = s.read([1, 2], window=win)
            for b in range(2):
                out[b, r // block:(r + nrows) // block] = block_mean(db_to_linear(buf[b]), block)
        transform = Affine(t0.a * block, 0, x0, 0, t0.e * block, y0)
        return out[0], out[1], transform, srcs[0].crs.to_string()
    finally:
        for s in srcs:
            s.close()
