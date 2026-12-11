"""Sign-in: the providers on offer, login redirects and callbacks, the current user, and sign-out.

A visitor is sent to /auth/login/<provider>, the provider redirects back to the callback path, the
backend exchanges the code, upserts the user and starts the session in a signed HttpOnly cookie.

In development, /auth/login/dev, /auth/login/random and /auth/login/as/<user> start a session without a
provider.
"""

import logging
import uuid
from collections.abc import Awaitable, Callable

from authlib.common.errors import AuthlibBaseError
from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import RedirectResponse
from httpx2 import HTTPError
from sqlalchemy import or_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.responses import Response

from app.core.auth import get_current_user
from app.core.config import settings
from app.core.database import get_db
from app.core.oauth import oauth
from app.mcp.return_to import consent_return
from app.models.user import User
from app.schemas.user import UserResponse

logger = logging.getLogger(__name__)
router = APIRouter()

PROVIDERS = ("oidc", "yandex", "google")
# Settings naming each provider's callback path, relative to BASE_URL.
_CALLBACK_PATH_SETTINGS = {
    "oidc": "OIDC_CALLBACK_PATH",
    "yandex": "YANDEX_CALLBACK_PATH",
    "google": "GOOGLE_CALLBACK_PATH",
}
# Sign-ins that need no provider, listed like providers while settings.dev_login_enabled is on.
# "dev" is one fixed user; "random" is a new one on every visit.
DEV_PROVIDERS = ("dev", "random")
DEV_USER_SUB = "dev"

# Provider-scoped subject, display name and email of a signed-in visitor.
Identity = tuple[str, str | None, str | None]


def _verified_email(userinfo: dict) -> str | None:
    """The provider's email, only when that provider says the account owns it.

    email_verified is optional in OIDC, so a missing claim is unverified, the same as a false one.
    """
    email = userinfo.get("email")
    if userinfo.get("email_verified") is True and email:
        return email
    return None


def _require(provider: str) -> None:
    if provider not in settings.enabled_providers():
        raise HTTPException(status_code=404, detail="Not found")


async def _oidc_identity(request: Request) -> Identity:
    token = await oauth.oidc.authorize_access_token(request)
    userinfo = token.get("userinfo") or await oauth.oidc.userinfo(token=token)
    return userinfo["sub"], userinfo.get("name"), _verified_email(userinfo)


async def _yandex_identity(request: Request) -> Identity:
    token = await oauth.yandex.authorize_access_token(request)
    # Yandex documents the "OAuth" authorization scheme rather than "Bearer", so the header is sent by hand.
    resp = await oauth.yandex.get(
        "info",
        params={"format": "json"},
        headers={"Authorization": f"OAuth {token['access_token']}"},
        withhold_token=True,
    )
    resp.raise_for_status()
    info = resp.json()
    name = info.get("real_name") or info.get("display_name") or info.get("login")
    # The prefix keeps Yandex ids from colliding with other providers' subjects.
    # Yandex Login has no email_verified claim. default_email is an address already on the
    # account, and Yandex confirms an address before attaching it, so it is stored as given.
    return f"yandex:{info['id']}", name, info.get("default_email")


async def _google_identity(request: Request) -> Identity:
    token = await oauth.google.authorize_access_token(request)
    userinfo = token.get("userinfo") or await oauth.google.userinfo(token=token)
    return f"google:{userinfo['sub']}", userinfo.get("name"), _verified_email(userinfo)


_EXCHANGES: dict[str, Callable[[Request], Awaitable[Identity]]] = {
    "oidc": _oidc_identity,
    "yandex": _yandex_identity,
    "google": _google_identity,
}


async def _upsert_user(db: AsyncSession, sub: str, name: str | None, email: str | None) -> User:
    result = await db.execute(select(User).where(User.sub == sub))
    user = result.scalar_one_or_none()
    if user is not None:
        user.name = name
        user.email = email
        return user

    user = User(sub=sub, name=name, email=email)
    db.add(user)
    try:
        await db.flush()
    except IntegrityError:
        # Two first sign-ins of one person raced for the same row; keep the one that got there first.
        await db.rollback()
        result = await db.execute(select(User).where(User.sub == sub))
        user = result.scalar_one_or_none()
        assert user is not None
    return user


async def _sign_in(
    request: Request,
    db: AsyncSession,
    exchange: Callable[[], Awaitable[Identity]],
) -> Response:
    """Runs a provider callback and starts the session. A failed exchange sends the visitor back to the
    landing page with ?login=failed, which the page explains."""
    try:
        sub, name, email = await exchange()
    except (AuthlibBaseError, HTTPError, KeyError, TypeError, ValueError) as exc:
        logger.warning("Sign-in failed: %s: %s", type(exc).__name__, exc)
        return RedirectResponse(settings.callback_url("/?login=failed"), status_code=303)

    user = await _upsert_user(db, sub, name, email)
    return await _start_session(request, db, user, home=settings.callback_url(""))


@router.get("/api/auth/providers")
async def providers() -> dict[str, list[str]]:
    """Sign-in buttons to show. "dev" and "random" come last, and only while the development sign-ins are on."""
    names = settings.enabled_providers()
    if settings.dev_login_enabled:
        names = [*names, *DEV_PROVIDERS]
    return {"providers": names}


def _require_dev_login() -> None:
    if not settings.dev_login_enabled:
        raise HTTPException(status_code=404, detail="Not found")


async def _start_session(request: Request, db: AsyncSession, user: User, home: str = "/") -> Response:
    """Puts `user` in the session and sends the visitor on. A consent page waiting in the session is
    resumed; otherwise the landing page lists their plans. The usual address is relative, so these
    sign-ins also work behind the Vite dev server, whatever BASE_URL says."""
    resume = consent_return(request.session.get("oauth_next"))
    request.session.clear()
    request.session["user_id"] = str(user.id)
    await db.commit()
    return RedirectResponse(resume or home, status_code=303)


# These two addresses are fixed, so their routes come before /auth/login/{provider}, which would take them.
@router.get("/auth/login/dev")
async def dev_login(request: Request, db: AsyncSession = Depends(get_db)) -> Response:
    """Signs in as one fixed development user. Answers 404 unless the development sign-ins are on."""
    _require_dev_login()
    user = await _upsert_user(db, DEV_USER_SUB, "Dev user", "dev@horizon.local")
    return await _start_session(request, db, user)


@router.get("/auth/login/random")
async def random_login(request: Request, db: AsyncSession = Depends(get_db)) -> Response:
    """Signs in as a user made for this visit, to see the app as someone with no plans."""
    _require_dev_login()
    token = uuid.uuid4().hex[:12]
    user = await _upsert_user(db, f"random-{token}", f"Random user {token}", f"random-{token}@horizon.local")
    return await _start_session(request, db, user)


@router.get("/auth/login/as/{handle}")
async def login_as(handle: str, request: Request, db: AsyncSession = Depends(get_db)) -> Response:
    """Signs in as an existing user, named by their email or id. Answers 404 unless the development sign-ins
    are on, and for a user there is not."""
    _require_dev_login()
    matches = [User.email == handle]
    try:
        matches.append(User.id == uuid.UUID(handle))
    except ValueError:
        pass  # not an id, so only the email has to match
    user = (await db.execute(select(User).where(or_(*matches)))).scalars().first()
    if user is None:
        raise HTTPException(status_code=404, detail="Not found")
    return await _start_session(request, db, user)


@router.get("/auth/login/{provider}")
async def login(provider: str, request: Request) -> Response:
    _require(provider)
    callback_path = getattr(settings, _CALLBACK_PATH_SETTINGS[provider])
    client = getattr(oauth, provider)
    return await client.authorize_redirect(request, settings.callback_url(callback_path))


def _callback(provider: str) -> Callable:
    async def signin(request: Request, db: AsyncSession = Depends(get_db)) -> Response:
        _require(provider)
        return await _sign_in(request, db, lambda: _EXCHANGES[provider](request))

    return signin


for _provider in PROVIDERS:
    router.add_api_route(
        getattr(settings, _CALLBACK_PATH_SETTINGS[_provider]),
        _callback(_provider),
        methods=["GET"],
        include_in_schema=False,
        name=f"signin_{_provider}",
    )


@router.get("/api/auth/me", response_model=UserResponse)
async def me(current_user: User = Depends(get_current_user)) -> User:
    return current_user


@router.post("/api/auth/logout")
async def logout(request: Request) -> dict[str, str]:
    request.session.clear()
    return {"status": "ok"}
