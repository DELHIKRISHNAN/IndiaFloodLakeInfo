"""Phase 1: find and (optionally) export Sentinel-1 pre/post image pairs for each flood event.

For every event in the events CSV and every Sentinel-1 track over the AOI, the documented rule
(config.py) picks one PRE and one POST acquisition on the same orbit direction and relative orbit.
Every event x track outcome is written to the report, including failures with a reason, so no
event is dropped silently.

Usage (from the project root):
    python -m sar_flood.gee_export              # report only (no Drive usage)
    python -m sar_flood.gee_export --export     # also start Google Drive export tasks
    python -m sar_flood.gee_export --status     # state of started exports
"""
from __future__ import annotations

import argparse
import csv
import json
from datetime import date, datetime, timedelta, timezone

import ee
import pandas as pd

from sar_flood import config
from sar_flood.aoi import river_aoi, save_aoi_geojson
from sar_flood.pairing import Acquisition, TrackPair, group_frames, select_pairs


def s1_collection(aoi: ee.Geometry, start: date, end: date) -> ee.ImageCollection:
    """Sentinel-1 GRD IW scenes over the AOI that carry BOTH VV and VH. `end` is exclusive."""
    return (
        ee.ImageCollection(config.S1_COLLECTION)
        .filterBounds(aoi)
        .filterDate(start.isoformat(), end.isoformat())
        .filter(ee.Filter.eq("instrumentMode", config.S1_INSTRUMENT_MODE))
        .filter(ee.Filter.listContains("transmitterReceiverPolarisation", "VV"))
        .filter(ee.Filter.listContains("transmitterReceiverPolarisation", "VH"))
        .filter(ee.Filter.eq("resolution_meters", config.S1_RESOLUTION_M))
    )


def list_acquisitions(aoi: ee.Geometry, start: date, end: date) -> list[Acquisition]:
    """Fetch frame metadata from Earth Engine and group it into one Acquisition per track-day."""
    col = s1_collection(aoi, start, end)
    meta = col.reduceColumns(
        ee.Reducer.toList(4),
        ["system:time_start", "orbitProperties_pass", "relativeOrbitNumber_start", "system:index"],
    ).get("list").getInfo()
    frames = [
        (datetime.fromtimestamp(t / 1000, tz=timezone.utc).date(), p, int(r), f"{config.S1_COLLECTION}/{i}")
        for t, p, r, i in meta
    ]
    return group_frames(frames)


def footprint(acq: Acquisition) -> ee.Geometry:
    return ee.ImageCollection([ee.Image(i) for i in acq.image_ids]).geometry()


def acquisition_image(acq: Acquisition) -> ee.Image:
    """Mosaic of the track-day frames, VV and VH only, stamped with its metadata."""
    imgs = ee.ImageCollection([ee.Image(i).select(list(config.S1_BANDS)) for i in acq.image_ids])
    return imgs.mosaic().set({
        "acq_date": acq.day.isoformat(), "orbit_pass": acq.orbit_pass, "relative_orbit": acq.relative_orbit,
    })


def pair_coverage(pair: TrackPair, aoi: ee.Geometry, aoi_area: ee.Number) -> ee.Number:
    """Share of the AOI covered by BOTH the pre and post footprints (where change can be mapped)."""
    err = config.GEOMETRY_MAX_ERROR_M
    both = footprint(pair.pre).intersection(footprint(pair.post), err).intersection(aoi, err)
    return both.area(err).divide(aoi_area)


def start_export(img: ee.Image, region: ee.Geometry, name: str) -> str:
    task = ee.batch.Export.image.toDrive(
        image=img.toFloat(), description=name[:100], folder=config.DRIVE_FOLDER, fileNamePrefix=name,
        region=region, scale=config.EXPORT_SCALE_M, crs=config.EXPORT_CRS, maxPixels=1e10,
        fileFormat="GeoTIFF", formatOptions={"cloudOptimized": True},
    )
    task.start()
    return task.id


def run(export: bool = False) -> dict:
    ee.Initialize(project=config.EE_PROJECT)
    err = config.GEOMETRY_MAX_ERROR_M
    config.RESULTS_DIR.mkdir(parents=True, exist_ok=True)

    aoi = river_aoi()
    aoi_info = save_aoi_geojson(aoi, config.RESULTS_DIR / "aoi_cauvery_river.geojson")
    aoi_area = aoi.area(err)

    events = pd.read_csv(config.EVENTS_CSV, parse_dates=["start_date", "end_date"])
    rows: list[dict] = []
    exportable_pairs: dict[str, list[TrackPair]] = {}
    for ev in events.itertuples(index=False):
        start, end = ev.start_date.date(), ev.end_date.date()
        search_from = start - timedelta(days=config.PRE_MAX_DAYS)
        search_to = end + timedelta(days=config.POST_LAG_DAYS + 1)  # filterDate end is exclusive
        acqs = list_acquisitions(aoi, search_from, search_to)
        pairs = select_pairs(acqs, start, end)
        if not pairs:
            rows.append({"event_id": ev.event_id, "start_date": start, "end_date": end,
                         "status": "NO_S1_ACQUISITION", "exportable": False,
                         "reason": f"no IW VV+VH scene over the AOI between {search_from} and {search_to - timedelta(days=1)}"})
            continue
        for p in pairs:
            row = {
                "event_id": ev.event_id, "start_date": start, "end_date": end,
                "orbit_pass": p.orbit_pass, "relative_orbit": p.relative_orbit,
                "status": p.status, "reason": p.reason,
                "pre_date": p.pre.day if p.pre else None, "post_date": p.post.day if p.post else None,
                "pre_frames": len(p.pre.image_ids) if p.pre else 0, "post_frames": len(p.post.image_ids) if p.post else 0,
                "pair_aoi_coverage": None, "est_mb_per_image_uncompressed": None, "exportable": False,
            }
            if p.post:
                # True if the post image falls inside the reported flood period, False if after it.
                row["post_within_event_dates"] = p.post.day <= end
            if p.status == "PAIR_FOUND":
                cov = pair_coverage(p, aoi, aoi_area).getInfo()
                row["pair_aoi_coverage"] = round(cov, 4)
                # Pixel count of the overlap at 10 m x bytes per pixel (float32 x 2 bands); a
                # computed upper bound before compression, not a measured file size.
                px = cov * aoi_info["area_km2"] * 1e6 / (config.EXPORT_SCALE_M ** 2)
                row["est_mb_per_image_uncompressed"] = round(px * config.EXPORT_BYTES_PER_PIXEL / 1e6, 1)
                if cov < config.MIN_PAIR_AOI_COVERAGE:
                    row["status"] = "PAIR_FOUND_NEGLIGIBLE_OVERLAP"
                    row["reason"] += f"; overlap {cov:.1%} < {config.MIN_PAIR_AOI_COVERAGE:.0%} of AOI"
                else:
                    row["exportable"] = True
            rows.append(row)
            if row["exportable"]:
                exportable_pairs.setdefault(ev.event_id, []).append(p)

    report = pd.DataFrame(rows)
    report_path = config.RESULTS_DIR / "pair_report.csv"
    report.to_csv(report_path, index=False, quoting=csv.QUOTE_MINIMAL)

    # Per-event summary: events with no exportable pair are listed with all their reasons.
    summary = []
    for eid, g in report.groupby("event_id", sort=False):
        ok = g[g["exportable"]]
        union_cov = None
        if eid in exportable_pairs:
            # Union of all exportable pairs' pre-AND-post overlaps: the share of the AOI where
            # change can be mapped for this event, by any track.
            union = ee.Geometry.MultiPolygon([])
            for p in exportable_pairs[eid]:
                union = union.union(footprint(p.pre).intersection(footprint(p.post), err), err)
            union_cov = round(union.intersection(aoi, err).area(err).divide(aoi_area).getInfo(), 4)
        summary.append({
            "event_id": eid,
            "exportable_tracks": int(len(ok)),
            "combined_aoi_coverage": union_cov,
            "usable": bool(len(ok)),
            "reasons_if_unusable": "" if len(ok) else " | ".join(
                f"{r.orbit_pass}/{r.relative_orbit}: {r.status} ({r.reason})" if pd.notna(r.get("orbit_pass")) else f"{r.status} ({r.reason})"
                for r in g.itertuples()),
        })
    summary_df = pd.DataFrame(summary)
    summary_df.to_csv(config.RESULTS_DIR / "pair_summary.csv", index=False)

    tasks = []
    if export:
        region = aoi
        for r in report[report["exportable"]].itertuples():
            tag = f"{r.event_id}_{r.orbit_pass[0]}{int(r.relative_orbit):03d}"
            for when, day in (("pre", r.pre_date), ("post", r.post_date)):
                acq = Acquisition(day, r.orbit_pass, int(r.relative_orbit),
                                  tuple(i for i in _ids_for(aoi, day, r.orbit_pass, int(r.relative_orbit))))
                name = f"S1_{tag}_{when}_{day:%Y%m%d}"
                tasks.append({"name": name, "task_id": start_export(acquisition_image(acq).clip(region), region, name)})
        (config.RESULTS_DIR / "export_tasks.json").write_text(json.dumps(tasks, indent=2), encoding="utf-8")

    return {"aoi": aoi_info, "report": str(report_path), "summary": summary_df.to_dict("records"), "tasks_started": len(tasks)}


def _ids_for(aoi: ee.Geometry, day: date, orbit_pass: str, rel: int) -> list[str]:
    """Re-list the frame ids of one track-day (keeps the report CSV free of long id lists)."""
    acqs = list_acquisitions(aoi, day, day + timedelta(days=1))
    return [i for a in acqs if a.track == (orbit_pass, rel) for i in a.image_ids]


def export_status() -> dict:
    """Count the states of the tasks listed in results/export_tasks.json and list any failures."""
    ee.Initialize(project=config.EE_PROJECT)
    ids = {t["task_id"]: t["name"] for t in json.loads((config.RESULTS_DIR / "export_tasks.json").read_text(encoding="utf-8"))}
    states = [s for s in ee.data.getTaskList() if s["id"] in ids]
    counts: dict[str, int] = {}
    for s in states:
        counts[s["state"]] = counts.get(s["state"], 0) + 1
    failed = [{"name": ids[s["id"]], "error": s.get("error_message")} for s in states if s["state"] in ("FAILED", "CANCELLED")]
    return {"tasks": len(ids), "found": len(states), "states": counts, "failed": failed}


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--export", action="store_true", help="start Google Drive export tasks")
    parser.add_argument("--status", action="store_true", help="show the state of previously started exports")
    args = parser.parse_args()
    result = export_status() if args.status else run(export=args.export)
    print(json.dumps(result, indent=2, default=str))


if __name__ == "__main__":
    main()
