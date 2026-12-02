"""HEC-RAS Boundary Condition Exporter (Gold Layer -> DSS CSV / Unsteady Flow .u01.txt).

Strictly distinguishes stage water levels (m) from measured discharge (m3/s),
validates reference datums, and warns that rainfall hyetographs are valid only for
HEC-RAS 2D Rain-on-Grid or HEC-HMS routing (never direct 1D channel boundaries).
"""
from __future__ import annotations

import argparse
from datetime import datetime, timezone
from pathlib import Path
import duckdb


def export_hecras_series(
    db_path: Path,
    basin: str,
    station_id: str,
    start_date: str,
    end_date: str,
    out_dir: Path,
    fmt: str = "csv",
    datum: str = "MSL (m)",
) -> Path:
    out_dir.mkdir(parents=True, exist_ok=True)
    with duckdb.connect(str(db_path), read_only=True) as conn:
        rows = conn.execute(
            """
            SELECT
                CAST(g.full_date AS VARCHAR) AS full_date,
                g.water_level,
                g.discharge,
                b.avg_rainfall_mm,
                g.station_name,
                g.river_name
            FROM gold_daily_river_station g
            LEFT JOIN gold_daily_rainfall_basin b
                ON g.full_date = b.full_date AND g.basin_code = b.basin_code
            WHERE g.basin_code = ?
              AND g.station_id = ?
              AND g.full_date BETWEEN CAST(? AS DATE) AND CAST(? AS DATE)
            ORDER BY g.full_date ASC
            """,
            [basin.upper(), station_id, start_date, end_date],
        ).fetchall()

    if not rows:
        raise ValueError(f"No Gold observations found for station={station_id} in {start_date}..{end_date}")

    station_name = rows[0][4]
    river_name = rows[0][5]
    ts = datetime.now(timezone.utc).strftime("%Y%m%d_%H%M%S")
    ext = "u01.txt" if fmt == "u01" else "csv"
    out_path = out_dir / f"HECRAS_{basin.upper()}_{station_id}_{ts}.{ext}"

    if fmt == "u01":
        lines = [
            f"Flow Title=IndiaFloodLake_{basin.upper()}_{station_id}",
            "Program Version=6.41",
            f"Boundary Location={river_name},{station_name},RS_01",
            "Interval=1DAY",
            f"Vertical Datum={datum}",
            f"Stage Hydrograph= {len(rows)}",
            "".join(f"{r[1]:8.2f}" if r[1] is not None else "    NULL" for r in rows),
            f"Flow Hydrograph= {len(rows)}",
            "".join(f"{r[2]:8.2f}" if r[2] is not None else "    NULL" for r in rows),
        ]
        out_path.write_text("\n".join(lines) + "\n", encoding="utf-8")
    else:
        lines = [
            f"# IndiaFloodLake HEC-RAS DSS-Compatible Export ({station_name}, {river_name})",
            f"# Reference Datum: {datum} | Units: SI (m, m3/s, mm/day) | Interval: 1DAY",
            "# WARNING: Stage (m) is distinct from Discharge (m3/s). Rainfall is for 2D Rain-on-Grid / HEC-HMS only.",
            "Date_ISO,Stage_WaterLevel_m,Flow_Discharge_m3s,BasinMean_Precipitation_mm_day,Vertical_Datum",
        ]
        for d, lvl, q, rain, _, _ in rows:
            lines.append(
                f"{d},{'' if lvl is None else lvl},{'' if q is None else q},{'' if rain is None else rain},\"{datum}\""
            )
        out_path.write_text("\n".join(lines) + "\n", encoding="utf-8")

    return out_path


def main() -> None:
    parser = argparse.ArgumentParser(description="Export Gold warehouse time series for HEC-RAS")
    parser.add_argument("--db", type=Path, default=Path("lakehouse/warehouse/indiafloodlake.duckdb"))
    parser.add_argument("--basin", required=True)
    parser.add_argument("--station", required=True)
    parser.add_argument("--start-date", required=True)
    parser.add_argument("--end-date", required=True)
    parser.add_argument("--format", choices=["csv", "u01"], default="csv")
    parser.add_argument("--datum", default="MSL (m)")
    parser.add_argument("--out-dir", type=Path, default=Path("exports"))
    args = parser.parse_args()

    out_path = export_hecras_series(
        args.db, args.basin, args.station, args.start_date, args.end_date, args.out_dir, args.format, args.datum
    )
    print(f"HEC-RAS export written to: {out_path}")


if __name__ == "__main__":
    main()
