# `sar_flood` — Sentinel-1 flood mapping for the Cauvery

Maps flood water along the main Cauvery river for every event in
`ingestion/data/historical_flood_events.csv`, and adds flooded area per event to the Gold layer
(`gold_event_flood_extent`).

**No number in this README is typed by hand.** Every result lives in a file written by a script:

| Result | File | Written by |
|---|---|---|
| Image pairs per event and track, with reasons for any missing pair | `results/pair_report.csv`, `results/pair_summary.csv` | `python -m sar_flood.gee_export` |
| Otsu thresholds and pixel counts per pair | `results/detection_stats.csv` | `python -m sar_flood.detect` |
| Baseline vs U-Net IoU / precision / recall / F1 (Sen1Floods11 test + Bolivia) | `results/metrics.json` | `python -m sar_flood.evaluate` |
| Worst chips for each method | `results/failures/*.png` (listed in `metrics.json`) | `python -m sar_flood.evaluate` |
| Phase 2 masks scored on your Cauvery labels | `results/cauvery_label_metrics.json` (only after labelling) | `python -m sar_flood.label_tiles score` |
| Flooded / observed km² per event and track | `results/flood_area.csv` → Bronze `lakehouse/bronze/sar_flood_area/` | `python -m sar_flood.area` |

## Pipeline

| Phase | Command | What it does |
|---|---|---|
| 1 | `python -m sar_flood.gee_export [--export \| --status]` | AOI = HydroSHEDS reaches with mean discharge > 200 m³/s inside the NWIC Cauvery polygon, buffered 5 km. For each event and each track (same pass + relative orbit), the post image is the earliest acquisition in [start, end + 12 d] and the pre image is the latest one in the 48 days before start. Exports VV/VH dB at 10 m, EPSG:32644. |
| 2 | `python -m sar_flood.ancillary` then `python -m sar_flood.detect` | 3×3 multilook to 30 m in linear power, Lee filter (5×5), tile-based Otsu on post VV, flood = dark now AND ≥ 3 dB darker than pre, minus JRC GSW permanent water (≥ 10 months/yr) and SRTM slope > 5°. |
| 3 | `sar_flood/notebooks/sar_unet_sen1floods11.ipynb` (Colab GPU), `python -m sar_flood.chips` | U-Net (ResNet-34) trained on the official Sen1Floods11 hand-labelled splits, with normalisation copied from the dataset's `Train.ipynb` (`sar_flood/model/normalize.py`). Cauvery chips use the same 10 m, unfiltered dB input. |
| 4 | `python -m sar_flood.evaluate`, `python -m sar_flood.label_tiles sample\|label\|score` | Metrics and failure examples; tool to hand-label Cauvery tiles. |
| 5 | `python -m sar_flood.area`, then `cd dbt && dbt build` | Per-event union of the track masks, km² with per-pixel UTM areal-scale correction, Bronze Parquet, `stg_sar_flood_area` → `gold_event_flood_extent`, dashboard tab "SAR Flood Extent". |

Settings live in `config.py`. Thresholds such as 3 dB, 10 months and 5° are our choices, not
taken from a published standard; change them there and re-run.

**Area CRS.** Areas are computed in EPSG:32644 (UTM 44N, metres), the grid the masks are on.
UTM is conformal, not equal-area, so each 30 m pixel is divided by pyproj's exact areal scale
factor at its centre. The range of that factor is stored in `flood_area.csv`
(`area_scale_min` / `area_scale_max`). As a check, the observed area for full-coverage events
matches the AOI's geodesic area in `aoi_cauvery_river.geojson`.

## Limitations — read before using the numbers

- **Revisit gaps.** Almost all IW images over this AOI in 2018–2024 come from two descending
  tracks (92 and 165), with only a handful from ascending tracks. Sentinel-1A covers the whole
  period, and Sentinel-1B adds images mainly in 2019 and very few in 2020–2021. Pairing is per
  track and does not depend on which satellite took the image. Most of the time a track is
  revisited only every 12 days, so floods shorter than that gap can be missed entirely. For one event (CAU-2024-07) one track has no post image, so only part of the river
  is observed (`observed_share_of_aoi`).
- **No image at the flood peak.** For many pairs the post image falls *after* the reported flood
  dates (`post_within_event_dates = false` in `pair_report.csv` and in the Gold table). Those
  maps show receding or residual water, so the area is a lower bound for the peak, not the peak.
- **SAR is not error-free.** Wind-roughened water looks bright (missed), and smooth surfaces such
  as sand bars, dry riverbed, tarmac and radar shadow look dark (false alarms). The slope mask
  removes only part of the shadow. Before/after change detection reduces but does not remove this.
- **Flooded vegetation.** Water under crops or trees often looks *brighter* (double bounce), not
  darker, so a dark-water threshold misses it. The delta's paddy fields make this worse: irrigated
  paddy can be classified as "flood", and a flooded tall crop can be missed.
- **Urban areas.** Buildings scatter strongly, and flooded streets often look bright or unchanged.
  Floods in towns along the river (e.g. Erode, Tiruchirappalli) are likely under-counted.
- **Permanent-water reference.** JRC GSW is 1984–2021 Landsat at 30 m. Reservoir levels, channel
  shifts and anything after 2021 are not in it.
- **Sen1Floods11 domain gap.** The U-Net was trained on chips from other countries. The dataset
  has no Cauvery chips, and its scores (`metrics.json`) do not prove it works here. The Bolivia
  hold-out shows how much scores can drop in an unseen country.
- **Small labelled set.** Sen1Floods11's hand-labelled test split is only some tens of chips
  (count in `metrics.json`), and our Cauvery labels are a small sample made by one person.
  Treat all scores as indicative, not as a benchmark.
- **The baseline on Sen1Floods11 is only part of Phase 2.** Those chips have no pre-event image,
  so change detection and the exclusion masks could not be applied (stated in `metrics.json`).
- **The km² in Gold come from the classical method,** not the U-Net (see `sar_method`).
- **Sen1Floods11 licence** is not stated in its README or `Train.ipynb` (checked 2026-12-12).
  Cite: Bonafilia, Tellman, Anderson, Issenberg (2020), *Sen1Floods11*, CVPR Workshops.

Contains modified Copernicus Sentinel data.
