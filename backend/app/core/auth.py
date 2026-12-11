import uuid

from fastapi import Depends, HTTPException, Request
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.credentials import user_for_bearer
from app.core.database import get_db
from app.models.user import User


def _bearer(request: Request) -> str | None:
    header = request.headers.get("authorization")
    if not header:
        return None
    scheme, _, secret = header.partition(" ")
    if scheme.lower() != "bearer" or not secret.strip():
        return ""
    return secret.strip()


async def _session_user(request: Request, db: AsyncSession) -> User:
    user_id = request.session.get("user_id")
    if not user_id:
        raise HTTPException(status_code=401, detail="Not authenticated")
    try:
        parsed = uuid.UUID(str(user_id))
    except ValueError:
        request.session.clear()
        raise HTTPException(status_code=401, detail="Not authenticated") from None
    user = await db.get(User, parsed)
    if not user:
        request.session.clear()
        raise HTTPException(status_code=401, detail="Not authenticated")
    return user


async def get_session_user(request: Request, db: AsyncSession = Depends(get_db)) -> User:
    """The account in the session cookie. A bearer token is not a session, so it cannot mint tokens."""
    return await _session_user(request, db)


async def get_current_user(request: Request, db: AsyncSession = Depends(get_db)) -> User:
    """The account of this request: a bearer token when one is sent, otherwise the session cookie.

    An invalid bearer token is rejected even if a session cookie is also present.
    """
    secret = _bearer(request)
    if secret is not None:
        user = await user_for_bearer(secret)
        if user is None:
            raise HTTPException(status_code=401, detail="Not authenticated")
        return user
    return await _session_user(request, db)
