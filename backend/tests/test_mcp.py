"""The MCP endpoint and the OAuth sign-in that binds it to an account."""

import base64
import hashlib
import secrets

import httpx2
import pytest

from app.core.config import settings
from app.main import create_app
from tests.conftest import insert_plan


def challenge(verifier: str) -> str:
    digest = hashlib.sha256(verifier.encode()).digest()
    return base64.urlsafe_b64encode(digest).decode().rstrip("=")


def path_of(location: str) -> str:
    url = httpx2.URL(location)
    query = f"?{url.query.decode()}" if url.query else ""
    return f"{url.path}{query}"


MCP_HEADERS = {
    "Accept": "application/json, text/event-stream",
    "Content-Type": "application/json",
}


@pytest.fixture
def oauth_settings(monkeypatch):
    monkeypatch.setattr(settings, "MCP_AUTH", "both")
    monkeypatch.setattr(settings, "BASE_URL", "http://127.0.0.1:8000")
    monkeypatch.setattr(settings, "ENABLE_DEV_LOGIN", True)


async def test_mcp_refuses_a_caller_without_a_token(db_session):
    application = create_app()
    async with application.router.lifespan_context(application):
        async with httpx2.AsyncClient(
            transport=httpx2.ASGITransport(app=application), base_url="http://testserver"
        ) as client:
            resp = await client.post("/mcp", headers=MCP_HEADERS, json={"jsonrpc": "2.0", "id": 1, "method": "ping"})

    assert resp.status_code == 401
    assert "resource_metadata" in resp.headers["www-authenticate"]


async def test_a_token_can_list_and_level_the_named_plan(db_session, user, monkeypatch):
    monkeypatch.setattr(settings, "ENABLE_DEV_LOGIN", True)
    plan = await insert_plan(db_session, user, "Roadmap")
    application = create_app()
    async with application.router.lifespan_context(application):
        async with httpx2.AsyncClient(
            transport=httpx2.ASGITransport(app=application), base_url="http://testserver"
        ) as client:
            await client.get(f"/auth/login/as/{user.email}", follow_redirects=False)
            created = await client.post("/api/tokens", json={"name": "Agent"})
            secret = created.json()["token"]
            listed = await client.post(
                "/mcp",
                headers={**MCP_HEADERS, "Authorization": f"Bearer {secret}"},
                json={
                    "jsonrpc": "2.0",
                    "id": 1,
                    "method": "tools/call",
                    "params": {"name": "list_plans", "arguments": {}},
                },
            )
            assigned = await client.post(
                "/mcp",
                headers={**MCP_HEADERS, "Authorization": f"Bearer {secret}"},
                json={
                    "jsonrpc": "2.0",
                    "id": 2,
                    "method": "tools/call",
                    "params": {
                        "name": "assign_pool",
                        "arguments": {
                            "plan": "Roadmap",
                            "activity": "Activity",
                            "pool": "Developer Pool",
                            "percent": 50,
                        },
                    },
                },
            )

    assert created.status_code == 201
    assert listed.status_code == 200
    assert "Roadmap" in listed.text
    assert assigned.status_code == 200
    assert '"isError": true' not in assigned.text and '"isError":true' not in assigned.text
    assert "50" in assigned.text
    await db_session.refresh(plan)
    devs = {
        (item["memberId"], item["share"])
        for item in plan.data["activities"][0]["assignments"]
    }
    assert devs == {("m1", 0.5), ("m2", 0.5)}
    assert plan.data["activities"][0]["name"] == "Activity"


async def test_a_bare_token_and_a_trailing_slash_still_authenticate(db_session, user, monkeypatch):
    """Cursor retries with the header it was given, and a slash redirect would drop it."""
    monkeypatch.setattr(settings, "ENABLE_DEV_LOGIN", True)
    application = create_app()
    body = {"jsonrpc": "2.0", "id": 1, "method": "tools/list"}
    async with application.router.lifespan_context(application):
        async with httpx2.AsyncClient(
            transport=httpx2.ASGITransport(app=application), base_url="http://testserver", follow_redirects=False
        ) as client:
            await client.get(f"/auth/login/as/{user.email}", follow_redirects=False)
            created = await client.post("/api/tokens", json={"name": "Agent"})
            secret = created.json()["token"]
            bare = await client.post("/mcp", headers={**MCP_HEADERS, "Authorization": secret}, json=body)
            quoted = await client.post(
                "/mcp", headers={**MCP_HEADERS, "Authorization": f'Bearer "{secret}"'}, json=body
            )
            slashed = await client.post(
                "/mcp/", headers={**MCP_HEADERS, "Authorization": f"Bearer {secret}"}, json=body
            )

    assert bare.status_code == 200, bare.text
    assert quoted.status_code == 200, quoted.text
    assert slashed.status_code == 200, slashed.text
    assert "list_plans" in bare.text


async def test_a_desktop_origin_reaches_the_public_host(db_session, user, monkeypatch):
    monkeypatch.setattr(settings, "ENABLE_DEV_LOGIN", True)
    monkeypatch.setattr(settings, "BASE_URL", "https://horizon.pmi.moscow")
    application = create_app()
    async with application.router.lifespan_context(application):
        async with httpx2.AsyncClient(
            transport=httpx2.ASGITransport(app=application), base_url="http://testserver"
        ) as client:
            await client.get(f"/auth/login/as/{user.email}", follow_redirects=False)
            created = await client.post("/api/tokens", json={"name": "Agent"})
            called = await client.post(
                "/mcp",
                headers={
                    **MCP_HEADERS,
                    "Authorization": f"Bearer {created.json()['token']}",
                    "Origin": "vscode-file://vscode-app",
                    "MCP-Protocol-Version": "2025-06-18",
                },
                json={"jsonrpc": "2.0", "id": 1, "method": "tools/list"},
            )

    assert called.status_code == 200, called.text


async def test_oauth_binds_the_token_to_the_account_that_approves(db_session, user, oauth_settings):
    application = create_app()
    verifier = secrets.token_urlsafe(32)
    async with application.router.lifespan_context(application):
        async with httpx2.AsyncClient(
            transport=httpx2.ASGITransport(app=application),
            base_url="http://testserver",
            follow_redirects=False,
        ) as client:
            registered = await client.post(
                "/register",
                json={
                    "redirect_uris": ["http://127.0.0.1:9/callback"],
                    "token_endpoint_auth_method": "none",
                    "grant_types": ["authorization_code", "refresh_token"],
                    "response_types": ["code"],
                    "client_name": "Cursor",
                },
            )
            client_id = registered.json()["client_id"]
            started = await client.get(
                "/authorize",
                params={
                    "response_type": "code",
                    "client_id": client_id,
                    "redirect_uri": "http://127.0.0.1:9/callback",
                    "code_challenge": challenge(verifier),
                    "code_challenge_method": "S256",
                    "state": "xyz",
                },
            )
            consent = await client.get(path_of(started.headers["location"]))
            login = await client.get(path_of(consent.headers["location"]))
            assert "Sign in" in login.text
            signed = await client.get(f"/auth/login/as/{user.email}")
            page = await client.get(path_of(signed.headers["location"]))
            assert "Ada" not in page.text
            assert user.name in page.text
            approved = await client.post(
                "/oauth/consent",
                data={"txn": httpx2.URL(path_of(signed.headers["location"])).params["txn"], "decision": "approve"},
            )
            granted = httpx2.URL(approved.headers["location"])
            issued = await client.post(
                "/token",
                data={
                    "grant_type": "authorization_code",
                    "code": granted.params["code"],
                    "redirect_uri": "http://127.0.0.1:9/callback",
                    "client_id": client_id,
                    "code_verifier": verifier,
                },
            )
            access = issued.json()["access_token"]
            discovered = await client.get("/.well-known/oauth-authorization-server")
            me = await client.get("/api/auth/me", headers={"Authorization": f"Bearer {access}"})
            roadmap = await client.post(
                "/mcp",
                headers={**MCP_HEADERS, "Authorization": f"Bearer {access}"},
                json={"jsonrpc": "2.0", "id": 1, "method": "tools/list"},
            )
            refreshed = await client.post(
                "/token",
                data={
                    "grant_type": "refresh_token",
                    "refresh_token": issued.json()["refresh_token"],
                    "client_id": client_id,
                },
            )

    assert registered.status_code == 201
    assert granted.params["state"] == "xyz"
    assert granted.params["iss"] == "http://127.0.0.1:8000"
    assert discovered.status_code == 200
    assert discovered.json()["issuer"] == "http://127.0.0.1:8000"
    assert issued.status_code == 200
    assert me.status_code == 200
    assert me.json()["email"] == user.email
    assert roadmap.status_code == 200, roadmap.text
    assert "list_plans" in roadmap.text
    assert refreshed.status_code == 200
    assert refreshed.json()["access_token"] != access


async def test_a_wrong_code_verifier_is_rejected(db_session, user, oauth_settings):
    application = create_app()
    verifier = secrets.token_urlsafe(32)
    async with application.router.lifespan_context(application):
        async with httpx2.AsyncClient(
            transport=httpx2.ASGITransport(app=application),
            base_url="http://testserver",
            follow_redirects=False,
        ) as client:
            registered = await client.post(
                "/register",
                json={
                    "redirect_uris": ["http://127.0.0.1:9/callback"],
                    "token_endpoint_auth_method": "none",
                    "grant_types": ["authorization_code", "refresh_token"],
                    "response_types": ["code"],
                    "client_name": "Cursor",
                },
            )
            client_id = registered.json()["client_id"]
            started = await client.get(
                "/authorize",
                params={
                    "response_type": "code",
                    "client_id": client_id,
                    "redirect_uri": "http://127.0.0.1:9/callback",
                    "code_challenge": challenge(verifier),
                    "code_challenge_method": "S256",
                    "state": "xyz",
                },
            )
            consent = await client.get(path_of(started.headers["location"]))
            await client.get(path_of(consent.headers["location"]))
            signed = await client.get(f"/auth/login/as/{user.email}")
            approved = await client.post(
                "/oauth/consent",
                data={"txn": httpx2.URL(path_of(signed.headers["location"])).params["txn"], "decision": "approve"},
            )
            granted = httpx2.URL(approved.headers["location"])
            rejected = await client.post(
                "/token",
                data={
                    "grant_type": "authorization_code",
                    "code": granted.params["code"],
                    "redirect_uri": "http://127.0.0.1:9/callback",
                    "client_id": client_id,
                    "code_verifier": "not-the-verifier",
                },
            )

    assert rejected.status_code == 400
    assert rejected.json()["error"] == "invalid_grant"
