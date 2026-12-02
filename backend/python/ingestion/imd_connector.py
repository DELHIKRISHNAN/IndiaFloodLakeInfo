"""IMD Gridded Rainfall Connector (CSV, NetCDF via xarray, Parquet via PyArrow).

Note: Official IMD archives (https://mausam.imd.gov.in/) require manual portal download.
This connector archives original files in Bronze, preserves SQL NULLs (never replacing
missing rainfall with 0), validates Indian geospatial bounds, and writes Bronze Parquet.
"""
from datetime import datetime, timezone
from io import BytesIO
from pathlib import Path
import re
import pandas as pd
import pyarrow as pa
import pyarrow.parquet as pq
import xarray as xr

INDIA_LAT_MIN, INDIA_LAT_MAX = 6.0, 38.0
INDIA_LON_MIN, INDIA_LON_MAX = 68.0, 98.0


def _sanitize_name(name: str) -> str:
    return re.sub(r"[^a-zA-Z0-9._-]", "_", Path(name).name)


def parse_imd_dataframe(raw_bytes: bytes, file_name: str) -> pd.DataFrame:
    ext = Path(file_name).suffix.lower()
    if ext == ".csv":
        df = pd.read_csv(BytesIO(raw_bytes), na_values=["", "NA", "NULL", "NaN", "-999", "-9999"])
    elif ext in {".nc", ".nc4"}:
        ds = xr.open_dataset(BytesIO(raw_bytes))
        df = ds.to_dataframe().reset_index()
        ds.close()
    elif ext == ".parquet":
        df = pd.read_parquet(BytesIO(raw_bytes))
    else:
        raise ValueError(f"Unsupported IMD file format: {ext}")

    df.columns = [c.strip().lower() for c in df.columns]
    rename_map = {"lat": "latitude", "lon": "longitude", "rf": "rainfall_mm", "rainfall": "rainfall_mm", "time": "date"}
    df = df.rename(columns={k: v for k, v in rename_map.items() if k in df.columns})
    return df


def ingest_imd_file(raw_bytes: bytes, file_name: str, lakehouse_dir: Path) -> dict:
    safe_name = _sanitize_name(file_name)
    ts = datetime.now(timezone.utc)
    ingestion_id = f"ING-IMD-{ts.strftime('%Y%m%d%H%M%S')}"

    bronze_raw_dir = (lakehouse_dir / "bronze" / "raw").resolve()
    bronze_pq_dir = (lakehouse_dir / "bronze" / "parquet").resolve()
    bronze_raw_dir.mkdir(parents=True, exist_ok=True)
    bronze_pq_dir.mkdir(parents=True, exist_ok=True)

    raw_out = bronze_raw_dir / f"{ingestion_id}_{safe_name}"
    raw_out.write_bytes(raw_bytes)

    df = parse_imd_dataframe(raw_bytes, safe_name)
    total_rows = len(df)

    df["date"] = pd.to_datetime(df["date"], errors="coerce").dt.strftime("%Y-%m-%d")
    df["latitude"] = pd.to_numeric(df["latitude"], errors="coerce")
    df["longitude"] = pd.to_numeric(df["longitude"], errors="coerce")
    df["rainfall_mm"] = pd.to_numeric(df["rainfall_mm"], errors="coerce")

    valid_mask = (
        df["date"].notna()
        & df["latitude"].between(INDIA_LAT_MIN, INDIA_LAT_MAX)
        & df["longitude"].between(INDIA_LON_MIN, INDIA_LON_MAX)
        & (df["rainfall_mm"].isna() | df["rainfall_mm"].between(0.0, 1000.0))
    )
    accepted = df[valid_mask].drop_duplicates(subset=["date", "latitude", "longitude"]).copy()
    accepted["ingestion_id"] = ingestion_id
    accepted["source_file"] = raw_out.name
    accepted["data_origin"] = "USER_UPLOADED_IMD"
    accepted["ingested_at"] = ts.isoformat()

    pq_out = bronze_pq_dir / f"{ingestion_id}_imd.parquet"
    pq.write_table(pa.Table.from_pandas(accepted, preserve_index=False), pq_out)

    return {
        "ingestion_id": ingestion_id,
        "total_rows": total_rows,
        "accepted_rows": len(accepted),
        "rejected_rows": int((~valid_mask).sum()),
        "missing_rainfall_nulls": int(accepted["rainfall_mm"].isna().sum()),
        "bronze_parquet": str(pq_out),
    }
