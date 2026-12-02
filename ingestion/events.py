"""Curated Historical Indian Flood Events Ingestion (Bronze Layer).

Reads `ingestion/data/historical_flood_events.csv` (populated only with manually verified
events and specific report/news article URLs — rejects generic agency homepages like
`https://cwc.gov.in/` or `https://ndma.gov.in/`) and writes a strictly typed Bronze Parquet
table even when zero events are staged yet.
"""
from __future__ import annotations

import argparse
from datetime import datetime, timezone
import json
from pathlib import Path
from urllib.parse import urlparse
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


def is_specific_source_url(url: str) -> bool:
    """Return True only if `url` is an http(s) URL pointing to a specific report/article, not a root homepage."""
    if not isinstance(url, str) or not url.strip():
        return False
    parsed = urlparse(url.strip())
    if parsed.scheme not in ("http", "https") or not parsed.netloc:
        return False
    path = parsed.path.strip("/")
    return bool(path) or bool(parsed.query)


def ingest_flood_events(
    source_csv: Path = Path("ingestion/data/historical_flood_events.csv"),
    bronze_dir: Path = Path("lakehouse/bronze"),
) -> dict:
    df = pd.read_csv(source_csv, dtype=str)
    if len(df) > 0:
        df["start_date"] = pd.to_datetime(df["start_date"], errors="raise").dt.strftime("%Y-%m-%d")
        df["end_date"] = pd.to_datetime(df["end_date"], errors="raise").dt.strftime("%Y-%m-%d")
        bad_dates = df[df["end_date"] < df["start_date"]]
        if len(bad_dates) > 0:
            raise ValueError(f"Flood event rows have end_date < start_date: {bad_dates['event_id'].tolist()}")

        bad_urls = df[~df["official_source_url"].apply(is_specific_source_url)]
        if len(bad_urls) > 0:
            raise ValueError(
                "Each flood event must cite a specific report/news article URL (not a generic homepage): "
                f"{bad_urls[['event_id', 'official_source_url']].to_dict(orient='records')}"
            )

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
