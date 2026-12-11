"""Working days. Weekends are off unless a plan's dayOverrides says otherwise.

The rules match frontend/src/lib/workdays.js. Months here are 0-based, as they are there.
"""

from __future__ import annotations

from datetime import date, timedelta


def add_days(iso: str, n: int) -> str:
    return (date.fromisoformat(iso) + timedelta(days=n)).isoformat()


def days_in_month(year: int, month: int) -> int:
    """`month` is 0-based."""
    if month == 11:
        return (date(year + 1, 1, 1) - timedelta(days=1)).day
    return (date(year, month + 2, 1) - timedelta(days=1)).day


def to_iso(year: int, month: int, day: int) -> str:
    return date(year, month + 1, day).isoformat()


def end_of_month(year: int, month: int) -> str:
    return to_iso(year, month, days_in_month(year, month))


def parse_iso(iso: str) -> tuple[int, int, int]:
    year, month, day = iso.split("-")
    return int(year), int(month) - 1, int(day)


def _default_working(year: int, month: int, day: int) -> bool:
    return date(year, month + 1, day).weekday() < 5


class Calendar:
    """Which days count as working days for one plan."""

    def __init__(self, overrides: dict | None = None):
        self._overrides = dict(overrides or {})

    def is_working(self, year: int, month: int, day: int) -> bool:
        iso = to_iso(year, month, day)
        if iso in self._overrides:
            return bool(self._overrides[iso])
        return _default_working(year, month, day)

    def is_working_iso(self, iso: str) -> bool:
        year, month, day = parse_iso(iso)
        return self.is_working(year, month, day)

    def next_working(self, iso: str) -> str:
        current = iso
        for _ in range(366):
            if self.is_working_iso(current):
                return current
            current = add_days(current, 1)
        return current

    def prev_working(self, iso: str) -> str:
        current = iso
        for _ in range(366):
            if self.is_working_iso(current):
                return current
            current = add_days(current, -1)
        return current

    def working_days_between(self, start: str, end: str) -> list[str]:
        if end < start:
            return []
        start_y, start_m, _ = parse_iso(start)
        end_y, end_m, _ = parse_iso(end)
        days: list[str] = []
        year, month = start_y, start_m
        while year * 12 + month <= end_y * 12 + end_m:
            for day in range(1, days_in_month(year, month) + 1):
                if not self.is_working(year, month, day):
                    continue
                iso = to_iso(year, month, day)
                if start <= iso <= end:
                    days.append(iso)
            if month == 11:
                year, month = year + 1, 0
            else:
                month += 1
        return days


def calendar_for(document: dict) -> Calendar:
    raw = document.get("dayOverrides") if isinstance(document, dict) else None
    overrides = raw if isinstance(raw, dict) else {}
    return Calendar(overrides)
