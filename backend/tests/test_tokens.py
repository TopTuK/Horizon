"""Personal access tokens. The secret is shown once and then only a hash remains."""

import httpx2
import pytest

from app.core.config import settings
from app.main import app
from app.models.credential import ApiToken
from sqlalchemy import select


async def sign_in(client, monkeypatch, email: str) -> None:
    monkeypatch.setattr(settings, "ENABLE_DEV_LOGIN", True)
    resp = await client.get(f"/auth/login/as/{email}", follow_redirects=False)
    assert resp.status_code == 303


async def test_a_session_mints_a_token_the_secret_is_not_listed_and_it_authenticates(db_session, user, anon_client, monkeypatch):
    await sign_in(anon_client, monkeypatch, user.email)

    created = await anon_client.post("/api/tokens", json={"name": "  Agent  "})
    secret = created.json()["token"]
    listed = await anon_client.get("/api/tokens")

    assert created.status_code == 201
    assert created.json()["name"] == "Agent"
    assert secret.startswith("hzn_")
    assert secret not in listed.text
    assert listed.json()[0]["name"] == "Agent"
    stored = (await db_session.execute(select(ApiToken))).scalar_one()
    assert stored.secret_hash != secret

    async with httpx2.AsyncClient(transport=httpx2.ASGITransport(app=app), base_url="http://testserver") as fresh:
        me = await fresh.get("/api/auth/me", headers={"Authorization": f"Bearer {secret}"})
    assert me.status_code == 200
    assert me.json()["email"] == user.email


async def test_a_bad_token_is_rejected_even_when_a_session_is_present(user, anon_client, monkeypatch):
    await sign_in(anon_client, monkeypatch, user.email)

    resp = await anon_client.get("/api/auth/me", headers={"Authorization": "Bearer hzn_nope"})

    assert resp.status_code == 401


async def test_a_token_cannot_mint_another_and_revoking_it_stops_it(user, anon_client, monkeypatch):
    await sign_in(anon_client, monkeypatch, user.email)
    created = await anon_client.post("/api/tokens", json={"name": "Agent"})
    secret = created.json()["token"]
    token_id = created.json()["id"]

    async with httpx2.AsyncClient(transport=httpx2.ASGITransport(app=app), base_url="http://testserver") as fresh:
        denied = await fresh.post("/api/tokens", json={"name": "Again"}, headers={"Authorization": f"Bearer {secret}"})
        gone = await anon_client.delete(f"/api/tokens/{token_id}")
        after = await fresh.get("/api/auth/me", headers={"Authorization": f"Bearer {secret}"})

    assert denied.status_code == 401
    assert gone.status_code == 204
    assert after.status_code == 401


async def test_one_account_cannot_revoke_anothers_token(user, other_user, anon_client, monkeypatch):
    await sign_in(anon_client, monkeypatch, user.email)
    created = await anon_client.post("/api/tokens", json={"name": "Agent"})
    secret = created.json()["token"]

    async with httpx2.AsyncClient(transport=httpx2.ASGITransport(app=app), base_url="http://testserver") as bob:
        await sign_in(bob, monkeypatch, other_user.email)
        denied = await bob.delete(f"/api/tokens/{created.json()['id']}")
        still = await bob.get("/api/auth/me", headers={"Authorization": f"Bearer {secret}"})

    assert denied.status_code == 404
    assert still.status_code == 200
    assert still.json()["email"] == user.email


async def test_tokens_are_absent_when_that_mode_is_off(user, anon_client, monkeypatch):
    await sign_in(anon_client, monkeypatch, user.email)
    monkeypatch.setattr(settings, "MCP_AUTH", "oauth")

    assert (await anon_client.get("/api/tokens")).status_code == 404
    created = await anon_client.post("/api/tokens", json={"name": "Agent"})
    assert created.status_code == 404


@pytest.mark.parametrize("path", ["/api/tokens"])
async def test_listing_tokens_requires_a_session(anon_client, path):
    assert (await anon_client.get(path)).status_code == 401
