"""IndiaFloodLake — Read-Only Python Streamlit Dashboard.

Queries ONLY the dbt-built DuckDB Gold marts (`lakehouse/warehouse/indiafloodlake.duckdb`,
read-only mode) and displays measured outputs from `experiments/results/*.json` once
`make bench` has been executed. Contains zero synthetic or hardcoded data.
"""
from __future__ import annotations

import json
from pathlib import Path
import duckdb
import pandas as pd
import streamlit as st

DB_PATH = Path("lakehouse/warehouse/indiafloodlake.duckdb")
RESULTS_DIR = Path("experiments/results")
SAR_RESULTS_DIR = Path("sar_flood/results")

st.set_page_config(
    page_title="IndiaFloodLake — Gold Warehouse Explorer",
    layout="wide",
)

st.title("IndiaFloodLake — Indian Flood & Rainfall Data Lakehouse")
st.caption("Read-only dashboard over dbt Gold Star Schema marts in DuckDB (zero synthetic data).")


@st.cache_resource
def get_connection(db_path: str) -> duckdb.DuckDBPyConnection:
    return duckdb.connect(db_path, read_only=True)


def query_df(conn: duckdb.DuckDBPyConnection, sql: str, params: list | None = None) -> pd.DataFrame:
    return conn.execute(sql, params or []).df()


if not DB_PATH.exists():
    st.warning(
        f"DuckDB warehouse not found at `{DB_PATH}`.\n\n"
        "Run the Python pipeline on real IMD + India-WRIS data first:\n"
        "1. `make data` (IMD 0.25-deg rainfall via `imdlib`)\n"
        "2. Place official NWIC basin GeoJSON in `data/raw/boundaries/` and CWC CSVs in `data/raw/cwc/`\n"
        "3. `make pipeline` (Bronze -> dbt Silver `ST_Within` -> dbt Gold Star Schema)"
    )
    st.stop()

conn = get_connection(str(DB_PATH))

existing_tables = {
    r[0]
    for r in conn.execute(
        "SELECT table_name FROM information_schema.tables WHERE table_schema = 'main'"
    ).fetchall()
}
required_marts = {
    "dim_date",
    "dim_basin",
    "dim_grid",
    "dim_station",
    "fact_rainfall_daily",
    "fact_river_daily",
    "gold_basin_daily_rainfall",
    "gold_station_warning_days",
    "gold_event_rainfall_lag",
}
missing_marts = sorted(required_marts - existing_tables)
if missing_marts:
    st.error(
        "The DuckDB warehouse does not yet contain all dbt Gold marts.\n\n"
        f"Missing tables: `{', '.join(missing_marts)}`\n\n"
        "Run `make pipeline` to build the dbt staging and mart models."
    )
    st.stop()

# Sidebar filters
basins_df = query_df(conn, "SELECT basin_code FROM dim_basin ORDER BY basin_code")
basin_options = basins_df["basin_code"].tolist()
if not basin_options:
    st.info("No basin polygons matched any rainfall or station records yet. Check `data/raw/boundaries/` and re-run `make pipeline`.")
    st.stop()

selected_basin = st.sidebar.selectbox("River Basin", basin_options, index=0)
date_bounds = conn.execute("SELECT MIN(full_date), MAX(full_date) FROM dim_date").fetchone()
min_date, max_date = date_bounds[0], date_bounds[1]
date_range = st.sidebar.date_input("Date Range", value=(min_date, max_date), min_value=min_date, max_value=max_date)
start_date, end_date = (date_range[0], date_range[1]) if isinstance(date_range, tuple) and len(date_range) == 2 else (min_date, max_date)

tab_overview, tab_rain, tab_rivers, tab_events, tab_sar, tab_bench = st.tabs(
    ["Warehouse Overview", "Basin Rainfall", "River Gauges", "Flood Events & Lag", "SAR Flood Extent",
     "Measured Experiments"]
)

with tab_overview:
    kpi_row = conn.execute(
        """
        SELECT
            (SELECT COUNT(*) FROM fact_rainfall_daily) AS rain_rows,
            (SELECT COUNT(*) FROM dim_grid WHERE basin_code = ?) AS basin_grid_cells,
            (SELECT COUNT(*) FROM dim_station WHERE basin_code = ?) AS basin_stations,
            (SELECT COUNT(*) FROM fact_river_daily) AS river_rows,
            (SELECT COUNT(*) FROM stg_flood_events) AS verified_events
        """,
        [selected_basin, selected_basin],
    ).fetchone()

    c1, c2, c3, c4, c5 = st.columns(5)
    c1.metric("Rainfall Fact Rows", f"{kpi_row[0]:,}")
    c2.metric(f"{selected_basin} Grid Cells (ST_Within)", f"{kpi_row[1]:,}")
    c3.metric(f"{selected_basin} CWC Stations", f"{kpi_row[2]:,}")
    c4.metric("River Gauge Rows", f"{kpi_row[3]:,}")
    c5.metric("Verified Flood Events", f"{kpi_row[4]:,}")

    st.subheader("Star Schema Inventory")
    inv_rows = []
    for tbl in sorted(required_marts):
        cnt = conn.execute(f'SELECT COUNT(*) FROM "{tbl}"').fetchone()[0]
        inv_rows.append({"table_name": tbl, "row_count": int(cnt)})
    st.dataframe(pd.DataFrame(inv_rows), use_container_width=True, hide_index=True)

with tab_rain:
    st.subheader(f"{selected_basin} Daily & Complete-Window Rolling Rainfall")
    st.caption(
        "Rolling 3-day and 7-day sums are computed strictly over calendar RANGE windows and set to NULL whenever "
        "`valid_days_in_3d_window < 3` or `valid_days_in_7d_window < 7`."
    )
    rain_df = query_df(
        conn,
        """
        SELECT full_date, reporting_cells, missing_cells, basin_mean_rain_mm,
               basin_max_rain_mm, rolling_3d_rain_mm, valid_days_in_3d_window,
               rolling_7d_rain_mm, valid_days_in_7d_window
        FROM gold_basin_daily_rainfall
        WHERE basin_code = ?
          AND full_date BETWEEN CAST(? AS DATE) AND CAST(? AS DATE)
        ORDER BY full_date
        """,
        [selected_basin, str(start_date), str(end_date)],
    )
    if rain_df.empty:
        st.info("No rainfall records for the selected basin and date range.")
    else:
        chart_df = rain_df.set_index("full_date")[["basin_mean_rain_mm", "rolling_3d_rain_mm", "rolling_7d_rain_mm"]]
        st.line_chart(chart_df)
        st.dataframe(rain_df.tail(200), use_container_width=True, hide_index=True)

with tab_rivers:
    st.subheader(f"{selected_basin} CWC / India-WRIS River Gauges")
    stations_df = query_df(
        conn,
        """
        SELECT station_id, station_name, river_name, state_name,
               warning_level_m, danger_level_m, reference_datum, datum_missing_flag
        FROM dim_station
        WHERE basin_code = ?
        ORDER BY station_id
        """,
        [selected_basin],
    )
    if stations_df.empty:
        st.info(f"No CWC stations found for basin `{selected_basin}`.")
    else:
        st.dataframe(stations_df, use_container_width=True, hide_index=True)
        chosen_station = st.selectbox("Select Station", stations_df["station_id"].tolist())
        river_ts = query_df(
            conn,
            """
            SELECT d.full_date, f.water_level, f.discharge, f.datum_missing_flag
            FROM fact_river_daily f
            INNER JOIN dim_station s ON f.station_key = s.station_key
            INNER JOIN dim_date d ON f.date_key = d.date_key
            WHERE s.station_id = ?
              AND d.full_date BETWEEN CAST(? AS DATE) AND CAST(? AS DATE)
            ORDER BY d.full_date
            """,
            [chosen_station, str(start_date), str(end_date)],
        )
        if not river_ts.empty:
            st.line_chart(river_ts.set_index("full_date")[["water_level"]])
            if river_ts["discharge"].notna().any():
                st.line_chart(river_ts.set_index("full_date")[["discharge"]])

        st.subheader("Annual Warning & Danger Level Exceedances")
        warn_df = query_df(
            conn,
            """
            SELECT year, station_id, station_name, valid_obs_days, missing_obs_days,
                   max_water_level_m, days_above_warning, days_above_danger
            FROM gold_station_warning_days
            WHERE basin_code = ?
            ORDER BY year DESC, station_id
            """,
            [selected_basin],
        )
        st.dataframe(warn_df, use_container_width=True, hide_index=True)

with tab_events:
    st.subheader("Verified Flood Events — Complete 3-Day Rainfall to Peak Stage Lag")
    events_df = query_df(
        conn,
        """
        SELECT event_id, event_name, basin_code, start_date, end_date,
               station_id, station_name, peak_3d_rain_date, peak_stage_date,
               rainfall_to_peak_lag_days, max_3d_rain_mm, max_7d_rain_mm,
               peak_water_level_m, peak_discharge_cumecs
        FROM gold_event_rainfall_lag
        WHERE basin_code = ?
        ORDER BY start_date DESC, station_id
        """,
        [selected_basin],
    )
    if events_df.empty:
        st.info(
            "No matched flood-event lag rows yet. Add verified primary-source rows to "
            "`ingestion/data/historical_flood_events.csv` and re-run `make pipeline`."
        )
    else:
        st.dataframe(events_df, use_container_width=True, hide_index=True)

with tab_sar:
    st.subheader("Sentinel-1 Flood Extent per Event (`gold_event_flood_extent`)")
    if "gold_event_flood_extent" not in existing_tables:
        st.info("Run `python -m sar_flood.area` and then `dbt build` to create `gold_event_flood_extent`.")
    else:
        sar_df = query_df(conn, "SELECT * FROM gold_event_flood_extent ORDER BY start_date")
        st.dataframe(sar_df, use_container_width=True, hide_index=True)
        st.caption(
            "Classical SAR method (Lee + tile Otsu + change detection, minus JRC permanent water and "
            "steep slopes). Post images are often after the flood peak "
            "(`sar_post_within_event_dates`); CAU-2024-07 covers ~46% of the river AOI. "
            "Model scores: `sar_flood/results/metrics.json`."
        )
        events_with_sar = sar_df.loc[sar_df["flooded_area_km2"].notna(), "event_id"].tolist()
        if events_with_sar:
            import pydeck as pdk

            ev = st.selectbox("Event", events_with_sar, index=len(events_with_sar) - 1)
            poly_path = SAR_RESULTS_DIR / "flood_polygons" / f"{ev}.geojson"
            aoi_path = SAR_RESULTS_DIR / "aoi_cauvery_river.geojson"
            layers = []
            if aoi_path.exists():
                layers.append(pdk.Layer("GeoJsonLayer", json.loads(aoi_path.read_text(encoding="utf-8")),
                                        stroked=True, filled=False, get_line_color=[90, 90, 90],
                                        line_width_min_pixels=1))
            if poly_path.exists():
                layers.append(pdk.Layer("GeoJsonLayer", json.loads(poly_path.read_text(encoding="utf-8")),
                                        stroked=False, filled=True, get_fill_color=[31, 95, 191, 200]))
            else:
                st.info(f"Polygons not found (`{poly_path}`); run `python -m sar_flood.area`.")
            st.pydeck_chart(pdk.Deck(layers=layers, map_style=None,
                                     initial_view_state=pdk.ViewState(latitude=11.3, longitude=78.8, zoom=8)))
            st.caption("Blue: mapped flood water (specks < 4 pixels removed for display). Grey line: river AOI.")

with tab_bench:
    st.subheader("Measured Experiment Outputs (`experiments/results/*.json`)")
    expected = [
        ("Experiment 1 — Storage & Query Scaling", RESULTS_DIR / "experiment1_bench_formats.json"),
        ("Experiment 2 — Data Quality & Rejects", RESULTS_DIR / "experiment2_quality_report.json"),
        ("Experiment 3 — Rainfall-to-Peak Lag", RESULTS_DIR / "experiment3_event_analysis.json"),
    ]
    for title, path in expected:
        st.markdown(f"#### {title}")
        if path.exists():
            st.json(json.loads(path.read_text(encoding="utf-8")))
        else:
            st.info(f"Not yet generated (`{path}`). Run `make bench` on real ingested data.")
