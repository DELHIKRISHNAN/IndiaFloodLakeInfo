"""Official India-WRIS / NWIC River Basin Polygon Staging (Bronze Layer).

Stages official CWC / India-WRIS river basin boundary polygons (GeoJSON or Shapefile,
optionally zipped as downloaded from NWIC National Water Data Portal:
https://nwdp.nwic.gov.in/ -> basin_cwc_GeoJSON.zip) into a normalized GeoJSON file at
`lakehouse/bronze/boundaries/basins.geojson` so dbt Silver (`stg_rainfall_daily.sql`)
assigns IMD 0.25-deg rainfall grid cells via exact DuckDB spatial `ST_Within` joins
instead of rectangular bounding boxes.
"""
from __future__ import annotations

import argparse
import hashlib
import json
from pathlib import Path
import re
import zipfile


BASIN_NAME_KEYS = (
    "basin_code",
    "BASIN_CODE",
    "BA_NAME",
    "ba_name",
    "BASIN_NAME",
    "basin_name",
    "BASIN",
    "basin",
    "NAME",
    "Name",
    "name",
    "RIVER_BASIN",
)

NWIC_PORTAL_URL = "https://nwdp.nwic.gov.in/"


def normalize_basin_code(raw_name: str) -> str:
    """Normalize agency basin names (e.g. 'Cauvery', 'Cauvery Basin', 'Kaveri') to canonical codes."""
    cleaned = re.sub(r"\s+basin$", "", str(raw_name).strip(), flags=re.IGNORECASE)
    cleaned = re.sub(r"[^A-Za-z0-9]+", "_", cleaned).strip("_").upper()
    aliases = {
        "KAVERI": "CAUVERY",
        "CAUVERY_RIVER": "CAUVERY",
    }
    return aliases.get(cleaned, cleaned)


def compute_sha256(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


WGS84_NAMES = {"", "EPSG:4326", "OGC:CRS84", "CRS84"}


def _declared_crs(raw: dict) -> str:
    """Return the CRS a GeoJSON declares (legacy `crs` member) as 'AUTH:CODE', or '' if none (= WGS84)."""
    name = ((raw.get("crs") or {}).get("properties") or {}).get("name", "")
    # urn:ogc:def:crs:EPSG::7755 -> EPSG:7755 ; urn:ogc:def:crs:OGC:1.3:CRS84 -> OGC:CRS84
    m = re.match(r"urn:ogc:def:crs:([A-Za-z]+):[^:]*:(\w+)$", name)
    return f"{m.group(1).upper()}:{m.group(2).upper()}" if m else name.upper()


def reproject_features_to_wgs84(features: list[dict], source_crs: str) -> list[dict]:
    """Reproject feature geometries from `source_crs` to EPSG:4326 lon/lat using DuckDB spatial (PROJ).

    IMD grid cells are lon/lat degrees; polygons in a projected CRS (e.g. NWIC's EPSG:7755,
    metres) would never contain them, silently leaving every basin_code NULL.
    """
    if source_crs in WGS84_NAMES:
        return features
    import duckdb

    con = duckdb.connect()
    con.execute("INSTALL spatial; LOAD spatial;")
    out = []
    for feat in features:
        geom = feat.get("geometry")
        if geom:
            text = con.execute(
                "SELECT ST_AsGeoJSON(ST_Transform(ST_GeomFromGeoJSON(?), ?, 'EPSG:4326', always_xy := true))",
                [json.dumps(geom), source_crs],
            ).fetchone()[0]
            feat = {**feat, "geometry": json.loads(text)}
        out.append(feat)
    con.close()
    return out


def _load_geojson_features(source_path: Path) -> list[dict]:
    """Load GeoJSON features (reprojected to EPSG:4326 if another CRS is declared) from .geojson/.json or .zip."""
    if source_path.suffix.lower() == ".zip":
        with zipfile.ZipFile(source_path, "r") as zf:
            geojson_members = [
                m for m in zf.namelist()
                if m.lower().endswith((".geojson", ".json")) and not m.startswith("__MACOSX/")
            ]
            if not geojson_members:
                raise ValueError(
                    f"Zip archive {source_path} contains no .geojson/.json file. "
                    "If it contains a Shapefile (.shp), convert it to GeoJSON via `ogr2ogr` or DuckDB `ST_Read`."
                )
            raw = json.loads(zf.read(geojson_members[0]).decode("utf-8"))
    elif source_path.suffix.lower() in (".geojson", ".json"):
        raw = json.loads(source_path.read_text(encoding="utf-8"))
    else:
        raise ValueError(
            f"Unsupported boundary format '{source_path.suffix}'. "
            "Provide a .geojson, .json, or NWIC basin_cwc_GeoJSON.zip file."
        )

    if raw.get("type") != "FeatureCollection" or not isinstance(raw.get("features"), list):
        raise ValueError(f"Expected a GeoJSON FeatureCollection in {source_path}")
    return reproject_features_to_wgs84(raw["features"], _declared_crs(raw))


def normalize_basin_geojson(
    source_path: Path,
    out_geojson: Path,
    only_basins: list[str] | None = None,
) -> dict:
    """Normalize a raw India-WRIS / HydroBASINS GeoJSON into `basins.geojson` with `basin_code` & `basin_name`."""
    features = _load_geojson_features(source_path)
    allowed = {normalize_basin_code(b) for b in only_basins} if only_basins else None

    normalized_features: list[dict] = []
    basin_codes: list[str] = []

    for feat in features:
        geom = feat.get("geometry")
        props = feat.get("properties") or {}
        if not geom or geom.get("type") not in ("Polygon", "MultiPolygon"):
            continue

        raw_name = None
        for key in BASIN_NAME_KEYS:
            if props.get(key):
                raw_name = str(props[key]).strip()
                break
        if not raw_name:
            continue

        code = normalize_basin_code(raw_name)
        if allowed and code not in allowed:
            continue

        normalized_features.append(
            {
                "type": "Feature",
                "properties": {
                    "basin_code": code,
                    "basin_name": raw_name,
                    "source_file": source_path.name,
                },
                "geometry": geom,
            }
        )
        basin_codes.append(code)

    if not normalized_features:
        raise ValueError(
            f"No valid Polygon/MultiPolygon basin features extracted from {source_path}"
            + (f" matching {sorted(allowed)}" if allowed else "")
        )

    out_geojson.parent.mkdir(parents=True, exist_ok=True)
    payload = {"type": "FeatureCollection", "features": normalized_features}
    out_geojson.write_text(json.dumps(payload), encoding="utf-8")

    return {
        "source_file": str(source_path),
        "source_sha256": compute_sha256(source_path),
        "staged_geojson": str(out_geojson),
        "feature_count": len(normalized_features),
        "basin_codes": sorted(set(basin_codes)),
    }


def stage_basin_boundaries(
    raw_dir: Path = Path("data/raw/boundaries"),
    bronze_dir: Path = Path("lakehouse/bronze"),
    source_file: Path | None = None,
    only_basins: list[str] | None = None,
) -> dict:
    """Locate and stage the official India-WRIS / NWIC basin polygon file into Bronze."""
    if source_file is None:
        candidates = (
            sorted(raw_dir.glob("*.geojson"))
            + sorted(raw_dir.glob("*.json"))
            + sorted(raw_dir.glob("*.zip"))
        )
        if not candidates:
            raise FileNotFoundError(
                f"No official basin polygon file found in '{raw_dir}'.\n"
                f"Download the official CWC/India-WRIS basin boundary GeoJSON (basin_cwc_GeoJSON.zip) "
                f"from the National Water Data Portal ({NWIC_PORTAL_URL}), place it in '{raw_dir}/', "
                f"log it in data/raw/MANIFEST.csv, and re-run `make boundaries`."
            )
        source_file = candidates[0]

    out_geojson = bronze_dir / "boundaries" / "basins.geojson"
    return normalize_basin_geojson(source_file, out_geojson, only_basins=only_basins)


def main() -> None:
    parser = argparse.ArgumentParser(description="Stage official India-WRIS river basin polygons for DuckDB spatial joins")
    parser.add_argument("--raw-dir", type=Path, default=Path("data/raw/boundaries"))
    parser.add_argument("--bronze-dir", type=Path, default=Path("lakehouse/bronze"))
    parser.add_argument("--source-file", type=Path, default=None)
    parser.add_argument(
        "--basins",
        nargs="*",
        default=None,
        help="Optional list of basin codes to retain (default: retain all polygons in file)",
    )
    args = parser.parse_args()
    result = stage_basin_boundaries(args.raw_dir, args.bronze_dir, args.source_file, args.basins)
    print(json.dumps(result, indent=2))


if __name__ == "__main__":
    main()
