"""Nightly backup of the website's Cloudflare D1 database into the Cloud Storage bucket.

Cloudflare's export API builds a full SQL dump (schema and data, importable back into D1):
start it, poll with the bookmark until it is complete, then download it from the signed link.
The dump is stored as backups/kenzol-YYYY-MM-DD.sql (Dubai date); a second run on the same day
replaces that day's file. The bucket's lifecycle rule deletes backups after 90 days.

Needs CF_ACCOUNT_ID, CF_D1_DATABASE_ID and CF_API_TOKEN (a Cloudflare API token allowed to
export D1). Only the standard library is used for HTTP.
"""
from __future__ import annotations

import json
import os
import time
import urllib.error
import urllib.request
from datetime import datetime
from zoneinfo import ZoneInfo

API = "https://api.cloudflare.com/client/v4"
POLL_SECONDS = 1.5
TIMEOUT_SECONDS = 600  # the database is small; this is a ceiling, not an expectation


class BackupError(RuntimeError):
    pass


def _settings() -> tuple[str, str, str]:
    account = os.environ.get("CF_ACCOUNT_ID", "").strip()
    database = os.environ.get("CF_D1_DATABASE_ID", "").strip()
    token = os.environ.get("CF_API_TOKEN", "").strip()
    if not (account and database and token):
        raise BackupError("Backups are not set up: CF_ACCOUNT_ID, CF_D1_DATABASE_ID and CF_API_TOKEN are needed.")
    return account, database, token


def _export_call(url: str, token: str, body: dict) -> dict:
    request = urllib.request.Request(
        url,
        data=json.dumps(body).encode(),
        headers={"Authorization": f"Bearer {token}", "Content-Type": "application/json"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(request, timeout=60) as response:
            payload = json.load(response)
    except urllib.error.HTTPError as err:
        detail = err.read().decode(errors="replace")[:500]
        raise BackupError(f"Cloudflare refused the export (HTTP {err.code}): {detail}") from err
    if not payload.get("success"):
        raise BackupError(f"Cloudflare export failed: {payload.get('errors')}")
    return payload.get("result") or {}


def export_sql() -> bytes:
    """A full SQL dump of the D1 database."""
    account, database, token = _settings()
    url = f"{API}/accounts/{account}/d1/database/{database}/export"
    body: dict = {"output_format": "polling"}
    deadline = time.monotonic() + TIMEOUT_SECONDS
    while True:
        result = _export_call(url, token, body)
        status = result.get("status")
        if status == "complete":
            link = (result.get("result") or {}).get("signed_url")
            if not link:
                raise BackupError("Cloudflare finished the export but returned no download link.")
            with urllib.request.urlopen(link, timeout=120) as response:
                return response.read()
        if status == "error":
            raise BackupError(f"Cloudflare export failed: {result.get('error')}")
        # Still running: an export that is not polled is cancelled, so keep asking.
        if time.monotonic() > deadline:
            raise BackupError("The export did not finish in time.")
        body = {"output_format": "polling", "current_bookmark": result.get("at_bookmark")}
        time.sleep(POLL_SECONDS)


def run_backup(bucket) -> dict:
    """Export the database and store it in the bucket; returns what was written."""
    sql = export_sql()
    if not sql.strip():
        raise BackupError("The export was empty.")
    day = datetime.now(ZoneInfo("Asia/Dubai")).strftime("%Y-%m-%d")
    name = f"backups/kenzol-{day}.sql"
    bucket.blob(name).upload_from_string(sql, content_type="application/sql")
    return {"object": name, "size": len(sql)}
