"""Unit tests for IndiaFloodLake Bronze ingestion, polygon staging, NULL preservation, URL checks, Spark guardrails, and idempotency.

Note: Files under tests/fixtures/ are tiny synthetic unit-test fixtures crafted to exercise
edge cases (-999.0 sentinel, invalid coordinates, duplicates, negative discharge, missing
metadata/datum, polygon containment) — they are NOT real IMD/CWC observations.
"""
import json
from pathlib import Path
import pandas as pd
import pytest

from experiments.bench_formats import ensure_java_installed
from ingestion.boundaries import normalize_basin_code, normalize_basin_geojson
from ingestion.cwc_river import ingest_cwc_directory, validate_cwc_dataframe
from ingestion.events import ingest_flood_events, is_specific_source_url
from ingestion.imd_rainfall import compute_sha256, validate_imd_dataframe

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


def _station_csv(station_id: str, name: str, level: float) -> str:
    header = "station_id,station_name,river_name,basin_name,state,latitude,longitude,timestamp,water_level_m,discharge_cumecs,datum\n"
    rows = "".join(
        f"{station_id},{name},Cauvery,CAUVERY,Tamil Nadu,11.0,78.0,2018-08-{d:02d},{level},,\n" for d in (1, 2)
    )
    return header + rows


def test_cwc_partial_change_keeps_unchanged_stations(tmp_path: Path):
    """Regression: editing ONE station CSV must not drop the other stations from Bronze."""
    raw_dir = tmp_path / "raw_cwc"
    bronze_dir = tmp_path / "bronze"
    raw_dir.mkdir(parents=True)
    (raw_dir / "a.csv").write_text(_station_csv("STN-A", "Alpha", 100.0), encoding="utf-8")
    (raw_dir / "b.csv").write_text(_station_csv("STN-B", "Beta", 200.0), encoding="utf-8")
    ingest_cwc_directory(raw_dir=raw_dir, bronze_dir=bronze_dir)

    (raw_dir / "b.csv").write_text(_station_csv("STN-B", "Beta", 250.0), encoding="utf-8")
    result = ingest_cwc_directory(raw_dir=raw_dir, bronze_dir=bronze_dir)
    assert result["files_processed"] == ["b.csv"]

    bronze = pd.read_parquet(bronze_dir / "cwc_river" / "part.parquet")
    assert sorted(bronze["station_id"].unique()) == ["STN-A", "STN-B"]
    assert len(bronze) == 4
    assert set(bronze.loc[bronze["station_id"] == "STN-B", "water_level_m"]) == {250.0}
    assert set(bronze.loc[bronze["station_id"] == "STN-A", "water_level_m"]) == {100.0}

    # Unchanged inputs afterwards are still a no-op (checksum idempotency preserved).
    assert ingest_cwc_directory(raw_dir=raw_dir, bronze_dir=bronze_dir)["files_processed"] == []

    # Removing a station's CSV removes its rows instead of leaving them orphaned.
    (raw_dir / "a.csv").unlink()
    removed = ingest_cwc_directory(raw_dir=raw_dir, bronze_dir=bronze_dir)
    assert removed["files_removed"] == ["a.csv"]
    bronze = pd.read_parquet(bronze_dir / "cwc_river" / "part.parquet")
    assert list(bronze["station_id"].unique()) == ["STN-B"]


def test_boundary_polygon_normalization_and_spatial_containment(tmp_path: Path):
    assert normalize_basin_code("Cauvery Basin") == "CAUVERY"
    assert normalize_basin_code("Kaveri") == "CAUVERY"

    out_geojson = tmp_path / "staged" / "basins.geojson"
    meta = normalize_basin_geojson(FIXTURES / "basin_boundary_fixture.geojson", out_geojson)
    assert meta["feature_count"] == 1
    assert meta["basin_codes"] == ["CAUVERY"]

    duckdb = pytest.importorskip("duckdb")
    conn = duckdb.connect(":memory:")
    try:
        conn.execute("INSTALL spatial; LOAD spatial;")
    except Exception as exc:
        pytest.skip(
            f"Skipping DuckDB spatial ST_Within test: spatial extension could not be downloaded ({exc})."
        )

    rows = conn.execute(
        f"""
        WITH pts(label, lat, lon) AS (
            VALUES
                ('kodagu_inside', 12.25, 75.75),
                ('mettur_inside', 11.75, 77.75),
                ('kerala_west_outside', 10.50, 76.00),
                ('palar_ne_outside', 12.90, 79.50),
                ('delhi_far_outside', 30.00, 77.00)
        ),
        polys AS (
            SELECT basin_code, geom FROM ST_Read('{out_geojson}')
        )
        SELECT pts.label, polys.basin_code
        FROM pts
        LEFT JOIN polys ON ST_Within(ST_Point(pts.lon, pts.lat), polys.geom)
        ORDER BY pts.label
        """
    ).fetchall()
    result = dict(rows)
    assert result["kodagu_inside"] == "CAUVERY"
    assert result["mettur_inside"] == "CAUVERY"
    assert result["kerala_west_outside"] is None
    assert result["palar_ne_outside"] is None
    assert result["delhi_far_outside"] is None


def test_flood_events_rejects_generic_agency_homepages(tmp_path: Path):
    assert not is_specific_source_url("https://cwc.gov.in/")
    assert not is_specific_source_url("https://ndma.gov.in")
    assert is_specific_source_url("https://pib.gov.in/PressReleasePage.aspx?PRID=12345")

    bad_csv = tmp_path / "bad_events.csv"
    bad_csv.write_text(
        "event_id,event_name,basin_code,start_date,end_date,affected_districts,severity,official_source_url,notes\n"
        "EVT-1,Test Flood,CAUVERY,2018-08-14,2018-08-18,Kodagu,Severe,https://cwc.gov.in/,homepage only\n",
        encoding="utf-8",
    )
    with pytest.raises(ValueError, match="specific report/news article URL"):
        ingest_flood_events(bad_csv, tmp_path / "bronze")


def test_spark_benchmark_fails_cleanly_when_java_missing(monkeypatch):
    monkeypatch.setattr("experiments.bench_formats.shutil.which", lambda _name: None)
    with pytest.raises(RuntimeError, match="Java 17"):
        ensure_java_installed()


def test_sha256_checksum_deterministic():
    path = FIXTURES / "imd_sample_extract.csv"
    assert compute_sha256(path) == compute_sha256(path)
    assert len(compute_sha256(path)) == 64


def test_boundaries_reprojects_declared_projected_crs_to_wgs84(tmp_path: Path):
    """Regression: NWIC basin_cwc.GeoJSON declares EPSG:7755 (metres). Staged polygons must be lon/lat,
    otherwise ST_Within against IMD lon/lat grid cells never matches and basin_code is always NULL."""
    duckdb = pytest.importorskip("duckdb")
    conn = duckdb.connect(":memory:")
    try:
        conn.execute("INSTALL spatial; LOAD spatial;")
    except Exception as exc:
        pytest.skip(f"spatial extension unavailable ({exc})")

    # Square of +/-0.2 deg around Kodumudi (lon 77.89, lat 11.08), converted to EPSG:7755 metres.
    corners = [(77.69, 10.88), (78.09, 10.88), (78.09, 11.28), (77.69, 11.28), (77.69, 10.88)]
    ring = [
        list(conn.execute(
            "SELECT ST_X(g), ST_Y(g) FROM (SELECT ST_Transform(ST_Point(?, ?), 'EPSG:4326', 'EPSG:7755', always_xy := true) g)",
            [lon, lat],
        ).fetchone())
        for lon, lat in corners
    ]
    assert ring[0][0] > 1000  # sanity: really projected metres, not degrees
    src = tmp_path / "projected.geojson"
    src.write_text(json.dumps({
        "type": "FeatureCollection",
        "crs": {"type": "name", "properties": {"name": "urn:ogc:def:crs:EPSG::7755"}},
        "features": [{"type": "Feature", "properties": {"ba_name": "Cauvery"},
                      "geometry": {"type": "Polygon", "coordinates": [ring]}}],
    }), encoding="utf-8")

    out = tmp_path / "basins.geojson"
    normalize_basin_geojson(src, out)
    inside, outside = conn.execute(
        f"""SELECT bool_or(ST_Within(ST_Point(77.89, 11.08), geom)),
                   bool_or(ST_Within(ST_Point(77.0, 28.6), geom))
            FROM ST_Read('{out.as_posix()}')"""
    ).fetchone()
    assert inside is True
    assert outside is False


CI_WAREHOUSE = Path(__file__).resolve().parents[1] / "lakehouse" / "warehouse" / "ci_fixtures.duckdb"


@pytest.mark.skipif(not CI_WAREHOUSE.exists(), reason="run `dbt build --target ci` first")
def test_bench_skip_spark_records_not_measured_without_numbers(tmp_path: Path, monkeypatch):
    import shutil
    from experiments import bench_formats

    def _no_java():
        raise AssertionError("Java must not be required when Spark is skipped")

    monkeypatch.setattr(bench_formats, "ensure_java_installed", _no_java)
    db = tmp_path / "wh.duckdb"
    shutil.copy2(CI_WAREHOUSE, db)
    report = bench_formats.run_benchmark(db_path=db, out_dir=tmp_path / "out", runs=1,
                                         skip_spark=True, skip_spark_reason="test")
    spark = next(e for e in report["engines"] if e["engine"] == "pyspark")
    assert spark["measured"] is False and spark["not_measured_reason"] == "test"
    assert spark["spark_session_init_ms"] is None
    assert all(r["engine"] == "duckdb" for r in report["results_by_engine"])
    assert all("pyspark_partitioned_parquet" not in q for q in report["median_latency_ms"].values())
