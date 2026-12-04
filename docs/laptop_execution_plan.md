# Laptop Execution & Incremental Git Commit Plan

Use this checklist on your laptop to set up Python 3.11 + Java 17, verify CI locally, acquire real data, run the pipeline and experiments, and build a clean commit history over several weeks.

---

## Step 1 — Set Up Python 3.11 & Java 17 and Verify Tests + Fixture dbt Build
```bash
python3.11 -m venv .venv && source .venv/bin/activate
make install
java -version                      # verify Java 17 is installed for PySpark Experiment 1
pytest tests/ -v
PYTHONPATH=. python scripts/prepare_ci_fixtures.py
cd dbt && DBT_BRONZE_DIR=../tests/fixtures/_ci_bronze dbt build --profiles-dir . --target ci && cd ..
```

## Step 2 — Download Official Basin Polygons & IMD 2014–2024 Rainfall
1. Download `basin_cwc_GeoJSON.zip` from NWIC National Water Data Portal (`https://nwdp.nwic.gov.in/`) into `data/raw/boundaries/`.
2. Run IMD download:
   ```bash
   make data START_YEAR=2014 END_YEAR=2024
   ```
3. Log both acquisitions (file path, source agency, exact URL, today's download date, licence/notes) in `data/raw/MANIFEST.csv`.
4. Commit the updated manifest (raw data stays git-ignored):
   ```bash
   git add data/raw/MANIFEST.csv
   git commit -m "docs(data): record IMD 2014-2024 and NWIC CWC basin polygon provenance in MANIFEST"
   ```

## Step 3 — Download 3+ Real Cauvery CWC Stations from India-WRIS
1. Visit `https://indiawris.gov.in/` and export daily water level (and discharge where available) for at least 3 Cauvery gauges (e.g., Biligundlu, Mettur / Urachikottai, Musiri, Kodumudi, or Upper Anicut) across 2014–2024 into `data/raw/cwc/`.
2. Record each CSV file, exact download URL, download date, vertical datum (if supplied), and observation convention (`08:00 IST` vs daily mean) in `data/raw/MANIFEST.csv`.
3. Commit the updated manifest:
   ```bash
   git add data/raw/MANIFEST.csv
   git commit -m "docs(data): log downloaded India-WRIS Cauvery gauge CSVs in MANIFEST"
   ```

## Step 4 — Verify & Add 8–12 Historical Flood Events (Primary-Source URLs Only)
Check each event independently and add 8–12 confirmed rows to `ingestion/data/historical_flood_events.csv` with the **direct article or agency report URL** (not a homepage — `ingestion/events.py` enforces this).

```bash
git add ingestion/data/historical_flood_events.csv
git commit -m "data(events): add verified 2014-2024 Cauvery flood events with primary-source URLs"
```

## Step 5 — Run End-to-End Pipeline & Tests (Spatial Polygon Join + dbt Marts)
```bash
make pipeline
make test
make dashboard   # visually inspect Gold tables in Streamlit
```

## Step 6 — Run Each Experiment & Commit Measured Results Separately
Run and inspect each experiment one at a time, committing each JSON artifact and replacing the `[PENDING: from ...]` placeholders in `README.md` and `docs/technical_report.md`:

1. **Experiment 1 (Storage & Query Scaling — DuckDB + PySpark)**:
   ```bash
   python3 experiments/bench_formats.py
   git add experiments/results/experiment1_bench_formats.json experiments/README.md
   git commit -m "exp(1): measure DuckDB formats and PySpark local[*] on partitioned Parquet"
   ```
2. **Experiment 2 (Data Quality & Rejects Audit)**:
   ```bash
   python3 experiments/quality_report.py
   git add experiments/results/experiment2_quality_report.json
   git commit -m "exp(2): audit Bronze rejects, ST_Within polygon exclusions, NULLs, and station gaps"
   ```
3. **Experiment 3 (Flood-Event Rainfall-to-Peak Lag — Complete Windows Only)**:
   ```bash
   python3 experiments/event_analysis.py
   git add experiments/results/experiment3_event_analysis.json
   git commit -m "exp(3): measure complete-window 3d/7d rainfall-to-peak lag across verified Cauvery events"
   ```
4. **HEC-RAS Export Verification & Final Technical Report**:
   ```bash
   make hecras STATION_ID=<your_real_cwc_station_id> HECRAS_START=2018-08-01 HECRAS_END=2018-08-31
   git add README.md docs/technical_report.md
   git commit -m "docs(report): populate README and technical report with measured 2014-2024 results"
   ```
