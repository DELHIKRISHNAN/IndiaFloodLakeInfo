"""Tests for scripts/convert_nwic_xlsx.py using a mock India-WRIS style workbook."""
from __future__ import annotations

import importlib.util
from pathlib import Path

import pandas as pd
import pytest

SCRIPT = Path(__file__).resolve().parents[1] / "scripts" / "convert_nwic_xlsx.py"
_spec = importlib.util.spec_from_file_location("convert_nwic_xlsx", SCRIPT)
conv = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(conv)


def _write_mock_xlsx(path: Path) -> None:
    """Two sheets like the India-WRIS export: key/value metadata + hourly data table."""
    metadata = pd.DataFrame(
        [
            ["Station Data", None],
            ["Station Code", "999     -testcbe"],
            ["Station Name", "Mockpur"],
            ["River", "Cauvery"],
            ["Basin", "Cauvery"],
            ["State", "Tamil nadu"],
            ["Latitude", 11.0],
            ["Longitude", 78.0],
        ]
    )
    header = ["Data Type Code", "Data Type Description", "Data Time", "Data Value", "Unit"]
    desc = "MANUAL-WL by Staff Gauge (MSL)"
    rows = [
        ["WL", desc, "2018-08-01 00:00:00", 10.0, "m"],
        ["WL", desc, "2018-08-01 08:00:00", 12.0, "m"],
        ["WL", desc, "2018-08-01 16:00:00", 14.0, "m"],
        ["WL", desc, "2018-08-02 08:00:00", 20.0, "m"],
        ["WL", desc, "2018-08-02 12:00:00", -999.0, "m"],  # sentinel -> NULL, excluded from mean
    ]
    data = pd.DataFrame([["River Water Level export", None, None, None, None], header] + rows)
    with pd.ExcelWriter(path, engine="openpyxl") as xw:
        metadata.to_excel(xw, sheet_name="Metadata - Mockpur", header=False, index=False)
        data.to_excel(xw, sheet_name="River Water Level - Mockpur", header=False, index=False)


@pytest.fixture
def mock_xlsx(tmp_path: Path) -> Path:
    path = tmp_path / "River Water Level_Mockpur.xlsx"
    _write_mock_xlsx(path)
    return path


def test_convert_file_reads_metadata_and_daily_mean(mock_xlsx: Path):
    meta, param, datum, daily = conv.convert_file(mock_xlsx, "mean")
    assert meta["station_id"] == "999-testcbe"  # internal whitespace removed
    assert meta["station_name"] == "Mockpur"
    assert meta["basin_name"] == "CAUVERY"
    assert param == "water_level_m"
    assert datum == "MSL (m)"  # only because the description states (MSL)
    assert daily[pd.Timestamp("2018-08-01")] == pytest.approx(12.0)
    assert daily[pd.Timestamp("2018-08-02")] == pytest.approx(20.0)  # -999 ignored, not averaged in


def test_convert_file_max_and_0800(mock_xlsx: Path):
    assert conv.convert_file(mock_xlsx, "max")[3][pd.Timestamp("2018-08-01")] == 14.0
    assert conv.convert_file(mock_xlsx, "0800")[3][pd.Timestamp("2018-08-01")] == 12.0


def test_main_writes_csv_readable_by_cwc_ingestion(mock_xlsx: Path, tmp_path: Path, monkeypatch):
    from ingestion.cwc_river import validate_cwc_dataframe

    out_dir = tmp_path / "cwc"
    monkeypatch.setattr("sys.argv", ["convert", "--in-dir", str(mock_xlsx.parent), "--out-dir", str(out_dir)])
    conv.main()
    csv = pd.read_csv(out_dir / "cwc_mockpur.csv")
    assert len(csv) == 2
    assert csv["discharge_cumecs"].isna().all()  # no discharge file -> NULL, never 0
    accepted, rejected = validate_cwc_dataframe(csv, "cwc_mockpur.csv", "TEST-XLSX")
    assert len(accepted) == 2 and len(rejected) == 0


def test_mixed_data_type_codes_keep_only_msl_series(tmp_path: Path):
    """Regression: real India-WRIS sheets mix HHS (m above MSL) with HZS (m above gauge zero).
    Averaging both gave ~62 m at Kodumudi where the MSL level is ~123 m."""
    header = ["Data Type Code", "Data Type Description", "Data Time", "Data Value", "Unit"]
    rows = [
        ["HHS", "MANUAL-WL by Staff Gauge (MSL)", "2018-08-01 08:00:00", 123.0, "m"],
        ["HZS", "MANUAL-Water Level by Staff Gauge (0)", "2018-08-01 08:00:00", 1.5, "m"],
        ["HHS", "MANUAL-WL by Staff Gauge (MSL)", "2018-08-01 17:00:00", 125.0, "m"],
        ["HZS", "MANUAL-Water Level by Staff Gauge (0)", "2018-08-01 17:00:00", 3.5, "m"],
        ["Disclaimer:", None, None, None, None],  # footer text rows like the real export
    ]
    sheet = pd.DataFrame([header] + rows)
    series, param, datum = conv.read_series(sheet)
    assert param == "water_level_m"
    assert datum == "MSL (m)"
    assert conv.to_daily(series, "mean")[pd.Timestamp("2018-08-01")] == pytest.approx(124.0)

    zero_series, _, zero_datum = conv.read_series(sheet, "HZS")
    assert conv.to_daily(zero_series, "mean")[pd.Timestamp("2018-08-01")] == pytest.approx(2.5)
    assert zero_datum is None  # "(0)" is gauge zero, not a named datum: never invent one

    with pytest.raises(ValueError, match="mixes data type codes"):
        conv.read_series(sheet, "HHT")
