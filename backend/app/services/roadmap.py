"""What an agent can read and change on a plan: assignments, and nothing else about the roadmap."""

from __future__ import annotations

import copy
import math
import uuid
from datetime import date

from sqlalchemy import exists, or_, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm.attributes import flag_modified

from app.core.config import settings
from app.models.plan import Plan
from app.models.plan_editor import PlanEditor
from app.models.user import User
from app.planning.assignments import (
    apply_member_month_share,
    apply_member_span_share,
    assign_pool,
    month_shape,
    overload_runs,
)
from app.planning.calendar import calendar_for
from app.services.plans import check_plan_data


class RoadmapError(Exception):
    """The agent asked for something the plan does not have, or named it ambiguously."""

    def __init__(self, message: str):
        super().__init__(message)
        self.message = message


def _editor_of(user: User):
    return exists().where(PlanEditor.plan_id == Plan.id, PlanEditor.user_id == user.id)


def _visible(user: User):
    return or_(Plan.owner_id == user.id, _editor_of(user))


def _role(plan: Plan, user: User) -> str:
    return "owner" if plan.owner_id == user.id else "editor"


async def list_plans(db: AsyncSession, user: User) -> list[dict]:
    stmt = select(Plan).where(_visible(user)).order_by(Plan.updated_at.desc(), Plan.id)
    plans = (await db.execute(stmt)).scalars().all()
    return [_plan_summary(plan, _role(plan, user)) for plan in plans]


async def describe(db: AsyncSession, user: User, plan_key: str) -> dict:
    plan, role = await _open(db, user, plan_key)
    return _roadmap(plan, role)


async def load_report(db: AsyncSession, user: User, plan_key: str, year: int | None) -> dict:
    plan, role = await _open(db, user, plan_key)
    document = plan.data if isinstance(plan.data, dict) else {}
    chosen = year if year is not None else document.get("selectedYear")
    if not isinstance(chosen, int) or isinstance(chosen, bool):
        raise RoadmapError("This plan has no selected year. Pass the year to read.")
    if chosen < 1970 or chosen > 2200:
        raise RoadmapError("year must be between 1970 and 2200.")
    return _load(plan, role, chosen)


async def allocate_pool(
    db: AsyncSession, user: User, plan_key: str, activity_key: str, pool_key: str, percent: float
) -> dict:
    """Assigns every employee of one pool to one activity, or clears them when percent is 0."""
    share = _percent(percent)

    def edit(document: dict) -> tuple[dict, dict]:
        activity = _activity(document, activity_key)
        pool = _named(_pools(document), pool_key, "pool")
        member_ids = [member["id"] for member in _members(pool) if member.get("id")]
        if share > 0 and not member_ids:
            raise RoadmapError(f"The pool {pool.get('name') or pool_key!r} has no employees.")
        activity["assignments"] = assign_pool(activity, member_ids, share)
        return document, _activity_view(document, activity)

    return await _write(db, user, plan_key, edit)


async def set_quota(
    db: AsyncSession,
    user: User,
    plan_key: str,
    activity_key: str,
    employee_key: str,
    percent: float,
    *,
    year: int | None = None,
    month: int | None = None,
    start: str | None = None,
    end: str | None = None,
) -> dict:
    """Sets one employee's quota on an activity for a month or an inclusive date span."""
    share = _percent(percent)
    by_month = year is not None or month is not None
    by_span = start is not None or end is not None
    if by_month == by_span:
        raise RoadmapError("Provide a month (year and month) or a start and end date, and not both.")
    if by_month and (year is None or month is None):
        raise RoadmapError("A month needs both a year and a month from 1 to 12.")
    if by_span and (not start or not end):
        raise RoadmapError("A date span needs both a start and an end, as YYYY-MM-DD.")

    def edit(document: dict) -> tuple[dict, dict]:
        activity = _activity(document, activity_key)
        employee = _named(_employees(document), employee_key, "employee")
        if not activity.get("start"):
            raise RoadmapError("That activity has no start date.")
        calendar = calendar_for(document)
        current = activity.get("assignments") or []
        if by_month:
            assert year is not None and month is not None
            if isinstance(year, bool) or not isinstance(year, int) or year < 1970 or year > 2200:
                raise RoadmapError("year must be between 1970 and 2200.")
            if isinstance(month, bool) or not isinstance(month, int) or not 1 <= month <= 12:
                raise RoadmapError("month must be a number from 1 to 12.")
            nxt = apply_member_month_share(activity, calendar, employee["id"], year, month - 1, share)
        else:
            assert start is not None and end is not None
            nxt = apply_member_span_share(activity, calendar, employee["id"], _date(start), _date(end), share)
        if nxt is current:
            raise RoadmapError("That span has no working day on this activity.")
        activity["assignments"] = nxt
        return document, _activity_view(document, activity)

    return await _write(db, user, plan_key, edit)


async def _open(db: AsyncSession, user: User, plan_key: str, *, lock: bool = False) -> tuple[Plan, str]:
    key = plan_key.strip()
    if not key:
        raise RoadmapError("Name the plan to view or edit.")
    plan_id = _uuid(key)
    if plan_id is not None:
        stmt = select(Plan).where(Plan.id == plan_id, _visible(user))
    else:
        stmt = select(Plan).where(Plan.name == key, _visible(user)).order_by(Plan.id)
    if lock:
        stmt = stmt.with_for_update()
    rows = (await db.execute(stmt)).scalars().all()
    if not rows:
        raise RoadmapError("No plan you can open matches that.")
    if len(rows) > 1:
        listed = ", ".join(f"{row.name} ({row.id})" for row in rows)
        raise RoadmapError(f"More than one plan is named {key!r}: {listed}.")
    plan = rows[0]
    return plan, _role(plan, user)


async def _write(db: AsyncSession, user: User, plan_key: str, edit) -> dict:
    plan, role = await _open(db, user, plan_key, lock=True)
    document = copy.deepcopy(plan.data if isinstance(plan.data, dict) else {})
    before = _assignment_shape(document)
    document, view = edit(document)
    if _assignment_shape(document) == before:
        return {"plan_id": str(plan.id), "plan": plan.name, "role": role, "revision": plan.revision, **view}
    check_plan_data(document, settings.PLAN_MAX_BYTES)
    plan.data = document
    flag_modified(plan, "data")
    plan.revision += 1
    await db.commit()
    await db.refresh(plan)
    return {"plan_id": str(plan.id), "plan": plan.name, "role": role, "revision": plan.revision, **view}


def _plan_summary(plan: Plan, role: str) -> dict:
    data = plan.data if isinstance(plan.data, dict) else {}
    year = data.get("selectedYear")
    return {
        "id": str(plan.id),
        "name": plan.name,
        "role": role,
        "revision": plan.revision,
        "year": year if isinstance(year, int) and not isinstance(year, bool) else None,
        "activity_count": len(data["activities"]) if isinstance(data.get("activities"), list) else 0,
        "employee_count": len(_employees(data)),
    }


def _roadmap(plan: Plan, role: str) -> dict:
    document = plan.data if isinstance(plan.data, dict) else {}
    summary = _plan_summary(plan, role)
    summary["pools"] = [_pool_view(pool) for pool in _pools(document)]
    projects = _projects(document)
    summary["projects"] = [{"id": project.get("id"), "name": project.get("name")} for project in projects]
    by_project = {project.get("id"): project.get("name") for project in projects}
    activities = _activities(document)
    by_activity = {activity.get("id"): activity.get("name") for activity in activities}
    summary["activities"] = [
        _activity_view(document, activity, by_project, by_activity) for activity in activities
    ]
    return summary


def _load(plan: Plan, role: str, year: int) -> dict:
    document = plan.data if isinstance(plan.data, dict) else {}
    calendar = calendar_for(document)
    activities = _activities(document)
    employees = _employees(document)
    shapes = {employee["id"]: month_shape(activities, calendar, employee["id"], year) for employee in employees}
    over = overload_runs(activities, calendar, employees, year)
    names = {employee["id"]: employee.get("name") for employee in employees}
    pools = {employee["id"]: employee.get("pool") for employee in employees}
    return {
        "plan_id": str(plan.id),
        "plan": plan.name,
        "role": role,
        "year": year,
        "note": (
            "Quotas are the nominal share of each person's own day, summed across activities. "
            "An open-ended assignment stays committed through the year. Absences are listed on the "
            "employee and do not reduce this quota. A stretch over 100% is more than one full day."
        ),
        "employees": [
            _employee_load(employee, shapes[employee["id"]], year) for employee in employees
        ],
        "overloads": [
            {
                "employee_id": item["member_id"],
                "employee": names.get(item["member_id"]),
                "pool": pools.get(item["member_id"]),
                "from": item["from"],
                "to": item["to"],
                "peak_percent": _percent_of(item["peak"]),
                "activities": item["activities"],
            }
            for item in over
        ],
    }


def _employee_load(employee: dict, shape: list, year: int) -> dict:
    months = []
    for index, month in enumerate(shape):
        if month is None:
            continue
        entry = {
            "month": f"{year}-{index + 1:02d}",
            "min_percent": _percent_of(month["min"]),
            "max_percent": _percent_of(month["max"]),
            "avg_percent": _percent_of(month["avg"]),
        }
        if abs(month["min"] - month["max"]) > 1e-6:
            entry["runs"] = [
                {"from": run["from"], "to": run["to"], "percent": _percent_of(run["share"])} for run in month["runs"]
            ]
        months.append(entry)
    return {
        "id": employee["id"],
        "name": employee.get("name"),
        "pool": employee.get("pool"),
        "hours_per_day": employee.get("hours_per_day"),
        "absences": employee.get("absences") or [],
        "months": months,
    }


def _activity_view(
    document: dict,
    activity: dict,
    projects: dict | None = None,
    names: dict | None = None,
) -> dict:
    projects = projects if projects is not None else {item.get("id"): item.get("name") for item in _projects(document)}
    names = names if names is not None else {item.get("id"): item.get("name") for item in _activities(document)}
    employees = {item["id"]: item for item in _employees(document)}
    parent = activity.get("parentId")
    estimate = activity.get("estimate") if isinstance(activity.get("estimate"), dict) else {}
    pools = {pool.get("id"): pool.get("name") for pool in _pools(document)}
    return {
        "id": activity.get("id"),
        "name": activity.get("name"),
        "project_id": activity.get("laneId"),
        "project": projects.get(activity.get("laneId")),
        "parent_id": parent,
        "parent": names.get(parent) if parent else None,
        "mode": activity.get("mode"),
        "start": activity.get("start"),
        "end": activity.get("end"),
        "estimates": [
            {"pool_id": pool_id, "pool": pools.get(pool_id), "hours": hours} for pool_id, hours in estimate.items()
        ],
        "assignments": [_assignment_view(item, employees) for item in activity.get("assignments") or []],
    }


def _assignment_view(assignment: dict, employees: dict) -> dict:
    employee = employees.get(assignment.get("memberId")) or {}
    return {
        "employee_id": assignment.get("memberId"),
        "employee": employee.get("name"),
        "pool": employee.get("pool"),
        "percent": _percent_of(assignment.get("share") or 0),
        "from": assignment.get("from"),
        "to": assignment.get("to"),
    }


def _pool_view(pool: dict) -> dict:
    return {
        "id": pool.get("id"),
        "name": pool.get("name"),
        "role": pool.get("role"),
        "employees": [
            {
                "id": member.get("id"),
                "name": member.get("name"),
                "hours_per_day": member.get("hoursPerDay"),
                "absences": [
                    {"kind": absence.get("kind"), "from": absence.get("from"), "to": absence.get("to")}
                    for absence in member.get("absences") or []
                    if isinstance(absence, dict)
                ],
            }
            for member in _members(pool)
        ],
    }


def _pools(document: dict) -> list[dict]:
    pools = document.get("pools")
    return [pool for pool in pools if isinstance(pool, dict)] if isinstance(pools, list) else []


def _projects(document: dict) -> list[dict]:
    lanes = document.get("swimlanes")
    return [lane for lane in lanes if isinstance(lane, dict)] if isinstance(lanes, list) else []


def _activities(document: dict) -> list[dict]:
    activities = document.get("activities")
    return [activity for activity in activities if isinstance(activity, dict)] if isinstance(activities, list) else []


def _members(pool: dict) -> list[dict]:
    members = pool.get("members")
    return [member for member in members if isinstance(member, dict)] if isinstance(members, list) else []


def _employees(document: dict) -> list[dict]:
    people = []
    for pool in _pools(document):
        for member in _members(pool):
            if not member.get("id"):
                continue
            people.append(
                {
                    "id": member["id"],
                    "name": member.get("name"),
                    "pool": pool.get("name"),
                    "pool_id": pool.get("id"),
                    "hours_per_day": member.get("hoursPerDay"),
                    "absences": [
                        {"kind": absence.get("kind"), "from": absence.get("from"), "to": absence.get("to")}
                        for absence in member.get("absences") or []
                        if isinstance(absence, dict)
                    ],
                }
            )
    return people


def _activity(document: dict, key: str) -> dict:
    return _named(_activities(document), key, "activity")


def _named(items: list[dict], key: str, label: str) -> dict:
    query = key.strip()
    if not query:
        raise RoadmapError(f"Name the {label}.")
    by_id = [item for item in items if item.get("id") == query]
    if len(by_id) == 1:
        return by_id[0]
    named = [item for item in items if str(item.get("name") or "").strip() == query]
    if len(named) == 1:
        return named[0]
    if not named and not by_id:
        raise RoadmapError(f"No {label} matches {query!r}.")
    shown = ", ".join(f"{item.get('name')} ({item.get('id')})" for item in (named or by_id))
    raise RoadmapError(f"More than one {label} matches {query!r}: {shown}.")


def _assignment_shape(document: dict) -> list:
    return [
        [
            (item.get("memberId"), item.get("share"), item.get("from"), item.get("to"))
            for item in activity.get("assignments") or []
        ]
        for activity in _activities(document)
    ]


def _percent(percent: float) -> float:
    if isinstance(percent, bool) or not isinstance(percent, (int, float)) or not math.isfinite(percent):
        raise RoadmapError("percent must be a number.")
    if percent <= 0:
        return 0.0
    return percent / 100


def _percent_of(share: float) -> float:
    return round(float(share) * 100, 2)


def _date(value: str) -> str:
    if not isinstance(value, str):
        raise RoadmapError("Dates are YYYY-MM-DD.")
    try:
        return date.fromisoformat(value).isoformat()
    except ValueError:
        raise RoadmapError("Dates are YYYY-MM-DD.") from None


def _uuid(value: str) -> uuid.UUID | None:
    try:
        return uuid.UUID(value)
    except ValueError:
        return None
