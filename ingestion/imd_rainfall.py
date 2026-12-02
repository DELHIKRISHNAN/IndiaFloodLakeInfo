"""IMD 0.25-deg Daily Gridded Rainfall Ingestion (Bronze Layer).

Downloads official IMD daily rainfall (.grd) via `imdlib` (keeping raw files immutable
under data/raw/imd/), maps -999.0 missing/ocean sentinel values strictly to NULL (never 0),
validates India bounds and physical rainfall range [0, 1000] mm/day, writes rejected rows
with `reject_reason` to bronze/rejects/, and writes year-partitioned Bronze Parquet
idempotently using SHA-256 file checksums.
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

INDIA_LAT_MIN, INDIA_LAT_MAX = 6.0, 38.0
INDIA_LON_MIN, INDIA_LON_MAX = 68.0, 98.0
CAUVERY_LAT_MIN, CAUVERY_LAT_MAX = 10.0, 13.5
CAUVERY_LON_MIN, CAUVERY_LON_MAX = 75.5, 80.0
IMD_SOURCE_URL = "https://www.imdpune.gov.in/cmpg/Griddata/Rainfall_25_NetCDF.html"


def compute_sha256(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def load_checksum_registry(registry_path: Path) -> dict[str, str]:
    if not registry_path.exists():
        return {}
    return json.loads(registry_path.read_text(encoding="utf-8"))


def save_checksum_registry(registry_path: Path, registry: dict[str, str]) -> None:
    registry_path.parent.mkdir(parents=True, exist_ok=True)
    registry_path.write_text(json.dumps(registry, indent=2, sort_keys=True), encoding="utf-8")


def validate_imd_dataframe(
    df: pd.DataFrame,
    source_file: str,
    ingestion_id: str,
    source_url: str = IMD_SOURCE_URL,
    cauvery_only: bool = True,
) -> tuple[pd.DataFrame, pd.DataFrame]:
    """Validate IMD rainfall records, returning (accepted_df, rejected_df).

    Rules:
    - Sentinel -999.0 / -9999.0 is mapped to NaN (SQL NULL), never coerced to 0.
    - Coordinates outside India (6-38N, 68-98E) are routed to rejects.
    - Rainfall < 0 or > 1000 mm/day is routed to rejects.
    - Duplicate (date, latitude, longitude) rows are routed to rejects with reason DUPLICATE_KEY.
    """
    work = df.copy()
    work.columns = [c.strip().lower() for c in work.columns]
    rename_map = {"time": "date", "lat": "latitude", "lon": "longitude", "rain": "rainfall_mm", "rf": "rainfall_mm"}
    work = work.rename(columns={k: v for k, v in rename_map.items() if k in work.columns})

    ingested_at = datetime.now(timezone.utc).isoformat()
    work["date_parsed"] = pd.to_datetime(work["date"], errors="coerce")
    work["latitude"] = pd.to_numeric(work["latitude"], errors="coerce")
    work["longitude"] = pd.to_numeric(work["longitude"], errors="coerce")
    work["rainfall_mm"] = pd.to_numeric(work["rainfall_mm"], errors="coerce")

    # Convert IMD -999 sentinel strictly to NULL (NaN), NEVER 0.0
    work.loc[work["rainfall_mm"].isin([-999.0, -9999.0]), "rainfall_mm"] = pd.NA

    if cauvery_only:
        in_bbox = (
            work["latitude"].between(CAUVERY_LAT_MIN, CAUVERY_LAT_MAX)
            & work["longitude"].between(CAUVERY_LON_MIN, CAUVERY_LON_MAX)
        )
        work = work[in_bbox].copy()

    reasons = pd.Series("", index=work.index, dtype="object")
    reasons = reasons.mask(work["date_parsed"].isna(), "INVALID_DATE")
    bad_coord = (
        work["latitude"].isna()
        | work["longitude"].isna()
        | ~work["latitude"].between(INDIA_LAT_MIN, INDIA_LAT_MAX)
        | ~work["longitude"].between(INDIA_LON_MIN, INDIA_LON_MAX)
    )
    reasons = reasons.mask((reasons == "") & bad_coord, "OUT_OF_INDIA_BOUNDS")

    bad_rain = work["rainfall_mm"].notna() & (
        (work["rainfall_mm"] < 0.0) | (work["rainfall_mm"] > 1000.0)
    )
    reasons = reasons.mask((reasons == "") & bad_rain, "RAINFALL_OUT_OF_RANGE")

    work["obs_date"] = work["date_parsed"].dt.strftime("%Y-%m-%d")
    dup_mask = (reasons == "") & work.duplicated(subset=["obs_date", "latitude", "longitude"], keep="first")
    reasons = reasons.mask(dup_mask, "DUPLICATE_KEY")

    work["ingestion_id"] = ingestion_id
    work["source_file"] = source_file
    work["ingested_at"] = ingested_at
    work["source_url"] = source_url

    rejected = work[reasons != ""].copy()
    rejected["reject_reason"] = reasons[reasons != ""]

    accepted = work[reasons == ""].copy()
    accepted["year"] = accepted["date_parsed"].dt.year.astype("int32")

    keep_cols = [
        "obs_date", "year", "latitude", "longitude", "rainfall_mm",
        "ingestion_id", "source_file", "ingested_at", "source_url",
    ]
    if "district" in accepted.columns:
        keep_cols.insert(5, "district")
    if "basin" in accepted.columns:
        keep_cols.insert(6, "basin")

    return accepted[keep_cols], rejected[[c for c in keep_cols if c in rejected.columns] + ["reject_reason"]]


def download_imd_years(start_year: int, end_year: int, raw_dir: Path) -> None:
    """Download official IMD 0.25-deg rainfall .grd files via imdlib without overwriting existing years."""
    import imdlib as imd

    raw_dir.mkdir(parents=True, exist_ok=True)
    imd.get_data("rain", start_year, end_year, fn_format="yearwise", file_dir=str(raw_dir))


def ingest_imd_years(
    start_year: int,
    end_year: int,
    raw_dir: Path = Path("data/raw/imd"),
    bronze_dir: Path = Path("lakehouse/bronze"),
    cauvery_only: bool = True,
) -> dict:
    import imdlib as imd

    registry_path = bronze_dir / "_imd_checksums.json"
    registry = load_checksum_registry(registry_path)
    total_accepted = 0
    total_rejected = 0
    years_processed: list[int] = []

    for year in range(start_year, end_year + 1):
        grd_file = raw_dir / "rain" / f"{year}.grd"
        if not grd_file.exists():
            grd_file = raw_dir / f"{year}.grd"
        if not grd_file.exists():
            continue

        file_hash = compute_sha256(grd_file)
        reg_key = f"{grd_file.name}|{'cauvery' if cauvery_only else 'all_india'}"
        if registry.get(reg_key) == file_hash:
            continue  # Idempotent skip

        data = imd.open_data("rain", year, year, fn_format="yearwise", file_dir=str(raw_dir))
        ds = data.get_xarray()
        ds = ds.where(ds["rain"] != -999.0)
        df = ds.to_dataframe().reset_index()

        ingestion_id = f"ING-IMD-{year}-{datetime.now(timezone.utc).strftime('%Y%m%d%H%M%S')}"
        accepted, rejected = validate_imd_dataframe(
            df, source_file=grd_file.name, ingestion_id=ingestion_id, cauvery_only=cauvery_only
        )

        out_dir = bronze_dir / "imd_rain" / f"year={year}"
        out_dir.mkdir(parents=True, exist_ok=True)
        pq.write_table(pa.Table.from_pandas(accepted, preserve_index=False), out_dir / "part.parquet")

        if len(rejected) > 0:
            rej_dir = bronze_dir / "rejects"
            rej_dir.mkdir(parents=True, exist_ok=True)
            pq.write_table(pa.Table.from_pandas(rejected, preserve_index=False), rej_dir / f"imd_rejects_{year}.parquet")

        registry[reg_key] = file_hash
        save_checksum_registry(registry_path, registry)
        total_accepted += len(accepted)
        total_rejected += len(rejected)
        years_processed.append(year)

    return {
        "years_processed": years_processed,
        "accepted_rows": total_accepted,
        "rejected_rows": total_rejected,
    }


def main() -> None:
    parser = argparse.ArgumentParser(description="IMD 0.25-deg Rainfall Bronze Ingestion")
    parser.add_argument("--start-year", type=int, default=2014)
    parser.add_argument("--end-year", type=int, default=2024)
    parser.add_argument("--raw-dir", type=Path, default=Path("data/raw/imd"))
    parser.add_argument("--bronze-dir", type=Path, default=Path("lakehouse/bronze"))
    parser.add_argument("--all-india", action="store_true", help="Ingest all-India grid instead of Cauvery basin bbox")
    parser.add_argument("--download-only", action="store_true")
    args = parser.parse_args()

    if args.download_only:
        download_imd_years(args.start_year, args.end_year, args.raw_dir)
        print(f"Downloaded IMD rainfall files ({args.start_year}-{args.end_year}) into {args.raw_dir}")
        return

    result = ingest_imd_years(
        args.start_year, args.end_year, args.raw_dir, args.bronze_dir, cauvery_only=not args.all_india
    )
    print(json.dumps(result, indent=2))


if __name__ == "__main__":
    main()
