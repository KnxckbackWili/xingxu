"""Append-only change logging; no API permits editing or deleting history."""
from app.records import add_log

log_change = add_log
