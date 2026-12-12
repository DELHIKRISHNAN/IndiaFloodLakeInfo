"""Build the Cauvery main-river area of interest (AOI). The rule is documented in config.py."""
from __future__ import annotations

import json
from pathlib import Path

import ee
import geopandas as gpd

from sar_flood import config


def basin_geometry(basin_geojson: Path = config.BASIN_GEOJSON) -> ee.Geometry:
    """Official NWIC Cauvery polygon (already EPSG:4326 in Bronze), simplified for Earth Engine."""
    basins = gpd.read_file(basin_geojson)
    shape = basins.loc[basins["basin_code"] == config.BASIN_CODE, "geometry"]
    if shape.empty:
        raise ValueError(f"{config.BASIN_CODE} not found in {basin_geojson}; run ingestion/boundaries.py")
    simplified = shape.iloc[0].simplify(config.BASIN_SIMPLIFY_DEG)
    return ee.Geometry(json.loads(gpd.GeoSeries([simplified], crs="EPSG:4326").to_json())["features"][0]["geometry"])


def river_aoi(basin: ee.Geometry | None = None) -> ee.Geometry:
    """Main-river reaches (mean discharge > threshold) inside the basin, buffered, clipped to basin."""
    basin = basin or basin_geometry()
    err = config.GEOMETRY_MAX_ERROR_M
    rivers = (
        ee.FeatureCollection(config.RIVERS_COLLECTION)
        .filterBounds(basin)
        .filter(ee.Filter.gt("DIS_AV_CMS", config.RIVER_MIN_DISCHARGE_CMS))
    )
    return rivers.geometry().intersection(basin, err).buffer(config.AOI_BUFFER_M, err).intersection(basin, err)


def save_aoi_geojson(aoi: ee.Geometry, out_path: Path) -> dict:
    """Write the AOI locally (provenance and later phases) and return its summary."""
    out_path.parent.mkdir(parents=True, exist_ok=True)
    geo = aoi.getInfo()
    area_km2 = aoi.area(config.GEOMETRY_MAX_ERROR_M).getInfo() / 1e6
    feature = {
        "type": "FeatureCollection",
        "features": [{
            "type": "Feature",
            "geometry": geo,
            "properties": {
                "rule": f"{config.RIVERS_COLLECTION} DIS_AV_CMS > {config.RIVER_MIN_DISCHARGE_CMS} "
                        f"inside NWIC {config.BASIN_CODE} polygon, buffered {config.AOI_BUFFER_M} m",
                "area_km2_geodesic": round(area_km2, 1),
            },
        }],
    }
    out_path.write_text(json.dumps(feature), encoding="utf-8")
    return {"aoi_geojson": str(out_path), "area_km2": round(area_km2, 1)}
