"""Secrets presented as bearer tokens. The database stores a hash, never the secret itself."""

from __future__ import annotations

import hashlib
import secrets
from datetime import datetime, timezone

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.models.credential import ApiToken
from app.models.user import User

PAT = "pat"
ACCESS = "access"
REFRESH = "refresh"
SCOPE = "horizon"


def hash_secret(secret: str) -> str:
    return hashlib.sha256(secret.encode()).hexdigest()


def new_secret(prefix: str) -> str:
    return prefix + secrets.token_urlsafe(32)


def _expired(moment: datetime | None, now: datetime) -> bool:
    return moment is not None and moment <= now


def _allows(kind: str) -> bool:
    modes = settings.mcp_auth_modes
    if kind == PAT:
        return "token" in modes
    if kind == ACCESS:
        return "oauth" in modes
    return False


async def user_for_bearer(secret: str) -> User | None:
    """The account a bearer secret belongs to, or None when it must be rejected.

    A personal access token is rejected while token auth is off, and an OAuth access token
    while OAuth is off. Refresh tokens are never a bearer credential. The lookup uses its own
    session so recording the last use does not commit whatever the request is doing.
    """
    if not secret:
        return None
    from app.core.database import AsyncSessionLocal

    async with AsyncSessionLocal() as db:
        token = await _token(db, secret, (PAT, ACCESS))
        if token is None or not _allows(token.kind):
            return None
        user = await db.get(User, token.user_id)
        if user is None:
            return None
        token.last_used_at = datetime.now(timezone.utc)
        await db.commit()
        return user


async def _token(db: AsyncSession, secret: str, kinds: tuple[str, ...]) -> ApiToken | None:
    now = datetime.now(timezone.utc)
    stmt = select(ApiToken).where(ApiToken.secret_hash == hash_secret(secret), ApiToken.kind.in_(kinds))
    token = (await db.execute(stmt)).scalar_one_or_none()
    if token is None or _expired(token.expires_at, now):
        return None
    return token


async def load_bearer_row(db: AsyncSession, secret: str) -> tuple[ApiToken, User] | None:
    """The token row and its user, for the MCP verifier. Does not commit."""
    token = await _token(db, secret, (PAT, ACCESS))
    if token is None or not _allows(token.kind):
        return None
    user = await db.get(User, token.user_id)
    if user is None:
        return None
    token.last_used_at = datetime.now(timezone.utc)
    return token, user
