"""Nominal quotas match the day grid in the planner."""

from app.planning.assignments import (
    apply_member_month_share,
    apply_member_span_share,
    assign_pool,
    month_shape,
    overload_runs,
)
from app.planning.calendar import Calendar


def activity(**overrides):
    base = {
        "id": "a1",
        "name": "Build",
        "mode": "fixed",
        "start": "2026-01-01",
        "end": "2026-12-31",
        "assignments": [],
    }
    base.update(overrides)
    return base


def shape(assignments):
    return [
        {"memberId": item["memberId"], "share": item["share"], "from": item["from"], "to": item["to"]}
        for item in assignments
    ]


CAL = Calendar({})


def test_a_month_on_an_estimate_keeps_the_open_tail_and_the_neighbours():
    act = activity(
        mode="estimate",
        end=None,
        assignments=[{"id": "s1", "memberId": "m1", "share": 1, "from": None, "to": None}],
    )

    act["assignments"] = apply_member_month_share(act, CAL, "m1", 2026, 1, 0.5)

    assert shape(act["assignments"]) == [
        {"memberId": "m1", "share": 1, "from": None, "to": "2026-01-30"},
        {"memberId": "m1", "share": 0.5, "from": "2026-02-02", "to": "2026-02-27"},
        {"memberId": "m1", "share": 1, "from": "2026-03-02", "to": None},
    ]


def test_clearing_a_month_leaves_the_other_person():
    other = {"id": "s2", "memberId": "m2", "share": 1, "from": None, "to": None}
    act = activity(assignments=[{"id": "s1", "memberId": "m1", "share": 1, "from": None, "to": None}, other])

    act["assignments"] = apply_member_month_share(act, CAL, "m1", 2026, 1, 0)

    assert next(item for item in act["assignments"] if item["memberId"] == "m2") is other
    february = month_shape([act], CAL, "m1", 2026)[1]
    assert february["min"] == 0 and february["max"] == 0
    assert month_shape([act], CAL, "m2", 2026)[1]["min"] == 1


def test_a_month_before_the_activity_is_left_untouched():
    assignments = [{"id": "s1", "memberId": "m1", "share": 1, "from": None, "to": None}]
    act = activity(start="2026-06-01", assignments=assignments)

    assert apply_member_month_share(act, CAL, "m1", 2026, 0, 0.5) is assignments


def test_putting_the_same_quota_back_joins_the_ranges_again():
    act = activity(
        mode="estimate",
        end=None,
        assignments=[{"id": "s1", "memberId": "m1", "share": 1, "from": None, "to": None}],
    )
    act["assignments"] = apply_member_month_share(act, CAL, "m1", 2026, 1, 0.5)
    act["assignments"] = apply_member_month_share(act, CAL, "m1", 2026, 1, 1)

    assert shape(act["assignments"]) == [{"memberId": "m1", "share": 1, "from": None, "to": None}]


def test_a_span_on_a_fixed_activity_leaves_its_dates_and_the_other_person():
    other = {"id": "s2", "memberId": "m2", "share": 1, "from": None, "to": None}
    act = activity(
        start="2026-01-01",
        end="2026-03-31",
        assignments=[{"id": "s1", "memberId": "m1", "share": 1, "from": None, "to": None}, other],
    )

    act["assignments"] = apply_member_span_share(act, CAL, "m1", "2026-02-02", "2026-02-06", 0.5)

    assert act["start"] == "2026-01-01"
    assert act["end"] == "2026-03-31"
    assert shape([item for item in act["assignments"] if item["memberId"] == "m1"]) == [
        {"memberId": "m1", "share": 1, "from": None, "to": "2026-01-30"},
        {"memberId": "m1", "share": 0.5, "from": "2026-02-02", "to": "2026-02-06"},
        {"memberId": "m1", "share": 1, "from": "2026-02-09", "to": None},
    ]
    assert next(item for item in act["assignments"] if item["memberId"] == "m2") is other


def test_a_weekend_or_a_span_outside_the_activity_changes_nothing():
    assignments = [{"id": "s1", "memberId": "m1", "share": 1, "from": None, "to": None}]
    later = activity(start="2026-06-01", assignments=assignments)
    covered = activity(assignments=[{"id": "s1", "memberId": "m1", "share": 1, "from": None, "to": None}])

    assert apply_member_span_share(later, CAL, "m1", "2026-01-05", "2026-01-09", 0.5) is assignments
    assert apply_member_span_share(covered, CAL, "m1", "2026-01-03", "2026-01-04", 0.5) is covered["assignments"]


def test_two_full_quotas_on_the_same_days_are_one_overload():
    first = activity(
        id="a",
        name="Build",
        assignments=[{"id": "s1", "memberId": "m1", "share": 1, "from": None, "to": None}],
    )
    second = activity(
        id="b",
        name="Test",
        assignments=[{"id": "s2", "memberId": "m1", "share": 1, "from": None, "to": None}],
    )
    january = month_shape([first, second], CAL, "m1", 2026)[0]
    runs = overload_runs([first, second], CAL, [{"id": "m1"}], 2026)

    assert january["runs"] == [{"from": "2026-01-01", "to": "2026-01-30", "share": 2}]
    assert runs[0]["from"] == "2026-01-01"
    assert runs[0]["peak"] == 2
    assert runs[0]["activities"] == ["Build", "Test"]


def test_a_pool_assignment_replaces_only_that_pool_and_covers_the_activity():
    act = activity(
        mode="estimate",
        end=None,
        assignments=[
            {"id": "s1", "memberId": "m1", "share": 0.25, "from": "2026-02-02", "to": "2026-02-06"},
            {"id": "s2", "memberId": "t1", "share": 1, "from": None, "to": None},
        ],
    )

    act["assignments"] = assign_pool(act, ["m1", "m2"], 0.5)

    assert shape(act["assignments"]) == [
        {"memberId": "t1", "share": 1, "from": None, "to": None},
        {"memberId": "m1", "share": 0.5, "from": None, "to": None},
        {"memberId": "m2", "share": 0.5, "from": None, "to": None},
    ]
    assert assign_pool(act, ["m1", "m2"], 0)[0]["memberId"] == "t1"
    assert len(assign_pool(act, ["m1", "m2"], 0)) == 1
