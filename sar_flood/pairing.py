"""Pure-Python pre/post image-pair selection (no Earth Engine), so the rule is unit-testable.

The rule itself is documented in `sar_flood/config.py` (POST_LAG_DAYS, PRE_MAX_DAYS).
"""
from __future__ import annotations

from dataclasses import dataclass, field
from datetime import date, timedelta

from sar_flood import config


@dataclass(frozen=True)
class Acquisition:
    """All Sentinel-1 frames of one track captured on one UTC day (they are mosaicked together)."""

    day: date
    orbit_pass: str  # "ASCENDING" or "DESCENDING"
    relative_orbit: int
    image_ids: tuple[str, ...] = field(default_factory=tuple)

    @property
    def track(self) -> tuple[str, int]:
        return (self.orbit_pass, self.relative_orbit)


@dataclass(frozen=True)
class TrackPair:
    """Outcome of the pair rule for one event on one track."""

    orbit_pass: str
    relative_orbit: int
    status: str  # "PAIR_FOUND", "NO_POST_IMAGE" or "NO_PRE_IMAGE_SAME_TRACK"
    reason: str
    pre: Acquisition | None = None
    post: Acquisition | None = None


def group_frames(frames: list[tuple[date, str, int, str]]) -> list[Acquisition]:
    """Group raw frames (day, pass, relative orbit, image id) into one Acquisition per track-day."""
    groups: dict[tuple[date, str, int], list[str]] = {}
    for day, orbit_pass, rel, image_id in frames:
        groups.setdefault((day, orbit_pass, int(rel)), []).append(image_id)
    return [
        Acquisition(day=d, orbit_pass=p, relative_orbit=r, image_ids=tuple(sorted(ids)))
        for (d, p, r), ids in sorted(groups.items())
    ]


def select_pair_for_track(
    acquisitions: list[Acquisition],
    track: tuple[str, int],
    start_date: date,
    end_date: date,
    post_lag_days: int = config.POST_LAG_DAYS,
    pre_max_days: int = config.PRE_MAX_DAYS,
) -> TrackPair:
    """Apply the documented rule to one track.

    POST = earliest acquisition with start_date <= day <= end_date + post_lag_days.
    PRE  = latest acquisition with start_date - pre_max_days <= day < start_date.
    Only acquisitions of `track` (same orbit direction and relative orbit) are considered.
    """
    orbit_pass, rel = track
    same = sorted((a for a in acquisitions if a.track == track), key=lambda a: a.day)
    post_end = end_date + timedelta(days=post_lag_days)
    post = next((a for a in same if start_date <= a.day <= post_end), None)
    if post is None:
        return TrackPair(orbit_pass, rel, "NO_POST_IMAGE",
                         f"no acquisition between {start_date} and {post_end}")
    pre_start = start_date - timedelta(days=pre_max_days)
    pre_candidates = [a for a in same if pre_start <= a.day < start_date]
    if not pre_candidates:
        return TrackPair(orbit_pass, rel, "NO_PRE_IMAGE_SAME_TRACK",
                         f"no same-track acquisition between {pre_start} and {start_date - timedelta(days=1)}",
                         post=post)
    pre = pre_candidates[-1]
    return TrackPair(orbit_pass, rel, "PAIR_FOUND",
                     f"pre {pre.day} ({(start_date - pre.day).days} d before start), "
                     f"post {post.day} ({(post.day - start_date).days} d after start)",
                     pre=pre, post=post)


def select_pairs(
    acquisitions: list[Acquisition], start_date: date, end_date: date, **kwargs
) -> list[TrackPair]:
    """Run the rule on every track that has any acquisition in the search window."""
    tracks = sorted({a.track for a in acquisitions})
    return [select_pair_for_track(acquisitions, t, start_date, end_date, **kwargs) for t in tracks]
