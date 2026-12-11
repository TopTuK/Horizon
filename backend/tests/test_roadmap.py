"""Assignment edits an agent is allowed to make. Activities themselves stay as they were."""

import pytest

from app.models.plan_editor import PlanEditor
from app.services.roadmap import RoadmapError, allocate_pool, describe, list_plans, load_report, set_quota
from tests.conftest import insert_plan, plan_document


def roadmap():
    return plan_document(
        version=5,
        selectedYear=2026,
        swimlanes=[{"id": "l1", "name": "Platform"}],
        pools=[
            {
                "id": "dev",
                "name": "Developer Pool",
                "role": "Developer",
                "members": [
                    {"id": "m1", "name": "Ada", "hoursPerDay": 6, "absences": []},
                    {"id": "m2", "name": "Bea", "hoursPerDay": 6, "absences": []},
                ],
            },
            {
                "id": "test",
                "name": "Testing Pool",
                "role": "Tester",
                "members": [{"id": "t1", "name": "Cy", "hoursPerDay": 6, "absences": []}],
            },
        ],
        activities=[
            {
                "id": "a1",
                "laneId": "l1",
                "name": "Build",
                "mode": "fixed",
                "start": "2026-01-01",
                "end": "2026-03-31",
                "estimate": {"dev": 480},
                "assignments": [
                    {"id": "s1", "memberId": "m1", "share": 1, "from": None, "to": None},
                    {"id": "s2", "memberId": "t1", "share": 1, "from": None, "to": None},
                ],
            },
            {
                "id": "a2",
                "laneId": "l1",
                "name": "Build",
                "mode": "estimate",
                "start": "2026-04-01",
                "end": None,
                "estimate": {"dev": 80},
                "assignments": [],
            },
        ],
    )


async def test_a_named_plan_lists_its_pools_projects_and_assignments(db_session, user):
    plan = await insert_plan(db_session, user, "Roadmap", roadmap())

    listed = await list_plans(db_session, user)
    body = await describe(db_session, user, "Roadmap")

    assert listed[0]["id"] == str(plan.id)
    assert listed[0]["employee_count"] == 3
    assert body["projects"] == [{"id": "l1", "name": "Platform"}]
    assert [pool["name"] for pool in body["pools"]] == ["Developer Pool", "Testing Pool"]
    build = next(item for item in body["activities"] if item["id"] == "a1")
    assert build["name"] == "Build"
    assert build["start"] == "2026-01-01"
    assert {(row["employee"], row["percent"]) for row in build["assignments"]} == {("Ada", 100), ("Cy", 100)}


async def test_assigning_a_pool_replaces_only_that_pool_and_leaves_the_activity(db_session, user):
    plan = await insert_plan(db_session, user, "Roadmap", roadmap())

    await allocate_pool(db_session, user, str(plan.id), "a1", "Developer Pool", 50)
    await db_session.refresh(plan)
    build = next(item for item in plan.data["activities"] if item["id"] == "a1")
    other = next(item for item in plan.data["activities"] if item["id"] == "a2")

    assert build["name"] == "Build"
    assert build["start"] == "2026-01-01"
    assert build["end"] == "2026-03-31"
    assert build["mode"] == "fixed"
    assert build["estimate"] == {"dev": 480}
    assert {(item["memberId"], item["share"], item["from"], item["to"]) for item in build["assignments"]} == {
        ("m1", 0.5, None, None),
        ("m2", 0.5, None, None),
        ("t1", 1, None, None),
    }
    assert other["assignments"] == []
    assert plan.revision == 2


async def test_a_month_quota_changes_one_person_and_zero_clears_the_pool(db_session, user):
    plan = await insert_plan(db_session, user, "Roadmap", roadmap())

    await set_quota(db_session, user, "Roadmap", "a1", "Ada", 25, year=2026, month=2)
    await db_session.refresh(plan)
    build = next(item for item in plan.data["activities"] if item["id"] == "a1")
    ada = [item for item in build["assignments"] if item["memberId"] == "m1"]

    assert any(item["share"] == 0.25 and item["from"] == "2026-02-02" for item in ada)
    assert any(item["memberId"] == "t1" for item in build["assignments"])

    await allocate_pool(db_session, user, "Roadmap", "a1", "dev", 0)
    await db_session.refresh(plan)
    build = next(item for item in plan.data["activities"] if item["id"] == "a1")
    assert [item["memberId"] for item in build["assignments"]] == ["t1"]


async def test_overlapping_full_days_are_reported_as_an_overload(db_session, user):
    document = roadmap()
    document["activities"][0]["assignments"] = [
        {"id": "s1", "memberId": "m1", "share": 1, "from": None, "to": None},
        {"id": "s3", "memberId": "m1", "share": 1, "from": None, "to": None},
    ]
    await insert_plan(db_session, user, "Roadmap", document)

    report = await load_report(db_session, user, "Roadmap", None)

    assert report["year"] == 2026
    assert report["overloads"]
    assert report["overloads"][0]["employee"] == "Ada"
    assert report["overloads"][0]["peak_percent"] == 200
    assert report["overloads"][0]["activities"] == ["Build"]


async def test_a_shared_name_changes_nothing_and_another_account_cannot_see_the_plan(db_session, user, other_user):
    plan = await insert_plan(db_session, user, "Roadmap", roadmap())

    with pytest.raises(RoadmapError, match="More than one activity"):
        await allocate_pool(db_session, user, "Roadmap", "Build", "Developer Pool", 100)
    assert plan.revision == 1

    with pytest.raises(RoadmapError, match="No plan"):
        await describe(db_session, other_user, str(plan.id))


async def test_an_invited_editor_can_change_assignments(db_session, user, other_user):
    plan = await insert_plan(db_session, user, "Roadmap", roadmap())
    db_session.add(PlanEditor(plan_id=plan.id, user_id=other_user.id))
    await db_session.commit()

    result = await allocate_pool(db_session, other_user, "Roadmap", "a1", "Testing Pool", 50)

    assert result["revision"] == 2
    assert result["role"] == "editor"
