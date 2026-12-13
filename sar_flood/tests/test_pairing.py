"""Tests for the pre/post pair rule with hand-made acquisition lists (known answers)."""
from datetime import date

from sar_flood.pairing import Acquisition, group_frames, select_pair_for_track, select_pairs

D92 = ("DESCENDING", 92)
A34 = ("ASCENDING", 34)


def acq(day: str, track=D92) -> Acquisition:
    return Acquisition(date.fromisoformat(day), track[0], track[1])


START, END = date(2018, 8, 11), date(2018, 8, 20)


def test_post_is_earliest_in_window_and_pre_is_latest_before_start():
    acqs = [acq("2018-07-23"), acq("2018-08-04"), acq("2018-08-16"), acq("2018-08-28")]
    pair = select_pair_for_track(acqs, D92, START, END)
    assert pair.status == "PAIR_FOUND"
    assert pair.pre.day == date(2018, 8, 4)  # latest before start, not 07-23
    assert pair.post.day == date(2018, 8, 16)  # earliest inside window, not 08-28


def test_pre_must_come_from_the_same_track():
    acqs = [acq("2018-08-05", A34), acq("2018-08-16")]  # pre only exists on another track
    pair = select_pair_for_track(acqs, D92, START, END)
    assert pair.status == "NO_PRE_IMAGE_SAME_TRACK"
    assert pair.post.day == date(2018, 8, 16) and pair.pre is None


def test_same_direction_but_different_relative_orbit_is_not_the_same_track():
    acqs = [acq("2018-08-04", ("DESCENDING", 165)), acq("2018-08-16")]
    assert select_pair_for_track(acqs, D92, START, END).status == "NO_PRE_IMAGE_SAME_TRACK"


def test_post_window_edges():
    # end + 12 days = 2018-09-01 is inside; 2018-09-02 is outside. Start day itself counts as post.
    assert select_pair_for_track([acq("2018-07-30"), acq("2018-09-01")], D92, START, END).status == "PAIR_FOUND"
    assert select_pair_for_track([acq("2018-07-30"), acq("2018-09-02")], D92, START, END).status == "NO_POST_IMAGE"
    on_start = select_pair_for_track([acq("2018-07-30"), acq("2018-08-11")], D92, START, END)
    assert on_start.post.day == START


def test_pre_window_limit_48_days():
    assert select_pair_for_track([acq("2018-06-24"), acq("2018-08-16")], D92, START, END).status == "PAIR_FOUND"
    assert select_pair_for_track([acq("2018-06-23"), acq("2018-08-16")], D92, START, END).status == "NO_PRE_IMAGE_SAME_TRACK"


def test_every_track_gets_a_result_none_dropped():
    acqs = [acq("2018-08-04"), acq("2018-08-16"), acq("2018-08-20", A34)]
    results = {(r.orbit_pass, r.relative_orbit): r.status for r in select_pairs(acqs, START, END)}
    assert results == {D92: "PAIR_FOUND", A34: "NO_PRE_IMAGE_SAME_TRACK"}


def test_group_frames_merges_same_track_same_day():
    d = date(2018, 8, 16)
    groups = group_frames([(d, "DESCENDING", 92, "b"), (d, "DESCENDING", 92, "a"), (d, "DESCENDING", 165, "c")])
    assert len(groups) == 2
    assert groups[1].image_ids == ("a", "b") or groups[0].image_ids == ("a", "b")
