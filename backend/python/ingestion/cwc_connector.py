"""CWC / India-WRIS River Gauge Connector (CSV & Parquet).

Preserves missing water-level and discharge measurements as NULL rather than
silently coercing missing values to zero or conflating water level with discharge.
"""
from datetime import datetime, timezone
from io import BytesIO
from pathlib import Path
import re
import pandas as pd
import pyarrow as pa
import pyarrow.parquet as pq


def _sanitize_name(name: str) -> str:
    return re.sub(r"[^a-zA-Z0-9._-]", "_", Path(name).name)


def ingest_cwc_file(raw_bytes: bytes, file_name: str, lakehouse_dir: Path) -> dict:
    safe_name = _sanitize_name(file_name)
    ts = datetime.now(timezone.utc)
    ingestion_id = f"ING-CWC-{ts.strftime('%Y%m%d%H%M%S')}"

    bronze_raw_dir = (lakehouse_dir / "bronze" / "raw").resolve()
    bronze_pq_dir = (lakehouse_dir / "bronze" / "parquet").resolve()
    bronze_raw_dir.mkdir(parents=True, exist_ok=True)
    bronze_pq_dir.mkdir(parents=True, exist_ok=True)

    raw_out = bronze_raw_dir / f"{ingestion_id}_{safe_name}"
    raw_out.write_bytes(raw_bytes)

    ext = Path(safe_name).suffix.lower()
    if ext == ".csv":
        df = pd.read_csv(BytesIO(raw_bytes), na_values=["", "NA", "NULL", "NaN", "-999"])
    elif ext == ".parquet":
        df = pd.read_parquet(BytesIO(raw_bytes))
    else:
        raise ValueError(f"Unsupported CWC file format: {ext}")

    df.columns = [c.strip().lower() for c in df.columns]
    total_rows = len(df)

    df["obs_timestamp"] = pd.to_datetime(df.get("timestamp", df.get("obs_timestamp")), errors="coerce")
    df["latitude"] = pd.to_numeric(df["latitude"], errors="coerce")
    df["longitude"] = pd.to_numeric(df["longitude"], errors="coerce")
    df["water_level_m"] = pd.to_numeric(df.get("water_level_m", df.get("water_level")), errors="coerce")
    if "discharge_cumecs" in df.columns:
        df["discharge_cumecs"] = pd.to_numeric(df["discharge_cumecs"], errors="coerce")
    else:
        df["discharge_cumecs"] = pd.NA

    valid_mask = (
        df["station_id"].notna()
        & df["obs_timestamp"].notna()
        & df["latitude"].between(6.0, 38.0)
        & df["longitude"].between(68.0, 98.0)
    )

    accepted = df[valid_mask].drop_duplicates(subset=["station_id", "obs_timestamp"]).copy()
    accepted["ingestion_id"] = ingestion_id
    accepted["data_origin"] = "USER_UPLOADED_CWC"
    accepted["ingested_at"] = ts.isoformat()

    pq_out = bronze_pq_dir / f"{ingestion_id}_cwc.parquet"
    pq.write_table(pa.Table.from_pandas(accepted, preserve_index=False), pq_out)

    return {
        "ingestion_id": ingestion_id,
        "total_rows": total_rows,
        "accepted_rows": len(accepted),
        "rejected_rows": int((~valid_mask).sum()),
        "missing_level_nulls": int(accepted["water_level_m"].isna().sum()),
        "bronze_parquet": str(pq_out),
    }
