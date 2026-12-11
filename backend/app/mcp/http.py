"""Mounts the MCP server on the Horizon app, at /mcp, with OAuth beside it when that mode is on."""

from __future__ import annotations

from fastapi import FastAPI
from fastapi.responses import JSONResponse
from mcp.server.auth.routes import build_metadata
from mcp.server.auth.settings import ClientRegistrationOptions, RevocationOptions
from mcp.server.streamable_http_manager import StreamableHTTPSessionManager

from app.core.config import settings
from app.core.credentials import SCOPE
from app.mcp.pages import router as consent_router
from app.mcp.server import build_server, transport_security
from app.mcp.urls import issuer

_AUTH_METHODS = ["none", "client_secret_post", "client_secret_basic"]


def mount_mcp(app: FastAPI) -> StreamableHTTPSessionManager:
    """Adds /mcp and, when OAuth is on, the authorization-server routes. Returns the session manager
    the app lifespan has to run."""
    server = build_server()
    mcp_app = server.streamable_http_app(
        streamable_http_path="/mcp",
        json_response=True,
        stateless_http=True,
        transport_security=transport_security(),
    )
    if "oauth" in settings.mcp_auth_modes:
        app.add_api_route(
            "/.well-known/oauth-authorization-server",
            _authorization_metadata,
            methods=["GET"],
            include_in_schema=False,
        )
        app.include_router(consent_router)
    # Copied onto this app so they share its session cookie. The MCP app's own middleware stack
    # is not what serves them.
    app.router.routes.extend(mcp_app.routes)
    for middleware in reversed(mcp_app.user_middleware):
        app.add_middleware(middleware.cls, *middleware.args, **middleware.kwargs)
    return server.session_manager


def _authorization_metadata() -> JSONResponse:
    """The SDK's metadata plus public clients, which are how MCP agents sign in."""
    metadata = build_metadata(
        issuer(),
        None,
        ClientRegistrationOptions(enabled=True, valid_scopes=[SCOPE], default_scopes=[SCOPE]),
        RevocationOptions(enabled=True),
    )
    document = metadata.model_dump(mode="json", exclude_none=True)
    document["token_endpoint_auth_methods_supported"] = _AUTH_METHODS
    document["revocation_endpoint_auth_methods_supported"] = _AUTH_METHODS
    return JSONResponse(document, headers={"Cache-Control": "no-store"})
