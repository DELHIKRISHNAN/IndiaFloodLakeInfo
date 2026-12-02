"""Unit tests for IndiaFloodLake Bronze ingestion, validation, NULL preservation, and idempotency.

Note: Files under tests/fixtures/ are tiny synthetic unit-test fixtures crafted to exercise
edge cases (-999.0 sentinel, invalid coordinates, duplicates, negative discharge, missing
metadata/datum) — they are NOT real IMD/CWC observations.
"""
from pathlib import Path
import pandas as pd
import pytest

from ingestion.imd_rainfall import compute_sha256, validate_imd_dataframe
from ingestion.cwc_river import ingest_cwc_directory, validate_cwc_dataframe

FIXTURES = Path(__file__).parent / "fixtures"


def test_imd_sentinel_minus_999_becomes_null_never_zero():
    df = pd.read_csv(FIXTURES / "imd_sample_extract.csv")
    accepted, _ = validate_imd_dataframe(df, "imd_sample_extract.csv", "TEST-01", cauvery_only=False)
    trichy = accepted[(accepted["latitude"] == 11.00) & (accepted["longitude"] == 78.75)]
    assert len(trichy) == 1
    assert pd.isna(trichy.iloc[0]["rainfall_mm"]), "-999.0 sentinel must be SQL NULL (NaN), never 0.0"


def test_imd_rejects_negative_rainfall_out_of_bounds_bad_date_and_duplicates():
    df = pd.read_csv(FIXTURES / "imd_sample_extract.csv")
    accepted, rejected = validate_imd_dataframe(df, "imd_sample_extract.csv", "TEST-02", cauvery_only=False)

    assert len(accepted) == 2
    reasons = set(rejected["reject_reason"].tolist())
    assert "DUPLICATE_KEY" in reasons
    assert "RAINFALL_OUT_OF_RANGE" in reasons
    assert "OUT_OF_INDIA_BOUNDS" in reasons
    assert "INVALID_DATE" in reasons


def test_imd_cauvery_scope_excludes_outside_cells_like_delhi():
    df = pd.DataFrame(
        [
            {"date": "2018-08-14", "latitude": 30.0, "longitude": 77.0, "rainfall_mm": 25.0},
            {"date": "2018-08-14", "latitude": 12.25, "longitude": 75.75, "rainfall_mm": 120.0},
        ]
    )
    accepted, _ = validate_imd_dataframe(df, "delhi_check.csv", "TEST-DELHI", cauvery_only=True)
    assert len(accepted) == 1
    assert accepted.iloc[0]["latitude"] == pytest.approx(12.25)


def test_imd_audit_columns_present():
    df = pd.read_csv(FIXTURES / "imd_sample_extract.csv")
    accepted, _ = validate_imd_dataframe(df, "imd_sample_extract.csv", "TEST-03", cauvery_only=True)
    for col in ("ingestion_id", "source_file", "ingested_at", "source_url"):
        assert col in accepted.columns
    assert (accepted["ingestion_id"] == "TEST-03").all()


def test_cwc_preserves_missing_discharge_as_null():
    df = pd.read_csv(FIXTURES / "cwc_sample_extract.csv")
    accepted, _ = validate_cwc_dataframe(df, "cwc_sample_extract.csv", "TEST-CWC-01")
    musiri = accepted[accepted["station_id"] == "CWC-TN-CAU-04"]
    assert len(musiri) == 1
    assert musiri.iloc[0]["water_level_m"] == pytest.approx(85.20)
    assert pd.isna(musiri.iloc[0]["discharge_cumecs"]), "Missing discharge must stay NULL, never 0 or water_level"


def test_cwc_does_not_invent_missing_basin_state_or_datum():
    df = pd.DataFrame(
        [
            {
                "station_id": "STN-NODATUM",
                "station_name": "Test Gauge",
                "river_name": "Cauvery",
                "latitude": 11.5,
                "longitude": 77.8,
                "timestamp": "2018-08-15 08:00:00",
                "water_level_m": 100.5,
            }
        ]
    )
    accepted, rejected = validate_cwc_dataframe(df, "no_datum.csv", "TEST-CWC-NULLS")
    assert len(rejected) == 0
    assert len(accepted) == 1
    assert pd.isna(accepted.iloc[0]["basin_name"])
    assert pd.isna(accepted.iloc[0]["state"])
    assert pd.isna(accepted.iloc[0]["datum"])


def test_cwc_rejects_duplicates_negative_discharge_and_missing_station_id():
    df = pd.read_csv(FIXTURES / "cwc_sample_extract.csv")
    accepted, rejected = validate_cwc_dataframe(df, "cwc_sample_extract.csv", "TEST-CWC-02")
    assert len(accepted) == 2
    reasons = set(rejected["reject_reason"].tolist())
    assert "DUPLICATE_STATION_DATE" in reasons
    assert "NEGATIVE_DISCHARGE" in reasons
    assert "MISSING_STATION_METADATA" in reasons


def test_cwc_ingestion_is_idempotent_by_checksum(tmp_path: Path):
    raw_dir = tmp_path / "raw_cwc"
    bronze_dir = tmp_path / "bronze"
    raw_dir.mkdir(parents=True)
    csv_dest = raw_dir / "cwc_sample_extract.csv"
    csv_dest.write_bytes((FIXTURES / "cwc_sample_extract.csv").read_bytes())

    first = ingest_cwc_directory(raw_dir=raw_dir, bronze_dir=bronze_dir)
    assert first["accepted_rows"] == 2
    assert first["rejected_rows"] == 3
    assert (bronze_dir / "cwc_river" / "part.parquet").exists()
    assert (bronze_dir / "rejects" / "cwc_rejects.parquet").exists()

    second = ingest_cwc_directory(raw_dir=raw_dir, bronze_dir=bronze_dir)
    assert second["files_processed"] == []
    assert second["accepted_rows"] == 0


def test_sha256_checksum_deterministic():
    path = FIXTURES / "imd_sample_extract.csv"
    assert compute_sha256(path) == compute_sha256(path)
    assert len(compute_sha256(path)) == 64
