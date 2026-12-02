.PHONY: help install data boundaries pipeline dbt-run dbt-test test bench hecras dashboard clean clean-ai-studio

PYTHON ?= python3
START_YEAR ?= 2014
END_YEAR ?= 2024
BASIN ?= CAUVERY
STATION_ID ?=
HECRAS_START ?= 2018-08-01
HECRAS_END ?= 2018-08-31

help:
	@echo "IndiaFloodLake — Pipeline & Benchmark Targets"
	@echo "  make install                                   Install Python dependencies (requirements.txt)"
	@echo "  make data                                      Download real IMD 0.25-deg rainfall via imdlib ($(START_YEAR)-$(END_YEAR))"
	@echo "  make boundaries                                Stage official India-WRIS/NWIC basin GeoJSON into Bronze"
	@echo "  make pipeline                                  Run Bronze ingestion + boundaries -> dbt staging/test -> dbt marts/test"
	@echo "  make test                                      Run pytest unit tests and dbt tests"
	@echo "  make bench                                     Run Experiments 1, 2, and 3 into experiments/results/"
	@echo "  make hecras STATION_ID=<cwc_station_id>        Export HEC-RAS boundary series for a real CWC station ID"
	@echo "  make dashboard                                 Start the read-only Python Streamlit dashboard"
	@echo "  make clean                                     Remove rebuilt DuckDB/Parquet files (keeps data/raw untouched)"
	@echo "  make clean-ai-studio                           Remove AI Studio TypeScript preview files for pure-Python GitHub submission"

install:
	$(PYTHON) -m pip install -r requirements.txt

data:
	$(PYTHON) ingestion/imd_rainfall.py --download-only --start-year $(START_YEAR) --end-year $(END_YEAR)

boundaries:
	$(PYTHON) ingestion/boundaries.py

pipeline:
	$(PYTHON) ingestion/boundaries.py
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
	@if [ -z "$(STATION_ID)" ]; then \
		echo "Error: set STATION_ID=<real_cwc_station_id>, e.g. make hecras STATION_ID=BILIGUNDLU HECRAS_START=2018-08-01 HECRAS_END=2018-08-31"; \
		exit 1; \
	fi
	$(PYTHON) hecras/export.py --basin $(BASIN) --station $(STATION_ID) --start-date $(HECRAS_START) --end-date $(HECRAS_END)

dashboard:
	streamlit run dashboard/app.py

clean:
	rm -rf lakehouse/warehouse/*.duckdb* lakehouse/bronze/imd_rain lakehouse/bronze/cwc_river lakehouse/bronze/flood_events lakehouse/bronze/boundaries lakehouse/bronze/rejects dbt/target

clean-ai-studio:
	bash scripts/strip_ai_studio_preview.sh --apply
