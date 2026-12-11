"""Personal access tokens. The secret is returned once, and only a hash is kept."""

import uuid
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Response, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import get_session_user
from app.core.config import settings
from app.core.credentials import PAT, hash_secret, new_secret
from app.core.database import get_db
from app.models.credential import ApiToken
from app.models.user import User
from app.schemas.token import TokenCreate, TokenCreated, TokenSummary

router = APIRouter()

SessionUser = Annotated[User, Depends(get_session_user)]
Db = Annotated[AsyncSession, Depends(get_db)]


def _require_tokens() -> None:
    if "token" not in settings.mcp_auth_modes:
        raise HTTPException(status_code=404, detail="Not found")


@router.get("", response_model=list[TokenSummary])
async def list_tokens(user: SessionUser, db: Db) -> list[ApiToken]:
    """Personal access tokens of the signed-in account. The secret is not among the fields."""
    _require_tokens()
    stmt = (
        select(ApiToken)
        .where(ApiToken.user_id == user.id, ApiToken.kind == PAT)
        .order_by(ApiToken.created_at.desc(), ApiToken.id)
    )
    return list((await db.execute(stmt)).scalars().all())


@router.post("", response_model=TokenCreated, status_code=201)
async def create_token(payload: TokenCreate, user: SessionUser, db: Db) -> TokenCreated:
    """Mints a token for this account. The `token` field is shown only in this response."""
    _require_tokens()
    secret = new_secret("hzn_")
    row = ApiToken(user_id=user.id, kind=PAT, name=payload.name, secret_hash=hash_secret(secret))
    db.add(row)
    await db.commit()
    await db.refresh(row)
    return TokenCreated(id=row.id, name=payload.name, token=secret, created_at=row.created_at)


@router.delete("/{token_id}", status_code=204)
async def revoke_token(token_id: uuid.UUID, user: SessionUser, db: Db) -> Response:
    """Forgets one personal access token of this account. Another account's token is not found."""
    _require_tokens()
    row = await db.get(ApiToken, token_id)
    if row is None or row.user_id != user.id or row.kind != PAT:
        raise HTTPException(status_code=404, detail="Token not found")
    await db.delete(row)
    await db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)
