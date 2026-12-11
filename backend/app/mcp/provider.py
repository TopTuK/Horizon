"""OAuth 2.1 authorization code flow for the roadmap MCP server.

The browser step uses the account already signed in to Horizon. The code, access token and
refresh token that follow are bound to that account.
"""

from __future__ import annotations

from datetime import datetime, timedelta, timezone

from mcp.server.auth.provider import (
    AccessToken,
    AuthorizationCode,
    AuthorizationParams,
    AuthorizeError,
    RefreshToken,
    RegistrationError,
    TokenError,
)
from mcp.shared.auth import OAuthClientInformationFull, OAuthToken
from pydantic import AnyUrl
from sqlalchemy import delete, select

from app.core.config import settings
from app.core.credentials import ACCESS, REFRESH, SCOPE, hash_secret, load_bearer_row, new_secret
from app.core.database import AsyncSessionLocal
from app.mcp.urls import origin, resource_url, same_resource
from app.models.credential import ApiToken, OAuthClient, OAuthCode, OAuthRequest

ACCESS_TTL = timedelta(hours=1)
CODE_TTL = timedelta(minutes=5)
REQUEST_TTL = timedelta(minutes=10)


class HorizonOAuthProvider:
    """Stores clients, consent requests and tokens. The SDK handles PKCE and the HTTP shape."""

    async def get_client(self, client_id: str) -> OAuthClientInformationFull | None:
        async with AsyncSessionLocal() as db:
            row = await db.get(OAuthClient, client_id)
            if row is None:
                return None
            return OAuthClientInformationFull(
                client_id=row.client_id,
                client_secret=row.client_secret,
                client_secret_expires_at=row.client_secret_expires_at,
                client_id_issued_at=row.client_id_issued_at,
                client_name=row.client_name,
                redirect_uris=[AnyUrl(uri) for uri in row.redirect_uris],
                grant_types=list(row.grant_types),
                token_endpoint_auth_method=row.token_endpoint_auth_method,
                scope=row.scope,
            )

    async def register_client(self, client_info: OAuthClientInformationFull) -> None:
        uris = [str(uri) for uri in client_info.redirect_uris or []]
        if not uris:
            raise RegistrationError(error="invalid_redirect_uri", error_description="A redirect URI is required.")
        async with AsyncSessionLocal() as db:
            db.add(
                OAuthClient(
                    client_id=client_info.client_id,
                    client_secret=client_info.client_secret,
                    client_secret_expires_at=client_info.client_secret_expires_at,
                    client_id_issued_at=client_info.client_id_issued_at,
                    client_name=client_info.client_name,
                    redirect_uris=uris,
                    grant_types=list(client_info.grant_types),
                    token_endpoint_auth_method=client_info.token_endpoint_auth_method or "none",
                    scope=client_info.scope,
                )
            )
            await db.commit()

    async def authorize(self, client: OAuthClientInformationFull, params: AuthorizationParams) -> str:
        if not same_resource(params.resource):
            raise AuthorizeError(
                error="invalid_target", error_description="This server only issues tokens for its own roadmap."
            )
        async with AsyncSessionLocal() as db:
            row = OAuthRequest(
                client_id=client.client_id,
                redirect_uri=str(params.redirect_uri),
                redirect_uri_provided_explicitly=params.redirect_uri_provided_explicitly,
                state=params.state,
                code_challenge=params.code_challenge,
                scopes=list(params.scopes or [SCOPE]),
                resource=str(resource_url()),
                expires_at=datetime.now(timezone.utc) + REQUEST_TTL,
            )
            db.add(row)
            await db.commit()
            await db.refresh(row)
            txn = row.id
        return f"{origin()}/oauth/consent?txn={txn}"

    async def load_authorization_code(
        self, client: OAuthClientInformationFull, authorization_code: str
    ) -> AuthorizationCode | None:
        async with AsyncSessionLocal() as db:
            row = await _code(db, authorization_code)
            if row is None or row.client_id != client.client_id:
                return None
            return AuthorizationCode(
                code=authorization_code,
                scopes=list(row.scopes),
                expires_at=row.expires_at.timestamp(),
                client_id=row.client_id,
                code_challenge=row.code_challenge,
                redirect_uri=AnyUrl(row.redirect_uri),
                redirect_uri_provided_explicitly=row.redirect_uri_provided_explicitly,
                resource=row.resource,
                subject=str(row.user_id),
            )

    async def exchange_authorization_code(
        self, client: OAuthClientInformationFull, authorization_code: AuthorizationCode
    ) -> OAuthToken:
        if not authorization_code.subject:
            raise TokenError(error="invalid_grant", error_description="authorization code does not exist")
        async with AsyncSessionLocal() as db:
            row = await _code(db, authorization_code.code)
            if row is None or str(row.user_id) != authorization_code.subject:
                raise TokenError(error="invalid_grant", error_description="authorization code does not exist")
            removed = await db.execute(delete(OAuthCode).where(OAuthCode.id == row.id))
            if removed.rowcount != 1:
                raise TokenError(error="invalid_grant", error_description="authorization code does not exist")
            token = await _issue(db, row.user_id, client.client_id, list(authorization_code.scopes))
            await db.commit()
            return token

    async def load_refresh_token(
        self, client: OAuthClientInformationFull, refresh_token: str
    ) -> RefreshToken | None:
        async with AsyncSessionLocal() as db:
            row = await _refresh(db, refresh_token)
            if row is None or row.client_id != client.client_id:
                return None
            return RefreshToken(
                token=refresh_token,
                client_id=row.client_id or client.client_id,
                scopes=[SCOPE],
                expires_at=int(row.expires_at.timestamp()) if row.expires_at else None,
                resource=str(resource_url()),
                subject=str(row.user_id),
            )

    async def exchange_refresh_token(
        self, client: OAuthClientInformationFull, refresh_token: RefreshToken, scopes: list[str]
    ) -> OAuthToken:
        if not refresh_token.subject:
            raise TokenError(error="invalid_grant", error_description="refresh token does not exist")
        granted = scopes or list(refresh_token.scopes)
        if any(scope != SCOPE for scope in granted):
            raise TokenError(error="invalid_scope", error_description="The only scope is horizon.")
        async with AsyncSessionLocal() as db:
            row = await _refresh(db, refresh_token.token)
            if row is None or str(row.user_id) != refresh_token.subject:
                raise TokenError(error="invalid_grant", error_description="refresh token does not exist")
            await db.delete(row)
            token = await _issue(db, row.user_id, client.client_id, granted)
            await db.commit()
            return token

    async def load_access_token(self, token: str) -> AccessToken | None:
        return await access_token_for(token)

    async def revoke_token(self, token: AccessToken | RefreshToken) -> None:
        async with AsyncSessionLocal() as db:
            if isinstance(token, AccessToken):
                row = (
                    await db.execute(
                        select(ApiToken).where(
                            ApiToken.secret_hash == hash_secret(token.token), ApiToken.kind == ACCESS
                        )
                    )
                ).scalar_one_or_none()
            else:
                row = await _refresh(db, token.token)
            if row is None or row.client_id is None:
                return
            await db.execute(
                delete(ApiToken).where(
                    ApiToken.user_id == row.user_id,
                    ApiToken.client_id == row.client_id,
                    ApiToken.kind.in_((ACCESS, REFRESH)),
                )
            )
            await db.commit()


class HorizonTokenVerifier:
    """Bearer check used when OAuth routes are off and a personal access token is the credential."""

    async def verify_token(self, token: str) -> AccessToken | None:
        return await access_token_for(token)


async def access_token_for(secret: str) -> AccessToken | None:
    async with AsyncSessionLocal() as db:
        found = await load_bearer_row(db, secret)
        if found is None:
            return None
        row, user = found
        await db.commit()
        expires = int(row.expires_at.timestamp()) if row.expires_at else None
        return AccessToken(
            token=secret,
            client_id=row.client_id or "horizon",
            scopes=[SCOPE],
            expires_at=expires,
            resource=str(resource_url()),
            subject=str(user.id),
        )


async def _code(db, secret: str) -> OAuthCode | None:
    return (
        await db.execute(select(OAuthCode).where(OAuthCode.code_hash == hash_secret(secret)))
    ).scalar_one_or_none()


async def _refresh(db, secret: str) -> ApiToken | None:
    now = datetime.now(timezone.utc)
    row = (
        await db.execute(
            select(ApiToken).where(ApiToken.secret_hash == hash_secret(secret), ApiToken.kind == REFRESH)
        )
    ).scalar_one_or_none()
    if row is None or (row.expires_at is not None and row.expires_at <= now):
        return None
    return row


async def _issue(db, user_id, client_id: str, scopes: list[str]) -> OAuthToken:
    now = datetime.now(timezone.utc)
    access = new_secret("hzn_")
    refresh = new_secret("hznr_")
    db.add(
        ApiToken(
            user_id=user_id,
            kind=ACCESS,
            secret_hash=hash_secret(access),
            client_id=client_id,
            expires_at=now + ACCESS_TTL,
        )
    )
    db.add(
        ApiToken(
            user_id=user_id,
            kind=REFRESH,
            secret_hash=hash_secret(refresh),
            client_id=client_id,
            expires_at=now + timedelta(seconds=settings.SESSION_MAX_AGE),
        )
    )
    return OAuthToken(
        access_token=access,
        token_type="Bearer",
        expires_in=int(ACCESS_TTL.total_seconds()),
        scope=" ".join(scopes) or SCOPE,
        refresh_token=refresh,
    )
