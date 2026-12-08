"""HEC-RAS Boundary Condition Exporter (dbt Gold Marts -> DSS CSV / Unsteady Flow .u01.txt).

Queries the dbt Star Schema (`fact_river_daily`, `dim_station`, `dim_date`,
`gold_basin_daily_rainfall`). Strictly distinguishes stage water levels (m) from
measured discharge (m3/s), reads the station's verified vertical datum from `dim_station`
(refusing to invent a datum when missing unless explicitly passed via `--datum`), and
labels rainfall hyetographs strictly for HEC-RAS 2D Rain-on-Grid or HEC-HMS routing.
"""
from __future__ import annotations

import argparse
from datetime import datetime, timezone
from pathlib import Path
import duckdb


U01_VALUES_PER_LINE = 10
U01_FIELD_WIDTH = 8


def format_u01_values(values: list[float | None]) -> list[str]:
    """Lay out hydrograph values the way HEC-RAS unsteady flow files (.u##) store them:
    fixed-width 8-character fields, 10 values per line. Missing values stay visibly `NULL`
    (never 0), so HEC-RAS will refuse them rather than silently use a fake value."""
    fields = [
        f"{v:{U01_FIELD_WIDTH}.2f}" if v is not None else "NULL".rjust(U01_FIELD_WIDTH)
        for v in values
    ]
    return [
        "".join(fields[i : i + U01_VALUES_PER_LINE])
        for i in range(0, len(fields), U01_VALUES_PER_LINE)
    ]


def export_hecras_series(
    db_path: Path,
    basin: str,
    station_id: str,
    start_date: str,
    end_date: str,
    out_dir: Path,
    fmt: str = "csv",
    datum_override: str | None = None,
) -> Path:
    if not db_path.exists():
        raise FileNotFoundError(f"DuckDB warehouse not found at {db_path}. Run `make pipeline` first.")

    out_dir.mkdir(parents=True, exist_ok=True)
    with duckdb.connect(str(db_path), read_only=True) as conn:
        rows = conn.execute(
            """
            SELECT
                CAST(d.full_date AS VARCHAR) AS full_date,
                f.water_level,
                f.discharge,
                r.basin_mean_rain_mm,
                s.station_name,
                s.river_name,
                s.reference_datum
            FROM fact_river_daily f
            INNER JOIN dim_station s ON f.station_key = s.station_key
            INNER JOIN dim_date d ON f.date_key = d.date_key
            LEFT JOIN gold_basin_daily_rainfall r
                ON d.full_date = r.full_date AND s.basin_code = r.basin_code
            WHERE UPPER(COALESCE(s.basin_code, '')) = ?
              AND s.station_id = ?
              AND d.full_date BETWEEN CAST(? AS DATE) AND CAST(? AS DATE)
            ORDER BY d.full_date ASC
            """,
            [basin.upper(), station_id, start_date, end_date],
        ).fetchall()

    if not rows:
        raise ValueError(
            f"No dbt Gold observations found for basin={basin.upper()}, station={station_id} in {start_date}..{end_date}"
        )

    station_name = rows[0][4] or station_id
    river_name = rows[0][5] or "UNKNOWN_RIVER"
    verified_datum = datum_override or rows[0][6]
    if not verified_datum:
        raise ValueError(
            f"Station '{station_id}' ({station_name}) has NULL reference_datum in dim_station. "
            "Refusing to guess a vertical datum for HEC-RAS export. Verify the station's official "
            "CWC datum and pass `--datum <verified_datum>` explicitly."
        )

    ts = datetime.now(timezone.utc).strftime("%Y%m%d_%H%M%S")
    ext = "u01.txt" if fmt == "u01" else "csv"
    out_path = out_dir / f"HECRAS_{basin.upper()}_{station_id}_{ts}.{ext}"

    if fmt == "u01":
        lines = [
            f"Flow Title=IndiaFloodLake_{basin.upper()}_{station_id}",
            "Program Version=6.41",
            f"Boundary Location={river_name},{station_name},RS_01",
            "Interval=1DAY",
            f"Vertical Datum={verified_datum}",
            f"Stage Hydrograph= {len(rows)}",
            *format_u01_values([r[1] for r in rows]),
            f"Flow Hydrograph= {len(rows)}",
            *format_u01_values([r[2] for r in rows]),
        ]
        out_path.write_text("\n".join(lines) + "\n", encoding="utf-8")
    else:
        lines = [
            f"# IndiaFloodLake HEC-RAS DSS-Compatible Export ({station_name}, {river_name})",
            f"# Reference Datum: {verified_datum} | Units: SI (m, m3/s, mm/day) | Interval: 1DAY",
            "# WARNING: Stage (m) is distinct from Discharge (m3/s). Rainfall is for 2D Rain-on-Grid / HEC-HMS only.",
            "Date_ISO,Stage_WaterLevel_m,Flow_Discharge_m3s,BasinMean_Precipitation_mm_day,Vertical_Datum",
        ]
        for d, lvl, q, rain, _, _, _ in rows:
            lines.append(
                f"{d},{'' if lvl is None else lvl},{'' if q is None else q},{'' if rain is None else rain},\"{verified_datum}\""
            )
        out_path.write_text("\n".join(lines) + "\n", encoding="utf-8")

    return out_path


def main() -> None:
    parser = argparse.ArgumentParser(description="Export dbt Gold warehouse time series for HEC-RAS")
    parser.add_argument("--db", type=Path, default=Path("lakehouse/warehouse/indiafloodlake.duckdb"))
    parser.add_argument("--basin", required=True)
    parser.add_argument("--station", required=True)
    parser.add_argument("--start-date", required=True)
    parser.add_argument("--end-date", required=True)
    parser.add_argument("--format", choices=["csv", "u01"], default="csv")
    parser.add_argument(
        "--datum",
        default=None,
        help="Optional explicit vertical datum override if dim_station.reference_datum is NULL",
    )
    parser.add_argument("--out-dir", type=Path, default=Path("exports"))
    args = parser.parse_args()

    out_path = export_hecras_series(
        args.db, args.basin, args.station, args.start_date, args.end_date, args.out_dir, args.format, args.datum
    )
    print(f"HEC-RAS export written to: {out_path}")


if __name__ == "__main__":
    main()
