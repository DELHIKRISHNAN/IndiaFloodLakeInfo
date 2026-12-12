"""Cut Cauvery post-event scenes into 512 x 512 10 m chips in Sen1Floods11 format (VV, VH, dB).

No Lee filter and no 30 m averaging here: Sen1Floods11 S1 chips are unfiltered GEE S1_GRD at
10 m, so the U-Net must see the same kind of input. Only chips with at least MIN_VALID valid
pixels are kept. Output per scene: data/raw/sar/chips/<scene>.npz with
  x      (N, 2, 512, 512) float16 dB, NaN where no data
  rows, cols  top-left pixel of each chip in the 10 m scene grid
  transform, crs  of the scene grid (to put predictions back on the map)

Run:  python -m sar_flood.chips
"""
from __future__ import annotations

import numpy as np
import rasterio

from sar_flood import config
from sar_flood.detect import pairs_from_tasks
from sar_flood.preprocess import scene_tiles

CHIP = 512
MIN_VALID = 0.2
CHIP_DIR = config.RAW_SAR_DIR / "chips"   # git-ignored with the rest of data/raw/sar


def chip_origins(valid: np.ndarray, chip: int = CHIP, min_valid: float = MIN_VALID) -> list[tuple[int, int]]:
    """Top-left (row, col) of non-overlapping chips whose valid share is >= min_valid."""
    out = []
    for r in range(0, valid.shape[0] - chip + 1, chip):
        for c in range(0, valid.shape[1] - chip + 1, chip):
            if valid[r:r + chip, c:c + chip].mean() >= min_valid:
                out.append((r, c))
    return out


def chip_scene(name: str) -> int:
    srcs = [rasterio.open(t) for t in scene_tiles(name)]
    try:
        t0 = srcs[0].transform
        x0 = min(s.transform.c for s in srcs)
        y0 = max(s.transform.f for s in srcs)
        w = round((max(s.transform.c + s.width * t0.a for s in srcs) - x0) / t0.a)
        h = round((y0 - min(s.transform.f + s.height * t0.e for s in srcs)) / -t0.e)
        full = np.full((2, h, w), np.nan, dtype=np.float32)   # ~2.6 GB; one scene at a time
        for s in srcs:
            c = round((s.transform.c - x0) / t0.a)
            r = round((y0 - s.transform.f) / -t0.e)
            full[:, r:r + s.height, c:c + s.width] = s.read([1, 2])
        origins = chip_origins(np.isfinite(full[0]))
        x = np.stack([full[:, r:r + CHIP, c:c + CHIP] for r, c in origins]).astype(np.float16)
        CHIP_DIR.mkdir(parents=True, exist_ok=True)
        np.savez_compressed(CHIP_DIR / f"{name}.npz", x=x,
                            rows=np.array([o[0] for o in origins]), cols=np.array([o[1] for o in origins]),
                            transform=np.array(tuple(rasterio.Affine(t0.a, 0, x0, 0, t0.e, y0))[:6]),
                            crs=srcs[0].crs.to_string())
        return len(origins)
    finally:
        for s in srcs:
            s.close()


def main() -> None:
    for (event, track), names in sorted(pairs_from_tasks().items()):
        print(f"{names['post']}: {chip_scene(names['post'])} chips", flush=True)


if __name__ == "__main__":
    main()
