"""HTTP service behind the website's "Scan document" page. Docling needs Python and large
models, so it runs here rather than in the Cloudflare Worker.

    set SCANNER_API_KEY=<long random value>
    python -m uvicorn app:app --app-dir scanner --port 8000

Uploads are read from a temporary file that is deleted straight after. When DOCUMENTS_BUCKET is
set (as on Cloud Run), each document that scans successfully is also kept in that Cloud Storage
bucket, named by its SHA-256 so the same file scanned twice is stored once.

POST /backup stores a full SQL export of the website's database in the same bucket (see
backup.py); the website calls it every night.
"""
from __future__ import annotations

import hashlib
import logging
import os
import secrets
import tempfile
import threading
from pathlib import Path

from fastapi import FastAPI, File, Header, HTTPException, UploadFile

from backup import BackupError, run_backup
from scan import SUPPORTED_SUFFIXES, build_converter, extract, warm_up

MAX_BYTES = 20 * 1024 * 1024
CONTENT_TYPES = {
    ".pdf": "application/pdf", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg",
    ".tif": "image/tiff", ".tiff": "image/tiff", ".bmp": "image/bmp", ".webp": "image/webp",
}
BUCKET = os.environ.get("DOCUMENTS_BUCKET", "").strip()

API_KEY = os.environ.get("SCANNER_API_KEY", "").strip()
if not API_KEY:
    raise RuntimeError("Set SCANNER_API_KEY before starting the scanner service.")

app = FastAPI(title="Kenzol document scanner", docs_url=None, redoc_url=None, openapi_url=None)
converter = build_converter()
# Before the port opens, so it runs during Cloud Run's start-up (with its CPU boost), not in a scan.
try:
    warm_up(converter)
except Exception:
    logging.exception("Warm-up conversion failed; the first scan will be slower")
convert_lock = threading.Lock()  # one scan at a time: each one uses every CPU core
_bucket = None


def bucket():
    global _bucket
    if _bucket is None:
        from google.cloud import storage  # only needed where a bucket is configured
        _bucket = storage.Client().bucket(BUCKET)
    return _bucket


def check_key(given: str) -> None:
    if not secrets.compare_digest(given.encode(), API_KEY.encode()):
        raise HTTPException(401, "Invalid scanner key.")


def keep(content: bytes, suffix: str) -> dict | None:
    """Store the document in the bucket. A storage failure never fails the scan itself."""
    if not BUCKET:
        return None
    digest = hashlib.sha256(content).hexdigest()
    name = f"scans/{digest}{suffix}"
    content_type = CONTENT_TYPES.get(suffix, "application/octet-stream")
    try:
        blob = bucket().blob(name)
        if not blob.exists():
            blob.upload_from_string(content, content_type=content_type)
    except Exception:
        logging.exception("Could not store %s in %s", name, BUCKET)
        return None
    return {"id": digest, "object": name, "contentType": content_type, "size": len(content)}


@app.get("/health")
def health() -> dict:
    return {"status": "ok"}


# A plain def, so FastAPI runs the slow conversion on a worker thread.
@app.post("/scan")
def scan(file: UploadFile = File(...), x_scanner_key: str = Header(default="")) -> dict:
    check_key(x_scanner_key)

    name = Path(file.filename or "upload").name
    suffix = Path(name).suffix.lower()
    if suffix not in SUPPORTED_SUFFIXES:
        raise HTTPException(415, "Upload a PDF or an image (PNG, JPG, TIFF, BMP, WEBP).")

    content = file.file.read(MAX_BYTES + 1)
    if len(content) > MAX_BYTES:
        raise HTTPException(413, "The file is larger than 20 MB.")

    with tempfile.TemporaryDirectory() as folder:
        path = Path(folder) / f"upload{suffix}"
        path.write_bytes(content)
        with convert_lock:
            try:
                result = extract(converter, path)
            except Exception as err:
                raise HTTPException(422, "This file could not be read as a document.") from err
    result["filename"] = name
    # Only declarations and deposit receipts are kept; anything else uploaded by mistake is not stored.
    result["document"] = keep(content, suffix) if result["isDeclaration"] else None
    return result


@app.post("/backup")
def backup(x_scanner_key: str = Header(default="")) -> dict:
    check_key(x_scanner_key)
    if not BUCKET:
        raise HTTPException(503, "DOCUMENTS_BUCKET is not set, so there is nowhere to keep backups.")
    try:
        return run_backup(bucket())
    except BackupError as err:
        logging.error("Backup failed: %s", err)
        raise HTTPException(502, str(err)) from err
