"""Convert India-WRIS / NWIC Excel downloads into the CSV layout `ingestion/cwc_river.py` reads.

India-WRIS exports one .xlsx per station and parameter, with two sheets:
  * "Metadata - ..."  : station code, name, river, basin, state, latitude, longitude, ...
  * "River Water Level - ..." or "River Discharge - ..." : hourly
    Data Type Code | Data Type Description | Data Time | Data Value | Unit

The pipeline stores one value per station per day, so hourly readings are reduced to a
daily value (default: daily mean; `--daily max` or `--daily 0800` are alternatives).
Water level and discharge files for the same station are merged on date.
India-WRIS sheets can mix several series (HHS = staff gauge m above MSL, HZS = gauge-zero m,
HZF = gauge-zero feet, HHT = telemetry); only one Data Type Code is kept (default HHS).

Nothing is invented: a datum is written only when the source description states it
(e.g. "MANUAL-WL by Staff Gauge (MSL)"), and missing discharge stays empty (NULL).

Usage (from the project folder):
    python scripts/convert_nwic_xlsx.py                       # data/raw/nwic_xlsx -> data/raw/cwc
    python scripts/convert_nwic_xlsx.py --daily max
"""
from __future__ import annotations

import argparse
import re
from pathlib import Path

import pandas as pd

META_KEYS = {
    "station code": "station_id",
    "station name": "station_name",
    "river": "river_name",
    "basin": "basin_name",
    "state": "state",
    "latitude": "latitude",
    "longitude": "longitude",
}


def _clean(value) -> str | None:
    if value is None or (isinstance(value, float) and pd.isna(value)):
        return None
    text = str(value).strip()
    return None if text in {"", "-"} else text


def read_metadata(sheet: pd.DataFrame) -> dict:
    """Read key/value rows below the 'Station Data' header."""
    meta: dict = {}
    for _, row in sheet.iterrows():
        cells = [c for c in row.tolist() if _clean(c) is not None]
        if len(cells) < 2:
            continue
        key = str(cells[0]).strip().lower()
        key = re.sub(r"\s+", " ", key)
        if key in META_KEYS:
            meta[META_KEYS[key]] = _clean(cells[1])
    if meta.get("station_id"):
        # "009     -srdcbe" -> "009-srdcbe"
        meta["station_id"] = re.sub(r"\s+", "", meta["station_id"])
    if meta.get("basin_name"):
        meta["basin_name"] = meta["basin_name"].upper()
    return meta


DEFAULT_DATA_TYPE_CODE = "HHS"  # India-WRIS: "MANUAL-WL by Staff Gauge (MSL)", metres above MSL


def read_series(sheet: pd.DataFrame, data_type_code: str = DEFAULT_DATA_TYPE_CODE) -> tuple[pd.DataFrame, str, str | None]:
    """Return (rows with timestamp/value, 'water_level_m'|'discharge_cumecs', datum).

    India-WRIS sheets can mix several series in one table, e.g. HHS (staff gauge, m above MSL),
    HZS (staff gauge relative to gauge zero, m), HZF (same, in feet) and HHT (telemetry).
    Averaging them together produces meaningless values, so exactly one Data Type Code is kept:
    the only code present, or `data_type_code` when several are present.
    """
    header_idx = None
    for i, row in sheet.iterrows():
        labels = [str(c).strip().lower() for c in row.tolist()]
        if "data time" in labels and "data value" in labels:
            header_idx = i
            break
    if header_idx is None:
        raise ValueError("could not find the 'Data Time' / 'Data Value' header row")

    table = sheet.iloc[header_idx + 1 :].copy()
    table.columns = [str(c).strip().lower() for c in sheet.iloc[header_idx].tolist()]
    table = table[table["data time"].notna()]

    if "data type code" in table.columns:
        codes = sorted(table["data type code"].dropna().astype(str).str.strip().unique())
        if len(codes) > 1:
            if data_type_code not in codes:
                raise ValueError(f"sheet mixes data type codes {codes}; choose one with --data-type-code")
            table = table[table["data type code"].astype(str).str.strip() == data_type_code]

    desc = " ".join(table.get("data type description", pd.Series(dtype=str)).dropna().astype(str).unique()[:3])
    unit = " ".join(table.get("unit", pd.Series(dtype=str)).dropna().astype(str).unique()[:3]).lower()
    if "cumec" in unit or "m3" in unit or "discharge" in desc.lower():
        param = "discharge_cumecs"
    else:
        param = "water_level_m"

    datum = None
    if param == "water_level_m":
        match = re.search(r"\((MSL|[A-Z]{2,})\)", desc)
        if match:
            datum = f"{match.group(1)} (m)"

    out = pd.DataFrame(
        {
            "timestamp": pd.to_datetime(table["data time"].astype(str).str.strip(), errors="coerce"),
            "value": pd.to_numeric(table["data value"], errors="coerce"),
        }
    )
    out.loc[out["value"].isin([-999.0, -9999.0]), "value"] = pd.NA
    return out.dropna(subset=["timestamp"]), param, datum


def to_daily(series: pd.DataFrame, method: str) -> pd.Series:
    s = series.set_index("timestamp")["value"].astype("float64")
    if method == "0800":
        s = s[s.index.hour == 8]
        return s.groupby(s.index.normalize()).first()
    grouped = s.groupby(s.index.normalize())
    return grouped.max() if method == "max" else grouped.mean()


def convert_file(
    path: Path, method: str, data_type_code: str = DEFAULT_DATA_TYPE_CODE
) -> tuple[dict, str, str | None, pd.Series]:
    sheets = pd.read_excel(path, sheet_name=None, header=None)
    meta_sheet = next((df for name, df in sheets.items() if name.lower().startswith("metadata")), None)
    data_sheet = next((df for name, df in sheets.items() if not name.lower().startswith("metadata")), None)
    if meta_sheet is None or data_sheet is None:
        raise ValueError(f"expected a 'Metadata' sheet and a data sheet, found {list(sheets)}")
    meta = read_metadata(meta_sheet)
    series, param, datum = read_series(data_sheet, data_type_code)
    return meta, param, datum, to_daily(series, method)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--in-dir", type=Path, default=Path("data/raw/nwic_xlsx"))
    parser.add_argument("--out-dir", type=Path, default=Path("data/raw/cwc"))
    parser.add_argument("--daily", choices=["mean", "max", "0800"], default="mean")
    parser.add_argument("--data-type-code", default=DEFAULT_DATA_TYPE_CODE,
                        help="India-WRIS series to keep when a sheet mixes several (default HHS = staff gauge, m above MSL)")
    args = parser.parse_args()

    files = sorted(p for p in args.in_dir.glob("*.xls*") if not p.name.startswith("~$"))
    if not files:
        raise SystemExit(f"No .xlsx files found in {args.in_dir}")

    stations: dict[str, dict] = {}
    for path in files:
        meta, param, datum, daily = convert_file(path, args.daily, args.data_type_code)
        sid = meta.get("station_id")
        if not sid:
            raise SystemExit(f"{path.name}: no Station Code in the Metadata sheet")
        entry = stations.setdefault(sid, {"meta": meta, "datum": None, "series": {}})
        entry["series"][param] = daily
        entry["datum"] = entry["datum"] or datum
        print(f"  {path.name}: {meta.get('station_name')} [{sid}] {param}, {len(daily)} days "
              f"({daily.index.min():%Y-%m-%d} to {daily.index.max():%Y-%m-%d})")

    args.out_dir.mkdir(parents=True, exist_ok=True)
    for sid, entry in stations.items():
        frame = pd.DataFrame(entry["series"])
        frame.index.name = "timestamp"
        frame = frame.reset_index()
        for col in ("water_level_m", "discharge_cumecs"):
            if col not in frame.columns:
                frame[col] = pd.NA
        meta = entry["meta"]
        for col in ("station_id", "station_name", "river_name", "basin_name", "state", "latitude", "longitude"):
            frame[col] = meta.get(col)
        frame["datum"] = entry["datum"]
        frame["timestamp"] = frame["timestamp"].dt.strftime("%Y-%m-%d")
        frame = frame[
            ["station_id", "station_name", "river_name", "basin_name", "state", "latitude", "longitude",
             "timestamp", "water_level_m", "discharge_cumecs", "datum"]
        ].sort_values("timestamp")
        safe_name = re.sub(r"[^A-Za-z0-9]+", "_", meta.get("station_name") or sid).strip("_").lower()
        out_path = args.out_dir / f"cwc_{safe_name}.csv"
        frame.to_csv(out_path, index=False)
        print(f"Wrote {out_path} ({len(frame)} daily rows, daily={args.daily})")


if __name__ == "__main__":
    main()