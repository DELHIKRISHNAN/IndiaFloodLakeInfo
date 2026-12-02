"""IndiaFloodLake FastAPI Backend — Analytical Lakehouse API (Python / DuckDB / PyArrow)."""
import os
from pathlib import Path
from typing import Optional
import duckdb
from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware

from ingestion.imd_connector import ingest_imd_file
from ingestion.cwc_connector import ingest_cwc_file

LAKEHOUSE_DIR = Path(os.getenv("LAKEHOUSE_DIR", "./lakehouse")).resolve()
WAREHOUSE_PATH = LAKEHOUSE_DIR / "warehouse" / "indiafloodlake.duckdb"
MAX_UPLOAD_BYTES = int(os.getenv("MAX_UPLOAD_MB", "25")) * 1024 * 1024

app = FastAPI(
    title="IndiaFloodLake API",
    description="Indian Flood and Rainfall Data Lakehouse Platform (IMD & CWC / India-WRIS)",
    version="1.0.0",
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=[os.getenv("FRONTEND_ORIGIN", "http://localhost:3000")],
    allow_methods=["GET", "POST"],
    allow_headers=["Authorization", "Content-Type"],
)


def get_db() -> duckdb.DuckDBPyConnection:
    WAREHOUSE_PATH.parent.mkdir(parents=True, exist_ok=True)
    return duckdb.connect(str(WAREHOUSE_PATH))


@app.get("/api/health")
def health():
    return {"status": "ok", "engine": "python-fastapi-duckdb", "warehouse": str(WAREHOUSE_PATH)}


@app.get("/api/analytics/overview")
def overview(basin: Optional[str] = "ALL", start_date: str = "2025-10-01", end_date: str = "2025-12-31"):
    with get_db() as conn:
        basin_clause = "" if not basin or basin.upper() == "ALL" else "AND basin_code = ?"
        args = [start_date, end_date] if not basin_clause else [start_date, end_date, basin.upper()]
        row = conn.execute(
            f"""
            SELECT
              ROUND(COALESCE(SUM(avg_rainfall_mm), 0), 1) AS total_rainfall_mm,
              ROUND(COALESCE(AVG(avg_rainfall_mm), 0), 2) AS avg_daily_rainfall_mm,
              ROUND(COALESCE(MAX(max_rainfall_mm), 0), 1) AS max_rainfall_mm
            FROM gold_daily_rainfall_basin
            WHERE full_date BETWEEN CAST(? AS DATE) AND CAST(? AS DATE) {basin_clause}
            """,
            args,
        ).fetchone()
        return {
            "basin": basin,
            "start_date": start_date,
            "end_date": end_date,
            "total_rainfall_mm": row[0],
            "avg_daily_rainfall_mm": row[1],
            "max_rainfall_mm": row[2],
        }


@app.post("/api/ingestion/upload")
async def upload_dataset(
    dataset_type: str = Form(...),
    file: UploadFile = File(...),
):
    raw_bytes = await file.read()
    if len(raw_bytes) > MAX_UPLOAD_BYTES:
        raise HTTPException(status_code=413, detail="Uploaded file exceeds configured MAX_UPLOAD_MB limit.")

    if dataset_type == "RAINFALL_GRID":
        return ingest_imd_file(raw_bytes, file.filename or "imd_upload.csv", LAKEHOUSE_DIR)
    if dataset_type == "RIVER_GAUGE":
        return ingest_cwc_file(raw_bytes, file.filename or "cwc_upload.csv", LAKEHOUSE_DIR)
    raise HTTPException(status_code=400, detail="dataset_type must be RAINFALL_GRID or RIVER_GAUGE")
