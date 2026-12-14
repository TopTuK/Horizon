"""The roadmap tools an agent calls, and the MCP server that serves them."""

from __future__ import annotations

import json
import uuid
from urllib.parse import urlparse

from mcp.server.auth.middleware.auth_context import get_access_token
from mcp.server.auth.settings import AuthSettings, ClientRegistrationOptions, RevocationOptions
from mcp.server.mcpserver import MCPServer
from mcp.server.transport_security import TransportSecuritySettings

from app.core.config import settings
from app.core.credentials import SCOPE
from app.core.database import AsyncSessionLocal
from app.mcp.provider import HorizonOAuthProvider, HorizonTokenVerifier
from app.mcp.urls import allowed_hosts, issuer, origin, resource_url
from app.models.user import User
from app.services.roadmap import RoadmapError, allocate_pool, describe, list_plans, load_report, set_quota

INSTRUCTIONS = (
    "You level and smooth people on a Horizon roadmap. The user names the plan to view or edit, "
    "by id or by exact name. If they give a name, call list_plans and use the one match. If the "
    "name matches more than one plan, stop and ask. Do not pick a plan they did not name. "
    "You may read pools, employees, projects and activities. You may change only assignments: "
    "assign every person in one pool to an activity, or set one person's quota on an activity "
    "for a month or a date range. Do not create, delete or rename activities, projects, pools "
    "or people. A working day over 100% of a person's own hours is overloaded. After edits, "
    "read the load again and say what is still over."
)


def build_server() -> MCPServer:
    """The MCP server for the current settings. OAuth routes exist only while that mode is on."""
    oauth_on = "oauth" in settings.mcp_auth_modes
    auth = AuthSettings(
        issuer_url=issuer(),
        resource_server_url=resource_url(),
        required_scopes=[SCOPE],
        validate_token_resource=True,
        client_registration_options=ClientRegistrationOptions(
            enabled=oauth_on, valid_scopes=[SCOPE], default_scopes=[SCOPE]
        ),
        revocation_options=RevocationOptions(enabled=oauth_on),
    )
    kwargs = {"auth_server_provider": HorizonOAuthProvider()} if oauth_on else {"token_verifier": HorizonTokenVerifier()}
    server = MCPServer("Horizon", instructions=INSTRUCTIONS, auth=auth, **kwargs)
    _register(server)
    return server


def transport_security() -> TransportSecuritySettings:
    """Loopback keeps the host and origin check. A public host is already chosen by the proxy,
    and desktop agents send origins such as ``vscode-file://vscode-app``."""
    host = urlparse(settings.BASE_URL).hostname
    if host not in {None, "localhost", "127.0.0.1", "testserver", "::1"}:
        return TransportSecuritySettings(enable_dns_rebinding_protection=False)
    return TransportSecuritySettings(
        enable_dns_rebinding_protection=True,
        allowed_hosts=allowed_hosts(),
        allowed_origins=[origin(), "http://testserver", "http://localhost", "http://127.0.0.1"],
    )


def _register(server: MCPServer) -> None:
    @server.tool(
        name="list_plans",
        description="Plans this account owns or was invited to edit. Use this to match a plan name to an id.",
    )
    async def list_plans_tool() -> str:
        return await _call(list_plans)

    @server.tool(
        name="get_roadmap",
        description=(
            "Pools, employees, projects and activities of one plan, including each assignment. "
            "An empty assignment end on an estimated activity means until the estimate is covered. "
            "plan is the plan id or exact name."
        ),
    )
    async def get_roadmap(plan: str) -> str:
        return await _call(lambda db, user: describe(db, user, plan))

    @server.tool(
        name="get_load",
        description=(
            "Nominal quota of each employee across the working days of a year, and stretches over 100%. "
            "This is the assignment quota, not the hour simulation that stops an estimate early. "
            "year defaults to the plan's selected year."
        ),
    )
    async def get_load(plan: str, year: int | None = None) -> str:
        return await _call(lambda db, user: load_report(db, user, plan, year))

    @server.tool(
        name="assign_pool",
        description=(
            "Assigns every employee of one pool to one activity for its whole span, at percent of their day "
            "(default 100). Replaces that pool's previous assignments on the activity and leaves every other "
            "pool, and every assignment on other activities, as they were. percent 0 clears the pool from the activity. "
            "100% for people who are already booked elsewhere overloads them; read the load first when smoothing."
        ),
    )
    async def assign_pool_tool(plan: str, activity: str, pool: str, percent: float = 100) -> str:
        return await _call(lambda db, user: allocate_pool(db, user, plan, activity, pool, percent))

    @server.tool(
        name="set_employee_quota",
        description=(
            "Sets one employee's quota on one activity. Pass year and month (1-12) for a calendar month, "
            "or start and end (YYYY-MM-DD, inclusive) for a date span, and not both. "
            "percent is the share of their day; 0 clears those days. Other people and days outside the span stay. "
            "Quotas snap to 5% steps, from 5% through 500%."
        ),
    )
    async def set_employee_quota(
        plan: str,
        activity: str,
        employee: str,
        percent: float,
        year: int | None = None,
        month: int | None = None,
        start: str | None = None,
        end: str | None = None,
    ) -> str:
        return await _call(
            lambda db, user: set_quota(
                db,
                user,
                plan,
                activity,
                employee,
                percent,
                year=year,
                month=month,
                start=start,
                end=end,
            )
        )


async def _call(fn) -> str:
    user = await _user()
    async with AsyncSessionLocal() as db:
        try:
            payload = await fn(db, user)
        except RoadmapError as exc:
            raise ValueError(exc.message) from None
    return json.dumps(payload, ensure_ascii=False)


async def _user() -> User:
    token = get_access_token()
    if token is None or not token.subject:
        raise ValueError("Not authenticated")
    async with AsyncSessionLocal() as db:
        user = await db.get(User, uuid.UUID(token.subject))
    if user is None:
        raise ValueError("Not authenticated")
    return user
