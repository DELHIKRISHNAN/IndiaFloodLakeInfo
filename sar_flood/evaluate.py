"""Phase 4: baseline vs U-Net on the official Sen1Floods11 test split and Bolivia hold-out.

Baseline = the single-image part of the Phase 2 classifier (Lee filter on linear VV, back to dB,
tile-based Otsu, water = VV < threshold). Sen1Floods11 chips have NO pre-event image, so the
change-detection, JRC and slope rules cannot be applied; metrics.json says so explicitly.
U-Net = per-chip confusion counts written by the Colab notebook (results/unet/unet_<split>_counts.csv).

Writes
  results/metrics.json                 all metrics, computed here from counts (never typed by hand)
  results/baseline_<split>_counts.csv  per-chip baseline confusion counts
  results/failures/*.png               worst chips for each method

Run:  python -m sar_flood.evaluate
"""
from __future__ import annotations

import csv
import json
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np
import pandas as pd
import rasterio

from sar_flood import config
from sar_flood.preprocess import db_to_linear, lee_filter, linear_to_db
from sar_flood.threshold import tiled_otsu_threshold

BUCKET = "https://storage.googleapis.com/sen1floods11/v1.1/"
S1F_DIR = config.RAW_SAR_DIR / "sen1floods11"            # git-ignored
UNET_DIR = config.RESULTS_DIR / "unet"
FAIL_DIR = config.RESULTS_DIR / "failures"
SPLITS = ("test", "bolivia")
BASELINE_TILE_PX = 128   # 512 px chip -> 16 tiles of 1.28 km (Phase 2 uses 3 km tiles at 30 m)


def fetch(rel: str, dest: Path) -> Path:
    dest.parent.mkdir(parents=True, exist_ok=True)
    if not dest.exists():
        urllib.request.urlretrieve(BUCKET + rel, dest)
    return dest


def split_pairs(split: str) -> list[tuple[str, str]]:
    f = fetch(f"splits/flood_handlabeled/flood_{split}_data.csv", S1F_DIR / "splits" / f"flood_{split}_data.csv")
    with open(f, newline="") as fh:
        return [(r[0], r[1]) for r in csv.reader(fh) if r]


def download(pairs: list[tuple[str, str]]) -> None:
    jobs = [(f"data/flood_events/HandLabeled/S1Hand/{s}", S1F_DIR / "S1" / s) for s, _ in pairs] + \
           [(f"data/flood_events/HandLabeled/LabelHand/{l}", S1F_DIR / "Labels" / l) for _, l in pairs]
    with ThreadPoolExecutor(8) as ex:
        list(ex.map(lambda j: fetch(*j), jobs))


def baseline_predict(vv_db: np.ndarray) -> tuple[np.ndarray, float]:
    """Water mask (bool) for one chip from VV dB, using the Phase 2 single-image rules."""
    filt = linear_to_db(lee_filter(db_to_linear(vv_db), config.LEE_WINDOW))
    if not np.isfinite(filt).any():                 # chip with no valid VV: predict nothing
        return np.zeros(vv_db.shape, dtype=bool), float("nan")
    thr, _, _ = tiled_otsu_threshold(filt, config.OTSU_DB_RANGE, BASELINE_TILE_PX,
                                     config.OTSU_TILE_MIN_VALID, config.OTSU_ETA_MIN,
                                     config.OTSU_MIN_CLASS_FRACTION)
    with np.errstate(invalid="ignore"):
        return filt < thr, thr


def confusion(pred: np.ndarray, label: np.ndarray, valid_extra: np.ndarray | None = None) -> list[int]:
    """[tp, fp, fn, tn] over pixels whose label is 0 or 1 (label -1 = no data is ignored)."""
    m = label != -1
    if valid_extra is not None:
        m &= valid_extra
    p, t = pred[m], label[m] == 1
    return [int((p & t).sum()), int((p & ~t).sum()), int((~p & t).sum()), int((~p & ~t).sum())]


def scores(tp: int, fp: int, fn: int, tn: int) -> dict:
    """IoU, precision, recall, F1 for the water class. None where undefined (0/0)."""
    def div(a, b):
        return None if b == 0 else round(a / b, 4)
    return {"iou": div(tp, tp + fp + fn), "precision": div(tp, tp + fp), "recall": div(tp, tp + fn),
            "f1": div(2 * tp, 2 * tp + fp + fn), "tp": tp, "fp": fp, "fn": fn, "tn": tn}


def summarise(df: pd.DataFrame) -> dict:
    """Pooled scores over all pixels, plus mean per-chip IoU over chips that contain water."""
    total = scores(*(int(df[c].sum()) for c in ("tp", "fp", "fn", "tn")))
    has_water = df[(df.tp + df.fn) > 0]
    per_chip = has_water.tp / (has_water.tp + has_water.fp + has_water.fn)
    total["mean_chip_iou_water_chips"] = round(float(per_chip.mean()), 4) if len(per_chip) else None
    total["chips"] = int(len(df))
    total["chips_with_water"] = int(len(has_water))
    if "otsu_db" in df:
        total["chips_without_valid_vv"] = int(df.otsu_db.isna().sum())
    return total


def run_baseline(split: str) -> pd.DataFrame:
    rows = []
    for s1, lab in split_pairs(split):
        with rasterio.open(S1F_DIR / "S1" / s1) as d:
            vv = d.read(1).astype(np.float32)
        with rasterio.open(S1F_DIR / "Labels" / lab) as d:
            label = d.read(1)
        pred, thr = baseline_predict(vv)
        rows.append([s1] + confusion(pred, label, np.isfinite(vv)) + [round(thr, 3)])
    df = pd.DataFrame(rows, columns=["s1_chip", "tp", "fp", "fn", "tn", "otsu_db"])
    df.to_csv(config.RESULTS_DIR / f"baseline_{split}_counts.csv", index=False)
    return df


def chip_iou(df: pd.DataFrame) -> pd.Series:
    den = df.tp + df.fp + df.fn
    return (df.tp / den.where(den > 0)).rename("iou")


def save_failures(split: str, base: pd.DataFrame, unet: pd.DataFrame, n: int = 3) -> list[dict]:
    """Plot the n worst water-containing chips for each method (VV, label, baseline mask)."""
    FAIL_DIR.mkdir(parents=True, exist_ok=True)
    m = base.set_index("s1_chip")[["tp", "fp", "fn"]].join(
        unet.set_index("s1_chip")[["tp", "fp", "fn"]], lsuffix="_base", rsuffix="_unet")
    m = m[(m.tp_base + m.fn_base) > 0]
    for k in ("base", "unet"):
        m[f"iou_{k}"] = m[f"tp_{k}"] / (m[f"tp_{k}"] + m[f"fp_{k}"] + m[f"fn_{k}"])
    out = []
    pairs = dict(split_pairs(split))
    for method in ("base", "unet"):
        for chip, r in m.nsmallest(n, f"iou_{method}").iterrows():
            with rasterio.open(S1F_DIR / "S1" / chip) as d:
                vv = d.read(1).astype(np.float32)
            with rasterio.open(S1F_DIR / "Labels" / pairs[chip]) as d:
                label = d.read(1).astype(float)
            pred, thr = baseline_predict(vv)
            fig, ax = plt.subplots(1, 3, figsize=(12, 4.3), constrained_layout=True)
            ax[0].imshow(vv, cmap="gray", vmin=-25, vmax=0); ax[0].set_title("VV (dB)")
            ax[1].imshow(np.where(label == -1, np.nan, label), cmap="Blues", vmin=0, vmax=1)
            ax[1].set_title("hand label (blue = water)")
            ax[2].imshow(np.where(np.isfinite(vv), pred, np.nan), cmap="Blues", vmin=0, vmax=1)
            ax[2].set_title(f"baseline (Otsu {thr:.1f} dB)")
            for a in ax:
                a.set_xticks([]); a.set_yticks([])
            fig.suptitle(f"{split} | worst for {'baseline' if method == 'base' else 'U-Net'}: {chip} | "
                         f"IoU baseline {r.iou_base:.2f}, U-Net {r.iou_unet:.2f}")
            name = f"{split}_{method}_{chip.removesuffix('.tif')}.png"
            fig.savefig(FAIL_DIR / name, dpi=80)
            plt.close(fig)
            out.append({"split": split, "worst_for": method, "chip": chip, "png": f"failures/{name}",
                        "iou_baseline": round(float(r.iou_base), 4), "iou_unet": round(float(r.iou_unet), 4)})
    return out


def main() -> None:
    metrics: dict = {
        "generated_by": "python -m sar_flood.evaluate",
        "dataset": "Sen1Floods11 v1.1 hand-labelled chips, official split CSVs (gs://sen1floods11/v1.1/splits/flood_handlabeled/)",
        "class": "water (label 1); label -1 ignored",
        "pooling": "iou/precision/recall/f1 pool all pixels of the split; mean_chip_iou_water_chips averages chips with any water",
        "baseline": {"method": "Lee filter + tile-based Otsu on VV (single image)",
                     "not_applied": "change detection, JRC permanent water and slope masks need a pre-event image / are not part of Sen1Floods11 labels",
                     "lee_window": config.LEE_WINDOW, "otsu_tile_px": BASELINE_TILE_PX, "otsu_eta_min": config.OTSU_ETA_MIN},
        "unet": {"source": "results/unet/unet_<split>_counts.csv from sar_flood/notebooks/sar_unet_sen1floods11.ipynb",
                 "best_epoch_by_valid_iou": None},
        "splits": {},
        "failures": [],
    }
    log = json.loads((UNET_DIR / "train_log.json").read_text())
    best = max(log, key=lambda r: r["valid_iou"])
    metrics["unet"]["best_epoch_by_valid_iou"] = best["epoch"]
    metrics["unet"]["epochs_trained"] = len(log)
    for split in SPLITS:
        pairs = split_pairs(split)
        download(pairs)
        base = run_baseline(split)
        unet = pd.read_csv(UNET_DIR / f"unet_{split}_counts.csv")
        if sorted(unet.s1_chip) != sorted(base.s1_chip):
            raise ValueError(f"{split}: U-Net and baseline chip lists differ")
        metrics["splits"][split] = {"baseline": summarise(base), "unet": summarise(unet)}
        metrics["failures"] += save_failures(split, base, unet)
        print(split, json.dumps({k: {m: v[m] for m in ("iou", "precision", "recall", "f1")}
                                 for k, v in metrics["splits"][split].items()}), flush=True)
    (config.RESULTS_DIR / "metrics.json").write_text(json.dumps(metrics, indent=2), encoding="utf-8")


if __name__ == "__main__":
    main()
