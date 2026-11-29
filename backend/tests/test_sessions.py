"""Sessions through the real middleware: the development sign-ins, sign-out, and what a session cookie looks
like. The suite runs as APP_ENV=test, so the sign-ins are off until a test turns them on."""

import httpx2
from sqlalchemy import delete, func, select

from app.api.routes.auth import DEV_USER_SUB
from app.core.config import settings
from app.main import app, create_app
from app.models.user import User
from tests.conftest import plan_document

ME = "/api/auth/me"
DEV = "/auth/login/dev"
RANDOM = "/auth/login/random"
PROVIDERS = "/api/auth/providers"


def enable_dev_login(monkeypatch) -> None:
    monkeypatch.setattr(settings, "ENABLE_DEV_LOGIN", True)


def set_cookie_header(resp) -> str:
    [header] = resp.headers.get_list("set-cookie")
    return header.lower()


async def user_count(db_session) -> int:
    return await db_session.scalar(select(func.count()).select_from(User))


async def sign_in(client, path: str) -> dict:
    """Signs `client` in through `path` and answers the user it is from then on."""
    resp = await client.get(path)

    assert resp.status_code == 303
    assert resp.headers["location"] == "/"
    return (await client.get(ME)).json()


async def test_me_is_anonymous_without_a_session(anon_client):
    resp = await anon_client.get(ME)

    assert resp.status_code == 401


async def test_the_development_sign_ins_are_off_by_default(anon_client, user):
    for path in (DEV, RANDOM, f"/auth/login/as/{user.id}"):
        assert (await anon_client.get(path)).status_code == 404
    assert (await anon_client.get(ME)).status_code == 401
    assert (await anon_client.get(PROVIDERS)).json() == {"providers": ["oidc", "yandex", "google"]}


async def test_development_mode_offers_the_sign_ins_by_default(anon_client, monkeypatch):
    monkeypatch.setattr(settings, "APP_ENV", "development")

    assert (await anon_client.get(PROVIDERS)).json()["providers"][-2:] == ["dev", "random"]
    assert (await anon_client.get(DEV)).status_code == 303


async def test_the_sign_ins_are_offered_and_the_dev_user_starts_a_session(anon_client, db_session, monkeypatch):
    enable_dev_login(monkeypatch)

    assert (await anon_client.get(PROVIDERS)).json() == {"providers": ["oidc", "yandex", "google", "dev", "random"]}

    me = await sign_in(anon_client, DEV)
    assert me["name"] == "Dev user"
    assert me["email"] == "dev@horizon.local"
    # Signing in twice keeps the one dev user.
    assert await sign_in(anon_client, DEV) == me
    [dev_user] = (await db_session.execute(select(User).where(User.sub == DEV_USER_SUB))).scalars().all()
    assert str(dev_user.id) == me["id"]
    assert await user_count(db_session) == 1


async def test_a_random_sign_in_makes_a_new_user_every_time(anon_client, db_session, monkeypatch):
    enable_dev_login(monkeypatch)

    first = await sign_in(anon_client, RANDOM)
    second = await sign_in(anon_client, RANDOM)

    assert first["id"] != second["id"]
    assert first["name"].startswith("Random user")
    assert first["email"].endswith("@horizon.local")
    # The latest sign-in is the one in the session.
    assert (await anon_client.get(ME)).json() == second
    assert await user_count(db_session) == 2


async def test_signing_in_as_an_existing_user_by_email_or_by_id(anon_client, user, monkeypatch):
    enable_dev_login(monkeypatch)
    alice = {"id": str(user.id), "name": "Alice", "email": "alice@example.com"}

    assert await sign_in(anon_client, f"/auth/login/as/{user.email}") == alice
    # Another sign-in in between, so the second one has to switch the session back.
    await sign_in(anon_client, DEV)
    assert await sign_in(anon_client, f"/auth/login/as/{user.id}") == alice


async def test_signing_in_as_nobody_is_404(anon_client, monkeypatch):
    enable_dev_login(monkeypatch)

    resp = await anon_client.get("/auth/login/as/nobody@example.com")

    assert resp.status_code == 404
    assert settings.SESSION_COOKIE_NAME not in resp.cookies
    assert (await anon_client.get(ME)).status_code == 401


async def test_switching_users_leaves_each_users_plans_their_own(anon_client, monkeypatch):
    enable_dev_login(monkeypatch)

    dev = await sign_in(anon_client, DEV)
    created = await anon_client.post("/api/plans", json={"name": "Roadmap", "data": plan_document()})
    assert created.status_code == 201

    # A new random user has no plans and cannot open the dev user's.
    await sign_in(anon_client, RANDOM)
    assert (await anon_client.get("/api/plans")).json() == []
    assert (await anon_client.get(f"/api/plans/{created.json()['id']}")).status_code == 404

    # Back as the dev user, the plan is there again.
    assert await sign_in(anon_client, f"/auth/login/as/{dev['email']}") == dev
    [plan] = (await anon_client.get("/api/plans")).json()
    assert plan["id"] == created.json()["id"]


async def test_sign_out_ends_the_session(anon_client, monkeypatch):
    enable_dev_login(monkeypatch)
    await anon_client.get(DEV)

    assert (await anon_client.post("/api/auth/logout")).status_code == 200

    assert (await anon_client.get(ME)).status_code == 401


async def test_the_cookie_is_httponly_and_lax(anon_client, monkeypatch):
    enable_dev_login(monkeypatch)

    header = set_cookie_header(await anon_client.get(DEV))

    assert "httponly" in header
    assert "samesite=lax" in header
    assert "secure" not in header
    assert f"max-age={settings.SESSION_MAX_AGE}" in header


async def test_the_cookie_is_secure_when_asked(monkeypatch):
    enable_dev_login(monkeypatch)
    monkeypatch.setattr(settings, "SESSION_COOKIE_SECURE", True)

    async with httpx2.AsyncClient(transport=httpx2.ASGITransport(app=create_app()), base_url="http://testserver") as client:
        header = set_cookie_header(await client.get(DEV))

    assert "secure" in header


async def test_a_forged_session_cookie_is_refused(anon_client):
    anon_client.cookies.set(settings.SESSION_COOKIE_NAME, "not-a-signed-session")

    resp = await anon_client.get(ME)

    assert resp.status_code == 401


async def test_the_session_of_a_deleted_user_is_refused(anon_client, db_session, monkeypatch):
    enable_dev_login(monkeypatch)
    await anon_client.get(DEV)
    assert (await anon_client.get(ME)).status_code == 200

    await db_session.execute(delete(User).where(User.sub == DEV_USER_SUB))
    await db_session.commit()

    assert (await anon_client.get(ME)).status_code == 401
