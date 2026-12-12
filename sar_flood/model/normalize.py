"""Input normalisation copied from the official Sen1Floods11 training notebook.

Source (read 2026-12-12): https://github.com/cloudtostreet/Sen1Floods11 — README.md and Train.ipynb.
  README: S1 chips are "Unit: dB", 2 bands "0: VV", "1: VH", 512 x 512, Float32, 10 m, EPSG:4326.
  Train.ipynb: np.nan_to_num -> np.clip(x, -50, 1) -> (x + 50) / 51
               -> transforms.Normalize([0.6851, 0.5235], [0.0820, 0.1102])
  Labels: -1 no data, 0 not water, 1 water; -1 is mapped to 255 and ignored by the loss.

The Cauvery exports are also GEE COPERNICUS/S1_GRD VV/VH in dB at 10 m (checked in Phase 1), so the
same function is applied to them. The Colab notebook embeds an identical copy; a test checks that
the constants in both places match.
"""
from __future__ import annotations

import numpy as np

CLIP_DB = (-50.0, 1.0)
MEAN = (0.6851, 0.5235)   # VV, VH after (x + 50) / 51
STD = (0.0820, 0.1102)
IGNORE_INDEX = 255
CLASS_WEIGHTS = (1.0, 8.0)  # not-water, water (Train.ipynb CrossEntropyLoss weight)


def normalize_s1(x_db: np.ndarray) -> np.ndarray:
    """(2, H, W) VV/VH dB array -> normalised float32 array, exactly as Train.ipynb."""
    x = np.nan_to_num(x_db.astype(np.float32))
    x = np.clip(x, *CLIP_DB)
    x = (x + 50.0) / 51.0
    mean = np.asarray(MEAN, dtype=np.float32)[:, None, None]
    std = np.asarray(STD, dtype=np.float32)[:, None, None]
    return (x - mean) / std


def label_to_target(label: np.ndarray) -> np.ndarray:
    """Sen1Floods11 label (-1/0/1) -> training target with -1 replaced by IGNORE_INDEX."""
    y = label.astype(np.int64).copy()
    y[y == -1] = IGNORE_INDEX
    return y
