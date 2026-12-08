"""CWC / India-WRIS River Gauge Ingestion (Bronze Layer).

Parses downloaded India-WRIS CSV files, validates station IDs, coordinates, dates,
and physical bounds, preserves missing stage/discharge readings strictly as NULL,
writes rejected rows to lakehouse/bronze/rejects/ with `reject_reason`, and stores
idempotent Bronze Parquet keyed by SHA-256 source checksum.
"""
from __future__ import annotations

import argparse
from datetime import datetime, timezone
import hashlib
import json
from pathlib import Path
import pandas as pd
import pyarrow as pa
import pyarrow.parquet as pq

CWC_SOURCE_URL = "https://indiawris.gov.in/"


def compute_sha256(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def validate_cwc_dataframe(
    df: pd.DataFrame,
    source_file: str,
    ingestion_id: str,
    source_url: str = CWC_SOURCE_URL,
) -> tuple[pd.DataFrame, pd.DataFrame]:
    """Validate CWC / India-WRIS gauge records into (accepted_df, rejected_df)."""
    work = df.copy()
    work.columns = [c.strip().lower() for c in work.columns]

    col_aliases = {
        "station_code": "station_id",
        "site_id": "station_id",
        "site_name": "station_name",
        "river": "river_name",
        "basin": "basin_name",
        "lat": "latitude",
        "lon": "longitude",
        "lng": "longitude",
        "datetime": "timestamp",
        "obs_timestamp": "timestamp",
        "date": "timestamp",
        "water_level": "water_level_m",
        "stage_m": "water_level_m",
        "discharge": "discharge_cumecs",
        "flow_cumecs": "discharge_cumecs",
    }
    work = work.rename(columns={k: v for k, v in col_aliases.items() if k in work.columns and v not in work.columns})

    for required in ("station_id", "station_name", "river_name", "latitude", "longitude", "timestamp"):
        if required not in work.columns:
            work[required] = pd.NA

    # Keep missing hydrological values and metadata strictly NULL (pd.NA); never invent defaults.
    for nullable_col in ("water_level_m", "discharge_cumecs", "basin_name", "state", "datum", "warning_level_m", "danger_level_m"):
        if nullable_col not in work.columns:
            work[nullable_col] = pd.NA

    work["obs_ts"] = pd.to_datetime(work["timestamp"], errors="coerce")
    work["obs_date"] = work["obs_ts"].dt.strftime("%Y-%m-%d")
    work["latitude"] = pd.to_numeric(work["latitude"], errors="coerce")
    work["longitude"] = pd.to_numeric(work["longitude"], errors="coerce")
    work["water_level_m"] = pd.to_numeric(work["water_level_m"], errors="coerce")
    work["discharge_cumecs"] = pd.to_numeric(work["discharge_cumecs"], errors="coerce")
    work["warning_level_m"] = pd.to_numeric(work["warning_level_m"], errors="coerce")
    work["danger_level_m"] = pd.to_numeric(work["danger_level_m"], errors="coerce")

    # Never coerce sentinel gaps to 0
    work.loc[work["water_level_m"].isin([-999.0, -9999.0]), "water_level_m"] = pd.NA
    work.loc[work["discharge_cumecs"].isin([-999.0, -9999.0]), "discharge_cumecs"] = pd.NA

    reasons = pd.Series("", index=work.index, dtype="object")
    missing_meta = (
        work["station_id"].isna()
        | (work["station_id"].astype(str).str.strip() == "")
        | work["station_name"].isna()
        | work["river_name"].isna()
    )
    reasons = reasons.mask(missing_meta, "MISSING_STATION_METADATA")
    reasons = reasons.mask((reasons == "") & work["obs_ts"].isna(), "INVALID_TIMESTAMP")

    bad_coord = (
        work["latitude"].isna()
        | work["longitude"].isna()
        | ~work["latitude"].between(6.0, 38.0)
        | ~work["longitude"].between(68.0, 98.0)
    )
    reasons = reasons.mask((reasons == "") & bad_coord, "OUT_OF_INDIA_BOUNDS")

    neg_discharge = work["discharge_cumecs"].notna() & (work["discharge_cumecs"] < 0.0)
    reasons = reasons.mask((reasons == "") & neg_discharge, "NEGATIVE_DISCHARGE")

    dup_mask = (reasons == "") & work.duplicated(subset=["station_id", "obs_date"], keep="first")
    reasons = reasons.mask(dup_mask, "DUPLICATE_STATION_DATE")

    ingested_at = datetime.now(timezone.utc).isoformat()
    work["ingestion_id"] = ingestion_id
    work["source_file"] = source_file
    work["ingested_at"] = ingested_at
    work["source_url"] = source_url

    rejected = work[reasons != ""].copy()
    rejected["reject_reason"] = reasons[reasons != ""]
    accepted = work[reasons == ""].copy()

    cols = [
        "station_id", "station_name", "river_name", "basin_name", "state",
        "latitude", "longitude", "obs_date", "water_level_m", "discharge_cumecs",
        "datum", "ingestion_id", "source_file", "ingested_at", "source_url",
    ]
    for opt in ("warning_level_m", "danger_level_m"):
        if opt in accepted.columns:
            cols.insert(10, opt)

    return accepted[cols], rejected[[c for c in cols if c in rejected.columns] + ["reject_reason"]]


def ingest_cwc_directory(
    raw_dir: Path = Path("data/raw/cwc"),
    bronze_dir: Path = Path("lakehouse/bronze"),
) -> dict:
    raw_dir.mkdir(parents=True, exist_ok=True)
    registry_path = bronze_dir / "_cwc_checksums.json"
    registry = json.loads(registry_path.read_text(encoding="utf-8")) if registry_path.exists() else {}

    out_path = bronze_dir / "cwc_river" / "part.parquet"
    rej_path = bronze_dir / "rejects" / "cwc_rejects.parquet"

    # Checksum every current CSV; Bronze is a single file, so it must always reflect ALL of them.
    csv_paths = sorted(raw_dir.glob("*.csv"))
    current = {p.name: compute_sha256(p) for p in csv_paths}
    changed = [name for name, h in current.items() if registry.get(name) != h]
    removed = [name for name in registry if name not in current]

    if not changed and not removed and out_path.exists():
        return {"files_processed": [], "accepted_rows": 0, "rejected_rows": 0}

    # Something changed: rebuild Bronze from every CSV so unchanged stations are never dropped.
    accepted_frames: list[pd.DataFrame] = []
    rejected_frames: list[pd.DataFrame] = []
    ingestion_id = f"ING-CWC-{datetime.now(timezone.utc).strftime('%Y%m%d%H%M%S')}"
    for csv_path in csv_paths:
        df = pd.read_csv(csv_path, na_values=["", "NA", "NULL", "NaN", "-999", "-9999"])
        acc, rej = validate_cwc_dataframe(df, source_file=csv_path.name, ingestion_id=ingestion_id)
        accepted_frames.append(acc)
        if len(rej) > 0:
            rejected_frames.append(rej)

    if accepted_frames:
        out_path.parent.mkdir(parents=True, exist_ok=True)
        merged = pd.concat(accepted_frames, ignore_index=True).drop_duplicates(subset=["station_id", "obs_date"], keep="last")
        pq.write_table(pa.Table.from_pandas(merged, preserve_index=False), out_path)
    elif out_path.exists():
        out_path.unlink()  # all source CSVs removed: Bronze must not keep orphaned rows

    if rejected_frames:
        rej_path.parent.mkdir(parents=True, exist_ok=True)
        pq.write_table(
            pa.Table.from_pandas(pd.concat(rejected_frames, ignore_index=True), preserve_index=False),
            rej_path,
        )
    elif rej_path.exists():
        rej_path.unlink()  # rejects are rebuilt too, so stale rejects must not linger

    registry_path.parent.mkdir(parents=True, exist_ok=True)
    registry_path.write_text(json.dumps(current, indent=2, sort_keys=True), encoding="utf-8")

    return {
        "files_processed": changed,
        "files_removed": removed,
        "accepted_rows": sum(len(f) for f in accepted_frames),
        "rejected_rows": sum(len(f) for f in rejected_frames),
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="CWC / India-WRIS River Gauge Bronze Ingestion")
    parser.add_argument("--raw-dir", type=Path, default=Path("data/raw/cwc"))
    parser.add_argument("--bronze-dir", type=Path, default=Path("lakehouse/bronze"))
    args = parser.parse_args()
    print(json.dumps(ingest_cwc_directory(args.raw_dir, args.bronze_dir), indent=2))
