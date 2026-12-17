"""The page where a signed-in account lets an agent edit their roadmaps."""

from __future__ import annotations

import html
import uuid
from datetime import datetime, timezone
from urllib.parse import quote

from fastapi import APIRouter, Depends, HTTPException, Request
from starlette.responses import HTMLResponse, RedirectResponse, Response
from mcp.server.auth.provider import construct_redirect_uri
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.core.credentials import hash_secret, new_secret
from app.core.database import get_db
from app.mcp.provider import CODE_TTL
from app.mcp.urls import issuer, origin
from app.models.credential import OAuthClient, OAuthCode, OAuthRequest
from app.models.user import User

router = APIRouter()

_PROVIDERS = {"oidc": "Organization account", "yandex": "Yandex", "google": "Google"}


def _page(title: str, body: str, status_code: int = 200) -> HTMLResponse:
    document = f"""<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>{html.escape(title)}</title>
<style>
  body {{ margin: 0; font: 16px/1.5 system-ui, sans-serif; background: #18181b; color: #f4f4f5; }}
  main {{ max-width: 32rem; margin: 4rem auto; padding: 0 1.25rem; }}
  h1 {{ font-size: 1.4rem; font-weight: 600; }}
  p, li {{ color: #d4d4d8; }}
  form {{ display: flex; gap: 0.75rem; margin-top: 1.5rem; }}
  button, .link {{
    border: 0; border-radius: 0.5rem; padding: 0.55rem 0.9rem; font: inherit; cursor: pointer;
    background: #3f3f46; color: inherit; text-decoration: none;
  }}
  button.yes {{ background: #4f46e5; }}
  input {{ width: 100%; box-sizing: border-box; padding: 0.5rem 0.7rem; border-radius: 0.5rem;
    border: 1px solid #3f3f46; background: #09090b; color: inherit; }}
</style>
</head>
<body><main>
<h1>{html.escape(title)}</h1>
{body}
</main></body>
</html>"""
    return HTMLResponse(document, status_code=status_code)


async def _user(request: Request, db: AsyncSession) -> User | None:
    raw = request.session.get("user_id")
    if not raw:
        return None
    try:
        parsed = uuid.UUID(str(raw))
    except ValueError:
        return None
    return await db.get(User, parsed)


async def _pending(db: AsyncSession, txn: uuid.UUID) -> OAuthRequest | None:
    row = await db.get(OAuthRequest, txn)
    if row is None or row.expires_at <= datetime.now(timezone.utc):
        return None
    return row


@router.get("/oauth/login", response_class=HTMLResponse)
async def login(request: Request, txn: uuid.UUID | None = None) -> HTMLResponse:
    """Where to sign in before approving an agent. Remembers the consent page in the session."""
    if txn is not None:
        request.session["oauth_next"] = f"/oauth/consent?txn={txn}"
    items = []
    for name in settings.enabled_providers():
        label = _PROVIDERS.get(name, name)
        items.append(f'<li><a class="link" href="/auth/login/{html.escape(name)}">{html.escape(label)}</a></li>')
    if settings.dev_login_enabled:
        items.append('<li><a class="link" href="/auth/login/dev">Development account</a></li>')
        items.append(
            "<li><form method=\"get\" action=\"/oauth/login/as\">"
            "<input name=\"email\" type=\"email\" required placeholder=\"Email of an existing account\">"
            "<button type=\"submit\">Sign in as this account</button></form></li>"
        )
    listing = "<ul>" + "".join(items) + "</ul>" if items else "<p>No sign-in is configured on this server.</p>"
    return _page("Sign in to Horizon", f"<p>Sign in as the account the agent should use.</p>{listing}")


@router.get("/oauth/login/as")
async def login_as(email: str) -> RedirectResponse:
    """Development sign-in as an existing account, then back to the consent page."""
    if not settings.dev_login_enabled:
        raise HTTPException(status_code=404, detail="Not found")
    return RedirectResponse(f"/auth/login/as/{quote(email, safe='')}", status_code=303)


@router.get("/oauth/consent")
async def consent(txn: uuid.UUID, request: Request, db: AsyncSession = Depends(get_db)) -> Response:
    pending = await _pending(db, txn)
    if pending is None:
        return _page(
            "Request expired",
            "<p>This sign-in request has expired. Start it again from the agent.</p>",
            status_code=400,
        )
    user = await _user(request, db)
    if user is None:
        request.session["oauth_next"] = f"/oauth/consent?txn={txn}"
        return RedirectResponse(f"/oauth/login?txn={txn}", status_code=303)
    client = await db.get(OAuthClient, pending.client_id)
    who = html.escape(user.name or user.email or "this account")
    app_name = html.escape((client.client_name if client else None) or "An application")
    body = (
        f"<p>{app_name} is asking to view roadmaps and change employee assignments as {who}.</p>"
        f"<form method=\"post\" action=\"/oauth/consent\">"
        f"<input type=\"hidden\" name=\"txn\" value=\"{txn}\">"
        f"<button class=\"yes\" name=\"decision\" value=\"approve\">Allow</button>"
        f"<button name=\"decision\" value=\"deny\">Deny</button>"
        f"</form>"
    )
    return _page("Allow access to Horizon", body)


@router.post("/oauth/consent")
async def decide(request: Request, db: AsyncSession = Depends(get_db)) -> RedirectResponse:
    form = await request.form()
    try:
        txn = uuid.UUID(str(form.get("txn") or ""))
    except ValueError:
        raise HTTPException(status_code=400, detail="Missing sign-in request") from None
    pending = await _pending(db, txn)
    if pending is None:
        raise HTTPException(status_code=400, detail="This sign-in request has expired.")
    user = await _user(request, db)
    if user is None:
        request.session["oauth_next"] = f"/oauth/consent?txn={txn}"
        return RedirectResponse(f"/oauth/login?txn={txn}", status_code=303)
    redirect_uri = pending.redirect_uri
    state = pending.state
    if form.get("decision") != "approve":
        await db.delete(pending)
        await db.commit()
        return RedirectResponse(
            construct_redirect_uri(
                redirect_uri,
                error="access_denied",
                error_description="The account did not approve access.",
                state=state,
            ),
            status_code=303,
        )
    raw = new_secret("hznc_")
    db.add(
        OAuthCode(
            code_hash=hash_secret(raw),
            client_id=pending.client_id,
            user_id=user.id,
            redirect_uri=redirect_uri,
            redirect_uri_provided_explicitly=pending.redirect_uri_provided_explicitly,
            code_challenge=pending.code_challenge,
            scopes=list(pending.scopes),
            resource=pending.resource,
            expires_at=datetime.now(timezone.utc) + CODE_TTL,
        )
    )
    await db.delete(pending)
    await db.commit()
    return RedirectResponse(
        construct_redirect_uri(redirect_uri, code=raw, state=state, iss=str(issuer())),
        status_code=303,
    )
