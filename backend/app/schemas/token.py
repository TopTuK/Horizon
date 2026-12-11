"""Personal access tokens. Creating one requires the browser session, not another token."""

import uuid

from pydantic import BaseModel, Field, field_validator


def _clean(value: object) -> object:
    if isinstance(value, str):
        return value.strip()
    return value


class TokenCreate(BaseModel):
    name: str = Field(min_length=1, max_length=255)

    _trim = field_validator("name", mode="before")(_clean)


class TokenCreated(BaseModel):
    id: uuid.UUID
    name: str
    token: str
    created_at: object


class TokenSummary(BaseModel):
    id: uuid.UUID
    name: str | None
    created_at: object
    last_used_at: object | None
