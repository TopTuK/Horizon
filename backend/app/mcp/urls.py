"""Origins the MCP client and the OAuth metadata agree on."""

from __future__ import annotations

from urllib.parse import urlparse

from pydantic import AnyHttpUrl, ConfigDict, TypeAdapter, ValidationError

from app.core.config import settings

_url = TypeAdapter(AnyHttpUrl)
# A path-less origin must stay path-less. The default parser appends "/", and RFC 8414
# compares that issuer string exactly with the iss value on the consent redirect.
_issuer_url = TypeAdapter(AnyHttpUrl, config=ConfigDict(url_preserve_empty_path=True))


def origin() -> str:
    return settings.BASE_URL.rstrip("/")


def issuer() -> AnyHttpUrl:
    return _issuer_url.validate_python(origin())


def resource_url() -> AnyHttpUrl:
    return _url.validate_python(origin() + settings.mcp_resource_path)


def same_resource(value: str | None) -> bool:
    """True when the client omitted a resource or asked for this server."""
    if not value:
        return True
    try:
        asked = _url.validate_python(value)
    except ValidationError:
        return False
    return str(asked).removesuffix("/") == str(resource_url()).removesuffix("/")


def allowed_hosts() -> list[str]:
    host = urlparse(settings.BASE_URL).hostname or "localhost"
    names = {host, "localhost", "127.0.0.1", "testserver"}
    return [item for name in names for item in (name, f"{name}:*")]
