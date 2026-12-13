"""Hand-label Cauvery tiles and score the Phase 2 masks against them.

Sen1Floods11 scores say how the methods do on OTHER rivers. To know how they do on the Cauvery
you need your own labels. Steps:

  python -m sar_flood.label_tiles sample --per-scene 2      # pick tiles (fixed random seed)
  python -m sar_flood.label_tiles label                     # paint water in a window, tile by tile
  python -m sar_flood.label_tiles score                     # -> results/cauvery_label_metrics.json

Tiles are 512 x 512 px at 10 m taken from the post-event chips (python -m sar_flood.chips).
Labels: 1 water, 0 not water, -1 not labelled / unsure (ignored). A tile starts as all 0.
Window controls: left-drag = paint water, right-drag = paint not-water, middle-drag = unsure,
  [ / ] = brush size, s = save and next, q = quit (unsaved tile is lost).
Labels are saved to sar_flood/results/labels/ (small, committed) so results are reproducible.
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path

import numpy as np
import pandas as pd
import rasterio

from sar_flood import config
from sar_flood.chips import CHIP, CHIP_DIR
from sar_flood.evaluate import confusion, scores
from sar_flood.threshold import NODATA

LABEL_DIR = config.RESULTS_DIR / "labels"
SAMPLE_CSV = LABEL_DIR / "sample.csv"
SEED = 42


def sample_tiles(chip_counts: dict[str, int], per_scene: int, seed: int = SEED) -> pd.DataFrame:
    """Pick `per_scene` chip indices per scene without replacement, reproducibly."""
    rng = np.random.default_rng(seed)
    rows = []
    for scene in sorted(chip_counts):
        n = chip_counts[scene]
        for idx in sorted(rng.choice(n, size=min(per_scene, n), replace=False).tolist()):
            rows.append({"scene": scene, "chip_index": idx})
    return pd.DataFrame(rows)


def paint(label: np.ndarray, row: float, col: float, radius: int, value: int) -> None:
    """Set a filled disk of `radius` px around (row, col) to `value`, in place."""
    rr, cc = np.ogrid[:label.shape[0], :label.shape[1]]
    label[(rr - row) ** 2 + (cc - col) ** 2 <= radius ** 2] = value


def mask_on_chip(mask30: np.ndarray, row10: int, col10: int, block: int = config.PROCESS_BLOCK) -> np.ndarray:
    """Phase 2 30 m mask resampled (nearest) to the 10 m chip at (row10, col10).

    The 30 m grid starts at the same corner as the 10 m grid and each 30 m pixel covers block x block
    10 m pixels, so 10 m pixel (r, c) lies in 30 m pixel (r // block, c // block).
    """
    r = (np.arange(row10, row10 + CHIP) // block)
    c = (np.arange(col10, col10 + CHIP) // block)
    inside_r = r < mask30.shape[0]
    inside_c = c < mask30.shape[1]
    out = np.full((CHIP, CHIP), NODATA, dtype=np.uint8)
    out[np.ix_(inside_r, inside_c)] = mask30[np.ix_(r[inside_r], c[inside_c])]
    return out


def cmd_sample(per_scene: int) -> None:
    counts = {p.stem: len(np.load(p)["rows"]) for p in sorted(CHIP_DIR.glob("*.npz")) if not p.stem.endswith("_pred")}
    if not counts:
        raise SystemExit("no chips found; run python -m sar_flood.chips first")
    LABEL_DIR.mkdir(parents=True, exist_ok=True)
    df = sample_tiles(counts, per_scene)
    df.to_csv(SAMPLE_CSV, index=False)
    print(f"{len(df)} tiles listed in {SAMPLE_CSV}")


def cmd_label() -> None:
    import matplotlib.pyplot as plt
    todo = [r for r in pd.read_csv(SAMPLE_CSV).itertuples()
            if not (LABEL_DIR / f"{r.scene}_{r.chip_index}.npy").exists()]
    print(f"{len(todo)} tiles left to label")
    for r in todo:
        x = np.load(CHIP_DIR / f"{r.scene}.npz")["x"][r.chip_index].astype(np.float32)
        label = np.zeros((CHIP, CHIP), dtype=np.int8)
        label[~np.isfinite(x[0])] = -1
        state = {"radius": 6, "button": None, "save": False, "quit": False}
        fig, ax = plt.subplots(1, 2, figsize=(14, 7), sharex=True, sharey=True)
        ax[0].imshow(x[0], cmap="gray", vmin=-25, vmax=0); ax[0].set_title(f"{r.scene} #{r.chip_index}  VV dB")
        over = ax[1].imshow(np.ma.masked_less(label, 1), cmap="Blues", vmin=0, vmax=1, alpha=0.6, zorder=2)
        ax[1].imshow(x[0], cmap="gray", vmin=-25, vmax=0, zorder=1); ax[1].set_title("your label (blue = water)")
        value_of = {1: 1, 3: 0, 2: -1}

        def draw(ev):
            if state["button"] in value_of and ev.inaxes in ax and ev.xdata is not None:
                paint(label, ev.ydata, ev.xdata, state["radius"], value_of[state["button"]])
                over.set_data(np.ma.masked_less(label, 1)); fig.canvas.draw_idle()

        def press(ev):
            state["button"] = ev.button.value if hasattr(ev.button, "value") else ev.button; draw(ev)

        def key(ev):
            if ev.key == "]": state["radius"] += 2
            if ev.key == "[": state["radius"] = max(1, state["radius"] - 2)
            if ev.key == "s": state["save"] = True; plt.close(fig)
            if ev.key == "q": state["quit"] = True; plt.close(fig)
            fig.suptitle(f"brush {state['radius']} px — left water, right not-water, middle unsure, s save, q quit")

        fig.canvas.mpl_connect("button_press_event", press)
        fig.canvas.mpl_connect("button_release_event", lambda ev: state.update(button=None))
        fig.canvas.mpl_connect("motion_notify_event", draw)
        fig.canvas.mpl_connect("key_press_event", key)
        key(type("E", (), {"key": None})())
        plt.show()
        if state["save"]:
            np.save(LABEL_DIR / f"{r.scene}_{r.chip_index}.npy", label)
            print("saved", r.scene, r.chip_index)
        if state["quit"]:
            break


def cmd_score() -> None:
    """Score Phase 2 masks against every saved label. Post scene name -> mask file name."""
    rows = []
    for f in sorted(LABEL_DIR.glob("*.npy")):
        scene, idx = f.stem.rsplit("_", 1)
        z = np.load(CHIP_DIR / f"{scene}.npz")
        row10, col10 = int(z["rows"][int(idx)]), int(z["cols"][int(idx)])
        event, track = scene.removeprefix("S1_").split("_post_")[0].rsplit("_", 1)
        with rasterio.open(config.MASK_DIR / f"{event}_{track}.tif") as d:
            m = mask_on_chip(d.read(1), row10, col10)
        label = np.load(f)
        rows.append([f.stem] + confusion(m == 1, label, m != NODATA))
    if not rows:
        raise SystemExit("no labels saved yet")
    df = pd.DataFrame(rows, columns=["tile", "tp", "fp", "fn", "tn"])
    out = {"generated_by": "python -m sar_flood.label_tiles score", "method": "Phase 2 classical masks",
           "tiles": len(df), "labels_dir": str(LABEL_DIR).replace("\\", "/"),
           **scores(*(int(df[c].sum()) for c in ("tp", "fp", "fn", "tn"))),
           "note": "Small hand-labelled sample by one person; treat as indicative, not a benchmark."}
    (config.RESULTS_DIR / "cauvery_label_metrics.json").write_text(json.dumps(out, indent=2), encoding="utf-8")
    df.to_csv(config.RESULTS_DIR / "cauvery_label_counts.csv", index=False)
    print(json.dumps(out, indent=2))


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    s = sub.add_parser("sample"); s.add_argument("--per-scene", type=int, default=2)
    sub.add_parser("label"); sub.add_parser("score")
    a = ap.parse_args()
    {"sample": lambda: cmd_sample(a.per_scene), "label": cmd_label, "score": cmd_score}[a.cmd]()


if __name__ == "__main__":
    main()
