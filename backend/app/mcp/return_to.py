"""A path back to the OAuth consent page, and nothing else.

Sign-in clears the session, so the address is checked before it is followed.
"""

from __future__ import annotations


def consent_return(value: object) -> str | None:
    """A relative consent address stored by this server, or None."""
    if not isinstance(value, str) or not value.startswith("/oauth/consent?"):
        return None
    if any(mark in value for mark in ("\\", "//", "\n", "\r", "\x00")):
        return None
    return value
