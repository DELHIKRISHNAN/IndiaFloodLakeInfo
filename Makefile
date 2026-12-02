.PHONY: help install data pipeline dbt-run dbt-test test bench hecras dashboard clean

PYTHON ?= python3
START_YEAR ?= 2014
END_YEAR ?= 2024

help:
	@echo "IndiaFloodLake — DEAI Pipeline Commands"
	@echo "  make install    Install Python dependencies (requirements.txt)"
	@echo "  make data       Download real IMD 0.25-deg rainfall via imdlib ($(START_YEAR)-$(END_YEAR))"
	@echo "  make pipeline   Run end-to-end Bronze -> dbt Silver -> dbt Gold -> dbt Tests -> HEC-RAS"
	@echo "  make test       Run pytest ingestion unit tests and dbt schema tests"
	@echo "  make bench      Run Experiments 1 (storage/query scaling), 2 (data quality), and 3 (flood lag)"
	@echo "  make hecras     Export validated HEC-RAS boundary hydrographs from Gold tables"
	@echo "  make dashboard  Start the interactive IndiaFloodLake web dashboard on port 3000"
	@echo "  make clean      Remove rebuilt lakehouse DuckDB/Parquet files (keeps raw data untouched)"

install:
	$(PYTHON) -m pip install -r requirements.txt

data:
	$(PYTHON) ingestion/imd_rainfall.py --download-only --start-year $(START_YEAR) --end-year $(END_YEAR)

pipeline:
	$(PYTHON) ingestion/imd_rainfall.py --start-year $(START_YEAR) --end-year $(END_YEAR)
	$(PYTHON) ingestion/cwc_river.py
	$(PYTHON) ingestion/events.py
	cd dbt && dbt run --profiles-dir . --select staging
	cd dbt && dbt test --profiles-dir . --select staging
	cd dbt && dbt run --profiles-dir . --select marts
	cd dbt && dbt test --profiles-dir . --select marts

dbt-run:
	cd dbt && dbt run --profiles-dir .

dbt-test:
	cd dbt && dbt test --profiles-dir .

test:
	pytest tests/ -v
	cd dbt && dbt test --profiles-dir .

bench:
	$(PYTHON) experiments/bench_formats.py
	$(PYTHON) experiments/quality_report.py
	$(PYTHON) experiments/event_analysis.py

hecras:
	$(PYTHON) hecras/export.py --basin CAUVERY --station CWC-TN-CAU-04 --start-date 2024-11-20 --end-date 2024-12-15

dashboard:
	npm run dev

clean:
	rm -rf lakehouse/warehouse/*.duckdb* lakehouse/bronze/parquet lakehouse/silver lakehouse/gold dbt/target
