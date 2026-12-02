"""Curated Historical Indian Flood Events Ingestion (Bronze Layer).

Reads ingestion/data/historical_flood_events.csv (populated only with manually verified
events and specific report/news URLs — never generic agency homepages) and writes
a strictly typed Bronze Parquet table even when zero events are staged yet.
"""
from __future__ import annotations

import argparse
from datetime import datetime, timezone
import json
from pathlib import Path
import pandas as pd
import pyarrow as pa
import pyarrow.parquet as pq

EVENTS_SCHEMA = pa.schema(
    [
        ("event_id", pa.string()),
        ("event_name", pa.string()),
        ("basin_code", pa.string()),
        ("start_date", pa.string()),
        ("end_date", pa.string()),
        ("affected_districts", pa.string()),
        ("severity", pa.string()),
        ("official_source_url", pa.string()),
        ("notes", pa.string()),
        ("ingested_at", pa.string()),
        ("source_file", pa.string()),
    ]
)


def ingest_flood_events(
    source_csv: Path = Path("ingestion/data/historical_flood_events.csv"),
    bronze_dir: Path = Path("lakehouse/bronze"),
) -> dict:
    df = pd.read_csv(source_csv, dtype=str)
    if len(df) > 0:
        df["start_date"] = pd.to_datetime(df["start_date"], errors="raise").dt.strftime("%Y-%m-%d")
        df["end_date"] = pd.to_datetime(df["end_date"], errors="raise").dt.strftime("%Y-%m-%d")
    df["ingested_at"] = datetime.now(timezone.utc).isoformat()
    df["source_file"] = source_csv.name

    out_dir = bronze_dir / "flood_events"
    out_dir.mkdir(parents=True, exist_ok=True)
    out_file = out_dir / "part.parquet"
    table = pa.Table.from_pandas(df, schema=EVENTS_SCHEMA, preserve_index=False)
    pq.write_table(table, out_file)

    return {"events_ingested": len(df), "bronze_parquet": str(out_file)}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Ingest verified historical flood events into Bronze Parquet")
    parser.add_argument("--source-csv", type=Path, default=Path("ingestion/data/historical_flood_events.csv"))
    parser.add_argument("--bronze-dir", type=Path, default=Path("lakehouse/bronze"))
    args = parser.parse_args()
    print(json.dumps(ingest_flood_events(args.source_csv, args.bronze_dir), indent=2))
