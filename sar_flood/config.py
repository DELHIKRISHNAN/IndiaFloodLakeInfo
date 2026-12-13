"""Every tunable setting of the SAR flood module, in one documented place.

Change values here, never inline in the scripts, so each run's rules are explicit.
"""
from __future__ import annotations

import os
from pathlib import Path

# --- Earth Engine ---------------------------------------------------------------------------
# The Cloud project registered for noncommercial Earth Engine use. Override with EE_PROJECT.
EE_PROJECT: str = os.environ.get("EE_PROJECT", "red-reference-517506-p3")

S1_COLLECTION = "COPERNICUS/S1_GRD"  # Sentinel-1 GRD, as preprocessed by Earth Engine
S1_INSTRUMENT_MODE = "IW"  # Interferometric Wide swath, the standard land mode
S1_BANDS = ("VV", "VH")  # both polarisations are required in every exported image
S1_RESOLUTION_M = 10  # `resolution_meters` property of the IW GRD scenes used

# --- Area of interest (AOI) -----------------------------------------------------------------
# Main Cauvery river corridor: HydroSHEDS Free Flowing Rivers reaches whose modelled long-term
# mean discharge exceeds RIVER_MIN_DISCHARGE_CMS, kept inside the official NWIC Cauvery basin
# polygon, buffered by AOI_BUFFER_M and clipped back to the basin. With 200 m3/s this selects
# ~400 km of river from just below Mettur (~77.7 E) to the delta (~79.8 E) and contains all three
# CWC gauges used by the warehouse (Urachikottai, Kodumudi, Grand Anicut).
RIVERS_COLLECTION = "WWF/HydroSHEDS/v1/FreeFlowingRivers"
RIVER_MIN_DISCHARGE_CMS = 200.0
AOI_BUFFER_M = 5000
BASIN_GEOJSON = Path("lakehouse/bronze/boundaries/basins.geojson")
BASIN_CODE = "CAUVERY"
BASIN_SIMPLIFY_DEG = 0.005  # simplify the basin polygon before sending it to Earth Engine
GEOMETRY_MAX_ERROR_M = 100  # tolerance for Earth Engine geometry operations

# --- Image-pair date rule (per Sentinel-1 track = orbit direction + relative orbit) ----------
# POST image: the EARLIEST acquisition of that track in [start_date, end_date + POST_LAG_DAYS].
#   Earliest = closest to the flood. 12 days = Sentinel-1 single-satellite repeat cycle, so a
#   track normally has at least one pass in the window even after Sentinel-1B failed (Dec 2021).
# PRE image: the LATEST acquisition of the SAME track (same orbit direction AND relative orbit)
#   strictly before start_date and at most PRE_MAX_DAYS before it (4 repeat cycles, to tolerate
#   missed acquisitions). Same-track pairs share viewing geometry, so backscatter change is due
#   to the surface, not the look angle.
POST_LAG_DAYS = 12
PRE_MAX_DAYS = 48
# A pair whose pre and post footprints overlap less than this share of the AOI is reported
# but not exported (a sliver is useless for mapping).
MIN_PAIR_AOI_COVERAGE = 0.05

# --- Export --------------------------------------------------------------------------------
# UTM zone 44N: the AOI spans ~77.7-79.8 E, mostly east of the 78 E zone boundary. Used only to
# write square 10 m pixels; flooded areas are computed in Phase 5 (CRS justified there).
EXPORT_CRS = "EPSG:32644"
EXPORT_SCALE_M = 10
DRIVE_FOLDER = "IndiaFloodLake_SAR"
EXPORT_BYTES_PER_PIXEL = 4 * len(S1_BANDS)  # float32 per band, before GeoTIFF compression

# --- Local paths -----------------------------------------------------------------------------
EVENTS_CSV = Path("ingestion/data/historical_flood_events.csv")
RESULTS_DIR = Path("sar_flood/results")
RAW_SAR_DIR = Path("data/raw/sar")  # downloaded GeoTIFFs go here (git-ignored)

# --- Phase 2: classical flood detection --------------------------------------------------------
# The 10 m exports are averaged in LINEAR power over 3x3 blocks to 30 m. This is a "multilook"
# step (it already reduces speckle), keeps one image at ~140 MB in RAM on a 16 GB laptop, and
# matches the 30 m grid of the JRC water and SRTM layers below.
PROCESS_BLOCK = 3                       # 10 m pixels per side of a 30 m block
PROCESS_SCALE_M = EXPORT_SCALE_M * PROCESS_BLOCK
LEE_WINDOW = 5                          # Lee speckle filter window, in 30 m pixels
OTSU_DB_RANGE = (-30.0, 0.0)            # histogram range (dB) used to pick the Otsu threshold
CHANGE_DB = -3.0                        # post minus pre VV must drop by at least 3 dB
# Permanent water: JRC Global Surface Water v1.4 'seasonality' = months per year with water
# (1984-2021). Pixels with water in >= 10 months are treated as normal river/reservoir, not flood.
JRC_GSW_ASSET = "JRC/GSW1_4/GlobalSurfaceWater"
PERMANENT_WATER_MIN_MONTHS = 10
# Steep terrain: radar shadow on slopes looks dark like water. Slope from SRTM 1 arc-second DEM.
DEM_ASSET = "USGS/SRTMGL1_003"
SLOPE_MAX_DEG = 5.0
ANCILLARY_TIF = RAW_SAR_DIR / "ancillary" / "permwater_slope_30m.tif"   # downloaded, gitignored
MASK_DIR = RESULTS_DIR / "masks"        # flood masks (small uint8 GeoTIFFs, committed)
PREVIEW_DIR = RESULTS_DIR / "previews"
# Tile-based Otsu: only tiles whose histogram is clearly two-peaked (water + land) set the threshold.
OTSU_TILE_PX = 100                      # 100 x 100 px at 30 m = 3 km tiles
OTSU_TILE_MIN_VALID = 0.5               # tile must be at least half valid (inside AOI + footprint)
OTSU_ETA_MIN = 0.8                      # Otsu separability (between/total variance); one Gaussian
                                        # gives 2/pi = 0.64, a clean water+land mix ~0.9
OTSU_MIN_CLASS_FRACTION = 0.1           # each side of the split must hold >= 10% of tile pixels
