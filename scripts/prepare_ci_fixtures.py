"""Prepare temporary Bronze Parquet fixtures for CI `dbt build` runs.

Reads ONLY the tiny synthetic test fixtures under `tests/fixtures/` plus the header-only
`ingestion/data/historical_flood_events.csv` and runs the real ingestion validators to write
Parquet/GeoJSON into `tests/fixtures/_ci_bronze/`. Never touches `data/raw/` or downloads
data from the internet.
"""
from __future__ import annotations

import argparse
from pathlib import Path
import shutil
import pandas as pd
import pyarrow as pa
import pyarrow.parquet as pq

from ingestion.boundaries import normalize_basin_geojson
from ingestion.cwc_river import validate_cwc_dataframe
from ingestion.events import ingest_flood_events
from ingestion.imd_rainfall import validate_imd_dataframe


def build_ci_bronze_fixtures(
    fixtures_dir: Path = Path("tests/fixtures"),
    out_bronze_dir: Path = Path("tests/fixtures/_ci_bronze"),
) -> None:
    if out_bronze_dir.exists():
        shutil.rmtree(out_bronze_dir)
    out_bronze_dir.mkdir(parents=True, exist_ok=True)

    # 1. Stage synthetic test basin polygon fixture
    normalize_basin_geojson(
        source_path=fixtures_dir / "basin_boundary_fixture.geojson",
        out_geojson=out_bronze_dir / "boundaries" / "basins.geojson",
    )

    # 2. Validate IMD fixture CSV -> year-partitioned Bronze Parquet
    imd_df = pd.read_csv(fixtures_dir / "imd_sample_extract.csv")
    imd_accepted, _ = validate_imd_dataframe(
        imd_df,
        source_file="imd_sample_extract.csv",
        ingestion_id="CI-FIXTURE-IMD",
        cauvery_only=False,
    )
    for year, group in imd_accepted.groupby("year"):
        part_dir = out_bronze_dir / "imd_rain" / f"year={int(year)}"
        part_dir.mkdir(parents=True, exist_ok=True)
        pq.write_table(pa.Table.from_pandas(group, preserve_index=False), part_dir / "part.parquet")

    # 3. Validate CWC fixture CSV -> Bronze Parquet
    cwc_df = pd.read_csv(
        fixtures_dir / "cwc_sample_extract.csv",
        na_values=["", "NA", "NULL", "NaN", "-999", "-9999"],
    )
    cwc_accepted, _ = validate_cwc_dataframe(
        cwc_df,
        source_file="cwc_sample_extract.csv",
        ingestion_id="CI-FIXTURE-CWC",
    )
    cwc_dir = out_bronze_dir / "cwc_river"
    cwc_dir.mkdir(parents=True, exist_ok=True)
    pq.write_table(pa.Table.from_pandas(cwc_accepted, preserve_index=False), cwc_dir / "part.parquet")

    # 4. Ingest header-only flood events schema -> Bronze Parquet
    ingest_flood_events(
        source_csv=Path("ingestion/data/historical_flood_events.csv"),
        bronze_dir=out_bronze_dir,
    )


def main() -> None:
    parser = argparse.ArgumentParser(description="Build temporary CI Bronze fixtures from tests/fixtures/")
    parser.add_argument("--fixtures-dir", type=Path, default=Path("tests/fixtures"))
    parser.add_argument("--out-dir", type=Path, default=Path("tests/fixtures/_ci_bronze"))
    args = parser.parse_args()
    build_ci_bronze_fixtures(args.fixtures_dir, args.out_dir)
    print(f"Prepared CI Bronze fixtures in {args.out_dir}")


if __name__ == "__main__":
    main()
