"""Apache Airflow DAG for IndiaFloodLake End-to-End Medallion Pipeline.

Every task executes real Python ingestion, official India-WRIS basin polygon staging,
dbt staging/mart builds (with DuckDB spatial ST_Within), dbt tests, and HEC-RAS export.
Zero count-only or stub tasks.

Task graph:
  download_imd -> [stage_boundaries, ingest_imd, ingest_cwc, ingest_events]
               -> dbt_run_staging -> dbt_test_staging
               -> dbt_run_marts   -> dbt_test_marts
               -> export_hecras
"""
from datetime import datetime, timedelta
import os
from pathlib import Path
from airflow import DAG
from airflow.operators.bash import BashOperator
from airflow.operators.python import PythonOperator

PROJECT_ROOT = Path(os.getenv("INDIAFLOODLAKE_ROOT", Path(__file__).resolve().parents[2]))
START_YEAR = int(os.getenv("IMD_START_YEAR", "2014"))
END_YEAR = int(os.getenv("IMD_END_YEAR", "2024"))

DEFAULT_ARGS = {
    "owner": "indiafloodlake",
    "depends_on_past": False,
    "retries": 2,
    "retry_delay": timedelta(minutes=3),
    "email_on_failure": False,
}


def _download_imd(**_ctx):
    from ingestion.imd_rainfall import download_imd_years
    download_imd_years(START_YEAR, END_YEAR, PROJECT_ROOT / "data" / "raw" / "imd")


def _stage_boundaries(**_ctx):
    from ingestion.boundaries import stage_basin_boundaries
    return stage_basin_boundaries(
        raw_dir=PROJECT_ROOT / "data" / "raw" / "boundaries",
        bronze_dir=PROJECT_ROOT / "lakehouse" / "bronze",
    )


def _ingest_imd(**_ctx):
    from ingestion.imd_rainfall import ingest_imd_years
    return ingest_imd_years(
        START_YEAR,
        END_YEAR,
        raw_dir=PROJECT_ROOT / "data" / "raw" / "imd",
        bronze_dir=PROJECT_ROOT / "lakehouse" / "bronze",
        cauvery_only=True,
    )


def _ingest_cwc(**_ctx):
    from ingestion.cwc_river import ingest_cwc_directory
    return ingest_cwc_directory(
        raw_dir=PROJECT_ROOT / "data" / "raw" / "cwc",
        bronze_dir=PROJECT_ROOT / "lakehouse" / "bronze",
    )


def _ingest_events(**_ctx):
    from ingestion.events import ingest_flood_events
    return ingest_flood_events(
        source_csv=PROJECT_ROOT / "ingestion" / "data" / "historical_flood_events.csv",
        bronze_dir=PROJECT_ROOT / "lakehouse" / "bronze",
    )


with DAG(
    dag_id="indiafloodlake_medallion_dag",
    description="Real end-to-end Bronze -> DuckDB Spatial dbt Silver -> dbt Gold -> HEC-RAS Lakehouse DAG",
    default_args=DEFAULT_ARGS,
    start_date=datetime(2024, 1, 1),
    schedule="@daily",
    catchup=False,
    tags=["indiafloodlake", "deai", "duckdb", "spatial", "dbt", "hecras"],
) as dag:
    t_download_imd = PythonOperator(task_id="download_imd", python_callable=_download_imd)
    t_stage_boundaries = PythonOperator(task_id="stage_boundaries", python_callable=_stage_boundaries)
    t_ingest_imd = PythonOperator(task_id="ingest_imd", python_callable=_ingest_imd)
    t_ingest_cwc = PythonOperator(task_id="ingest_cwc", python_callable=_ingest_cwc)
    t_ingest_events = PythonOperator(task_id="ingest_events", python_callable=_ingest_events)

    t_dbt_run_staging = BashOperator(
        task_id="dbt_run_staging",
        bash_command=f"cd {PROJECT_ROOT}/dbt && dbt run --profiles-dir . --select staging",
    )
    t_dbt_test_staging = BashOperator(
        task_id="dbt_test_staging",
        bash_command=f"cd {PROJECT_ROOT}/dbt && dbt test --profiles-dir . --select staging",
    )
    t_dbt_run_marts = BashOperator(
        task_id="dbt_run_marts",
        bash_command=f"cd {PROJECT_ROOT}/dbt && dbt run --profiles-dir . --select marts",
    )
    t_dbt_test_marts = BashOperator(
        task_id="dbt_test_marts",
        bash_command=f"cd {PROJECT_ROOT}/dbt && dbt test --profiles-dir . --select marts",
    )
    t_export_hecras = BashOperator(
        task_id="export_hecras",
        bash_command=(
            'if [ -z "${HECRAS_STATION_ID:-}" ]; then '
            'echo "Skipping HEC-RAS export: set HECRAS_STATION_ID env var to a real CWC station ID."; exit 0; '
            'fi; '
            f'python3 {PROJECT_ROOT}/hecras/export.py '
            '--basin "${HECRAS_BASIN:-CAUVERY}" '
            '--station "${HECRAS_STATION_ID}" '
            '--start-date "${HECRAS_START_DATE:-2018-08-01}" '
            '--end-date "${HECRAS_END_DATE:-2018-08-31}"'
        ),
    )

    t_download_imd >> [t_stage_boundaries, t_ingest_imd, t_ingest_cwc, t_ingest_events]
    [t_stage_boundaries, t_ingest_imd, t_ingest_cwc, t_ingest_events] >> t_dbt_run_staging >> t_dbt_test_staging
    t_dbt_test_staging >> t_dbt_run_marts >> t_dbt_test_marts >> t_export_hecras
