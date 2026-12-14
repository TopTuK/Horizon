"""Turns an Authorization header into the user the MCP route will accept.

Cursor retries with the same header it sent the first time. That header is often the
secret on its own, or ``Bearer`` plus the secret with extra space, and the SDK rejects
both. It also rejects a token whose resource string is not identical to the server URL.
A secret we issued is enough: the lookup only succeeds for a hash stored here.
"""

from __future__ import annotations

import logging
import time

from mcp.server.auth.middleware.bearer_auth import AuthenticatedUser, BearerAuthBackend
from starlette.authentication import AuthCredentials, AuthenticationBackend
from starlette.requests import HTTPConnection

from app.mcp.provider import access_token_for

logger = logging.getLogger(__name__)


def presented_secret(header: str | None) -> str | None:
    """The secret in an Authorization header, or None when the header is not a token."""
    if not header:
        return None
    value = header.strip()
    scheme, _, rest = value.partition(" ")
    if scheme.lower() == "basic":
        return None
    if scheme.lower() == "bearer":
        value = rest.strip()
    if len(value) >= 2 and value[0] == value[-1] and value[0] in {'"', "'"}:
        value = value[1:-1].strip()
    scheme, _, rest = value.partition(" ")
    if scheme.lower() == "bearer":
        value = rest.strip()
    return value or None


class HorizonAuthBackend(AuthenticationBackend):
    """The SDK check first, then the secret as Cursor sent it."""

    def __init__(self, inner: BearerAuthBackend):
        self._inner = inner

    async def authenticate(self, conn: HTTPConnection):
        header = conn.headers.get("authorization")
        secret = presented_secret(header)
        if secret is None:
            return None
        if header and header.lstrip().lower().startswith("bearer "):
            accepted = await self._inner.authenticate(conn)
            if accepted is not None:
                return accepted
        info = await access_token_for(secret)
        if info is None or (info.expires_at is not None and info.expires_at < int(time.time())):
            logger.info("Rejected an MCP credential")
            return None
        return AuthCredentials(info.scopes), AuthenticatedUser(info)
