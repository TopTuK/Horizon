"""Edits the assignment ranges stored on an activity.

This follows frontend/src/lib/planning.js: a share is a fraction of one person's day,
snapped to 5% steps, and a null bound means the activity's own start or end.
"""

from __future__ import annotations

import secrets
from collections.abc import Iterable

from app.planning.calendar import Calendar, add_days, end_of_month, to_iso

SHARE_STEP = 0.05
EPS = 1e-9
OVER = 1 + 1e-6


def new_id() -> str:
    return secrets.token_hex(4)


def round_share(value: float) -> float:
    """Nearest 5% step, matching Math.round((v + 1e-8) / 0.05) * 0.05."""
    steps = (value + 1e-8) / SHARE_STEP
    rounded = int(steps + 0.5) if steps >= 0 else -int(-steps + 0.5)
    return rounded * SHARE_STEP


def clamp_quota(share: float) -> float:
    """Zero clears the days. Anything else is from 5% to 500%."""
    if not share > 0:
        return 0.0
    return min(5.0, max(SHARE_STEP, round_share(share)))


def assignment_span(activity: dict, assignment: dict) -> dict:
    fixed = activity.get("mode") == "fixed"
    start = activity.get("start") or ""
    end = activity.get("end")
    act_end = end if end and end >= start else start
    raw_from = assignment.get("from")
    start_from = raw_from if raw_from and raw_from > start else start
    to = assignment.get("to") or None
    if fixed:
        to = act_end if not to or to > act_end else to
    return {"from": start_from, "to": to}


def _member_intervals(activity: dict, member_id: str) -> list[dict]:
    intervals = []
    for assignment in activity.get("assignments") or []:
        if assignment.get("memberId") != member_id or not (assignment.get("share") or 0) > 0:
            continue
        span = assignment_span(activity, assignment)
        intervals.append(
            {
                "id": assignment.get("id") or new_id(),
                "memberId": member_id,
                "share": assignment["share"],
                "from": span["from"],
                "to": span["to"],
            }
        )
    return intervals


def _split_intervals(intervals: list[dict], cut: str, calendar: Calendar) -> list[dict]:
    out = []
    for interval in intervals:
        if interval["from"] >= cut or (interval["to"] and interval["to"] < cut):
            out.append(interval)
            continue
        left_to = calendar.prev_working(add_days(cut, -1))
        if left_to >= interval["from"]:
            out.append({**interval, "to": left_to})
        out.append({**interval, "id": new_id(), "from": cut})
    return out


def _overlaps(interval: dict, start: str, end: str) -> bool:
    return interval["from"] <= end and (not interval["to"] or interval["to"] >= start)


def _coalesce(intervals: list[dict], calendar: Calendar) -> list[dict]:
    ordered = sorted(intervals, key=lambda item: item["from"])
    out: list[dict] = []
    for interval in ordered:
        previous = out[-1] if out else None
        contiguous = (
            previous
            and previous["to"]
            and calendar.next_working(add_days(previous["to"], 1)) == interval["from"]
        )
        if previous and contiguous and abs(previous["share"] - interval["share"]) < 1e-6:
            previous["to"] = interval["to"]
        else:
            out.append({**interval})
    return out


def _stored(activity: dict, interval: dict) -> dict:
    start = activity.get("start") or ""
    raw_from = None if not (interval["from"] > start) else interval["from"]
    to = interval["to"]
    end = activity.get("end")
    if to and activity.get("mode") == "fixed" and end and to >= end:
        to = None
    return {
        "id": interval["id"],
        "memberId": interval["memberId"],
        "share": interval["share"],
        "from": raw_from,
        "to": to,
    }


def _activity_end(activity: dict) -> str:
    start = activity.get("start") or ""
    end = activity.get("end")
    if end and end >= start:
        return end
    return start


def apply_member_span_share(
    activity: dict, calendar: Calendar, member_id: str, start: str, end: str, share: float
) -> list:
    """Replaces one person's quota on the working days from `start` through `end`.

    Returns the current list object when the span has no working day on the activity.
    """
    current = activity.get("assignments") or []
    if not start or not end or end < start:
        return current

    fixed = activity.get("mode") == "fixed"
    act_start = activity.get("start") or ""
    act_end = _activity_end(activity)
    span_from = start if start > act_start else act_start
    span_to = end
    if fixed:
        if span_from > act_end:
            return current
        if span_to > act_end:
            span_to = act_end
    if span_to < span_from:
        return current

    span_from = calendar.next_working(span_from)
    span_to = calendar.prev_working(span_to)
    if span_to < span_from or span_from > end or (fixed and span_from > act_end):
        return current

    quota = clamp_quota(share)
    intervals = _member_intervals(activity, member_id)
    intervals = _split_intervals(intervals, span_from, calendar)
    intervals = _split_intervals(intervals, calendar.next_working(add_days(span_to, 1)), calendar)
    intervals = [interval for interval in intervals if not _overlaps(interval, span_from, span_to)]
    if quota > 0:
        intervals.append(
            {"id": new_id(), "memberId": member_id, "share": quota, "from": span_from, "to": span_to}
        )
    nxt = [_stored(activity, interval) for interval in _coalesce(intervals, calendar)]

    assignments: list = []
    placed = False
    for assignment in current:
        if assignment.get("memberId") != member_id:
            assignments.append(assignment)
            continue
        if placed:
            continue
        placed = True
        assignments.extend(nxt)
    if not placed:
        assignments.extend(nxt)
    return assignments


def _month_window(activity: dict, calendar: Calendar, year: int, month: int) -> dict | None:
    month_start = to_iso(year, month, 1)
    month_end = end_of_month(year, month)
    days = calendar.working_days_between(month_start, month_end)
    if not days:
        return None
    start = activity.get("start") or ""
    first, last = days[0], days[-1]
    if start > last:
        return None
    window_from = calendar.next_working(start) if start > first else first
    window_to = last
    if activity.get("mode") == "fixed":
        end = activity.get("end")
        if not end or end < window_from:
            return None
        if end < window_to:
            window_to = calendar.prev_working(end)
    if window_to < window_from:
        return None
    covered = [day for day in days if window_from <= day <= window_to]
    if not covered:
        return None
    return {"from": window_from, "to": window_to, "days": covered}


def apply_member_month_share(
    activity: dict, calendar: Calendar, member_id: str, year: int, month: int, share: float
) -> list:
    """Replaces one person's quota for one month. `month` is 0-based."""
    current = activity.get("assignments") or []
    window = _month_window(activity, calendar, year, month)
    if not window:
        return current
    return apply_member_span_share(activity, calendar, member_id, window["from"], window["to"], share)


def assign_pool(activity: dict, member_ids: Iterable[str], share: float) -> list:
    """Gives every listed person one quota over the whole activity.

    Their previous ranges on this activity are replaced. A share of 0 removes them.
    Other people's assignments stay. Whole-activity bounds are stored as null, the way
    the planner writes a quick allocation.
    """
    selected = [member_id for member_id in member_ids if member_id]
    chosen = set(selected)
    current = activity.get("assignments") or []
    kept = [assignment for assignment in current if assignment.get("memberId") not in chosen]
    quota = clamp_quota(share)
    if not chosen or quota <= 0:
        return kept
    start = activity.get("start")
    end = activity.get("end") if activity.get("mode") == "fixed" else None
    created = []
    for member_id in selected:
        item = {"id": new_id(), "memberId": member_id, "share": quota, "from": start, "to": end}
        if item["from"] == start and (item["to"] is None or item["to"] == activity.get("end")):
            item = {**item, "from": None, "to": None}
        created.append(item)
    return kept + created


def _nominal_share(activity: dict, member_id: str, iso: str) -> float:
    total = 0.0
    for assignment in activity.get("assignments") or []:
        if assignment.get("memberId") != member_id or not (assignment.get("share") or 0) > 0:
            continue
        span = assignment_span(activity, assignment)
        if span["from"] <= iso and (not span["to"] or iso <= span["to"]):
            total += assignment["share"]
    return total


def month_shape(activities: list, calendar: Calendar, member_id: str, year: int) -> list:
    """Twelve months of nominal quota. An entry is None when the month has no working day."""
    months = []
    for month in range(12):
        days = calendar.working_days_between(to_iso(year, month, 1), end_of_month(year, month))
        if not days:
            months.append(None)
            continue
        low = float("inf")
        high = float("-inf")
        total = 0.0
        runs: list[dict] = []
        for day in days:
            share = 0.0
            for activity in activities:
                share += _nominal_share(activity, member_id, day)
            low = min(low, share)
            high = max(high, share)
            total += share
            previous = runs[-1] if runs else None
            if previous and abs(previous["share"] - share) < 1e-6:
                previous["to"] = day
            else:
                runs.append({"from": day, "to": day, "share": share})
        months.append({"min": low, "max": high, "avg": total / len(days), "runs": runs})
    return months


def overload_runs(activities: list, calendar: Calendar, members: list[dict], year: int) -> list[dict]:
    """Stretches of working days where one person's quotas add up to more than a full day."""
    found = []
    for member in members:
        member_id = member["id"]
        run = None
        previous = None
        for iso in calendar.working_days_between(f"{year}-01-01", f"{year}-12-31"):
            share = 0.0
            names: list[str] = []
            for activity in activities:
                part = _nominal_share(activity, member_id, iso)
                if part > EPS:
                    share += part
                    label = activity.get("name") or activity.get("id")
                    if label not in names:
                        names.append(label)
            contiguous = previous is not None and calendar.next_working(add_days(previous, 1)) == iso
            if share > OVER:
                if run is None or not contiguous:
                    if run:
                        found.append(run)
                    run = {
                        "member_id": member_id,
                        "from": iso,
                        "to": iso,
                        "peak": share,
                        "activities": set(names),
                    }
                else:
                    run["to"] = iso
                    run["peak"] = max(run["peak"], share)
                    run["activities"].update(names)
            elif run:
                found.append(run)
                run = None
            previous = iso
        if run:
            found.append(run)
    found.sort(key=lambda item: (item["from"], item["member_id"]))
    for item in found:
        item["activities"] = sorted(item["activities"])
    return found
