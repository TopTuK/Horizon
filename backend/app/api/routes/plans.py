"""Plans. A plan is visible to its owner and to the accounts the owner has invited; anyone else gets 404."""

import uuid
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Response, status
from fastapi.responses import JSONResponse
from sqlalchemy import exists, func, or_, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import get_current_user
from app.core.config import settings
from app.core.database import get_db
from app.models.plan import Plan
from app.models.plan_editor import PlanEditor
from app.models.user import User
from app.schemas.plan import (
    PlanContentUpdate,
    PlanCreate,
    PlanEditorInvite,
    PlanEditors,
    PlanOut,
    PlanPerson,
    PlanRename,
    PlanRole,
    PlanSummary,
)
from app.services.plans import check_plan_data, to_out, to_summary

router = APIRouter()

CurrentUser = Annotated[User, Depends(get_current_user)]
Db = Annotated[AsyncSession, Depends(get_db)]


def _person(user: User) -> PlanPerson:
    return PlanPerson(id=user.id, name=user.name, email=user.email)


async def _accessible_plan(
    db: AsyncSession, user: User, plan_id: uuid.UUID, *, lock: bool = False
) -> tuple[Plan, PlanRole]:
    """The plan, when this account owns it or was invited to edit it. Anyone else gets 404."""
    is_editor = exists().where(PlanEditor.plan_id == Plan.id, PlanEditor.user_id == user.id)
    stmt = select(Plan).where(Plan.id == plan_id, or_(Plan.owner_id == user.id, is_editor))
    if lock:
        stmt = stmt.with_for_update()
    plan = (await db.execute(stmt)).scalar_one_or_none()
    if plan is None:
        raise HTTPException(status_code=404, detail="Plan not found")
    role: PlanRole = "owner" if plan.owner_id == user.id else "editor"
    return plan, role


async def _owner_plan(db: AsyncSession, user: User, plan_id: uuid.UUID, detail: str) -> Plan:
    plan, role = await _accessible_plan(db, user, plan_id)
    if role != "owner":
        raise HTTPException(status_code=403, detail=detail)
    return plan


@router.get("", response_model=list[PlanSummary])
async def list_plans(user: CurrentUser, db: Db) -> list[PlanSummary]:
    """Plans this account owns or was invited to edit, most recently changed first."""
    is_editor = exists().where(PlanEditor.plan_id == Plan.id, PlanEditor.user_id == user.id)
    stmt = (
        select(Plan)
        .where(or_(Plan.owner_id == user.id, is_editor))
        .order_by(Plan.updated_at.desc(), Plan.id)
    )
    plans = (await db.execute(stmt)).scalars().all()
    return [to_summary(plan, "owner" if plan.owner_id == user.id else "editor") for plan in plans]


@router.post("", response_model=PlanOut, status_code=201)
async def create_plan(payload: PlanCreate, user: CurrentUser, db: Db) -> PlanOut:
    check_plan_data(payload.data, settings.PLAN_MAX_BYTES)
    plan = Plan(owner_id=user.id, name=payload.name, data=payload.data)
    db.add(plan)
    await db.commit()
    await db.refresh(plan)
    return to_out(plan, "owner")


@router.get("/{plan_id}/editors", response_model=PlanEditors)
async def list_editors(plan_id: uuid.UUID, user: CurrentUser, db: Db) -> PlanEditors:
    """Who owns the plan and who else can edit it. Hidden from anyone without the plan."""
    plan, _role = await _accessible_plan(db, user, plan_id)
    owner = await db.get(User, plan.owner_id)
    if owner is None:
        raise HTTPException(status_code=404, detail="Plan not found")
    stmt = (
        select(User)
        .join(PlanEditor, PlanEditor.user_id == User.id)
        .where(PlanEditor.plan_id == plan.id)
        .order_by(User.name, User.email, User.id)
    )
    editors = (await db.execute(stmt)).scalars().all()
    return PlanEditors(owner=_person(owner), editors=[_person(editor) for editor in editors])


@router.post("/{plan_id}/editors", response_model=PlanPerson, status_code=201)
async def invite_editor(plan_id: uuid.UUID, payload: PlanEditorInvite, user: CurrentUser, db: Db) -> PlanPerson:
    """Invites the single existing account with this email. Only the owner may invite."""
    plan = await _owner_plan(db, user, plan_id, "Only the owner can change who this plan is shared with.")
    email = payload.email.lower()
    matches = (await db.execute(select(User).where(func.lower(User.email) == email))).scalars().all()
    if not matches:
        raise HTTPException(status_code=404, detail="No account uses that email.")
    if len(matches) > 1:
        raise HTTPException(status_code=409, detail="That email belongs to more than one account.")
    invited = matches[0]
    if invited.id == plan.owner_id:
        raise HTTPException(status_code=409, detail="You already own this plan.")
    already = await db.scalar(
        select(PlanEditor.plan_id).where(PlanEditor.plan_id == plan.id, PlanEditor.user_id == invited.id)
    )
    if already is not None:
        raise HTTPException(status_code=409, detail="That person already has this plan.")
    db.add(PlanEditor(plan_id=plan.id, user_id=invited.id))
    try:
        await db.commit()
    except IntegrityError:
        await db.rollback()
        raise HTTPException(status_code=409, detail="That person already has this plan.") from None
    return _person(invited)


@router.delete("/{plan_id}/editors/{user_id}", status_code=204)
async def remove_editor(plan_id: uuid.UUID, user_id: uuid.UUID, user: CurrentUser, db: Db) -> Response:
    """The owner removes an editor, or an editor removes themselves."""
    plan, role = await _accessible_plan(db, user, plan_id)
    if user_id != user.id and role != "owner":
        raise HTTPException(status_code=403, detail="Only the owner can change who this plan is shared with.")
    membership = (
        await db.execute(select(PlanEditor).where(PlanEditor.plan_id == plan.id, PlanEditor.user_id == user_id))
    ).scalar_one_or_none()
    if membership is None:
        raise HTTPException(status_code=404, detail="That person does not have this plan.")
    await db.delete(membership)
    await db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.get("/{plan_id}", response_model=PlanOut)
async def get_plan(plan_id: uuid.UUID, user: CurrentUser, db: Db) -> PlanOut:
    plan, role = await _accessible_plan(db, user, plan_id)
    return to_out(plan, role)


@router.put("/{plan_id}", response_model=PlanSummary)
async def save_plan(plan_id: uuid.UUID, payload: PlanContentUpdate, user: CurrentUser, db: Db):
    """Replaces the document. The row lock keeps two saves of one revision from both passing the check."""
    plan, role = await _accessible_plan(db, user, plan_id, lock=True)
    check_plan_data(payload.data, settings.PLAN_MAX_BYTES)
    if plan.revision != payload.revision:
        # Read before the rollback, which expires the row.
        current_revision = plan.revision
        await db.rollback()
        return JSONResponse(
            status_code=409,
            content={
                "detail": "The plan was changed elsewhere since it was loaded.",
                "current_revision": current_revision,
            },
        )

    plan.data = payload.data
    plan.revision += 1
    await db.commit()
    await db.refresh(plan)
    return to_summary(plan, role)


@router.patch("/{plan_id}", response_model=PlanSummary)
async def rename_plan(plan_id: uuid.UUID, payload: PlanRename, user: CurrentUser, db: Db) -> PlanSummary:
    plan, role = await _accessible_plan(db, user, plan_id)
    # Renaming is not an edit of the plan, so updated_at keeps its value.
    await db.execute(update(Plan).where(Plan.id == plan.id).values(name=payload.name, updated_at=Plan.updated_at))
    await db.commit()
    await db.refresh(plan)
    return to_summary(plan, role)


@router.delete("/{plan_id}", status_code=204)
async def delete_plan(plan_id: uuid.UUID, user: CurrentUser, db: Db) -> Response:
    plan = await _owner_plan(db, user, plan_id, "Only the owner can delete this plan.")
    await db.delete(plan)
    await db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)
