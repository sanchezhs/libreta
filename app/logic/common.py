"""Shared by every rule: dates, the weekdays, what counts as a filled-in set."""

from datetime import date, timedelta


# A set counts once it has reps (normal exercises) or seconds (timed holds).
FILLED = "(s.reps IS NOT NULL OR s.seconds IS NOT NULL)"

WEEKDAYS = ["lunes", "martes", "miércoles", "jueves", "viernes", "sábado", "domingo"]


def week_start(d: date) -> date:
    return d - timedelta(days=d.weekday())


def parse_date(s: str) -> date:
    return date.fromisoformat(s)
