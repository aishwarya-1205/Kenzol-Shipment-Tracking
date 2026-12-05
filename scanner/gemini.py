"""A second reader for declarations: Gemini on Vertex AI, looking at the scanned page itself.

The local OCR reads a value printed over its blue form label as one jumble of letters. Gemini sees
the page as an image and tells the black typing from the blue print, so it reads those values. It
is asked only for what is typed on the form, exactly as typed; the same functions as for the OCR
readings then turn that into the register's spelling (see register_from_gemini).

Configuration (environment variables):
    GEMINI_PROJECT   Google Cloud project with Vertex AI enabled (default: gcloud's current project)
    GEMINI_LOCATION  Vertex AI location (default: global)
    GEMINI_MODEL     model name (default: gemini-3.5-flash)
    GEMINI_THINKING  thinking level: minimal, low, medium or high (default: low)
    GEMINI_DISABLED  set to 1 to turn the second reader off

Credentials are the machine's Application Default Credentials (a service account on a server, or
`gcloud auth application-default login`); failing those, the signed-in gcloud user's token.
"""
from __future__ import annotations

import json
import os
import re
import subprocess
import time
from functools import lru_cache
from pathlib import Path

from register_fields import (
    EXIT_NO, REGISTER_COLUMNS, _destination, consignee_name, _exit_port, _zone_date, _zone_type, marks_from_text, put_containers,
)

MIME_TYPES = {".pdf": "application/pdf", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg",
              ".tif": "image/tiff", ".tiff": "image/tiff", ".bmp": "image/bmp", ".webp": "image/webp"}

PROMPT = """These pages are a scanned UAE customs declaration (a pre-printed form), sometimes with a deposit receipt.
The form's labels and boxes are printed in blue. The values were typed onto it in black, often
misaligned so that they run over the blue labels. Read only the black typed values, exactly as typed
(keep their spelling, punctuation and slashes; do not translate, expand or correct them). Use null
for a value that is not on the pages. Never guess a value from the form's labels.

- dec_no: the DEC NO. (like 1-1-55-7-26-5098)
- dec_date: the DEC DATE, as typed (like 15/10/2026)
- dec_type: the DEC TYPE (like Transit or Export)
- export_to: the name in the EXPORT TO box (the name only, without its address); null if the box is empty
- consignee_exporter: the company name in the CONSIGNEE/EXPORTERS box (box 6), with its code in brackets if
  one follows it; not the AGENT name printed in the box below it
- marks_and_numbers: the whole MARKS & NUMBERS box, line by line, joined with newlines
- port_of_discharge, destination, exit_port: the text in those boxes (like Douala/CAMAROON)
- deposit_amount: the amount on the DEPOSIT line of the deposit section on the declaration, as a number
- cheque_no: the cheque number (on the declaration's CHEQUE No. line, or on the deposit receipt)
- cheque_date: the cheque's date (in the deposit section or on the receipt), as typed
- receipt_amount: the amount on the deposit receipt, if one is included, as a number
"""

SCHEMA = {
    "type": "OBJECT",
    "properties": {name: {"type": kind, "nullable": True} for name, kind in [
        ("dec_no", "STRING"), ("dec_date", "STRING"), ("dec_type", "STRING"), ("export_to", "STRING"), ("consignee_exporter", "STRING"),
        ("marks_and_numbers", "STRING"), ("port_of_discharge", "STRING"), ("destination", "STRING"),
        ("exit_port", "STRING"), ("deposit_amount", "NUMBER"), ("cheque_no", "STRING"),
        ("cheque_date", "STRING"), ("receipt_amount", "NUMBER"),
    ]},
}


# "low" reads as well as the model's default on the labelled documents, in about 4 s instead of 20.
THINKING = os.environ.get("GEMINI_THINKING", "low")


def enabled() -> bool:
    return os.environ.get("GEMINI_DISABLED", "") not in ("1", "true", "yes")


def _gcloud(*args: str) -> str:
    return subprocess.run(["gcloud", *args], capture_output=True, text=True, shell=os.name == "nt", timeout=60).stdout.strip()


@lru_cache(maxsize=1)
def _client():
    from google import genai
    try:
        import google.auth
        credentials, project = google.auth.default(scopes=["https://www.googleapis.com/auth/cloud-platform"])
    except Exception:  # a developer machine signed in with gcloud only
        from google.oauth2.credentials import Credentials
        credentials, project = Credentials(_gcloud("auth", "print-access-token")), None
    project = os.environ.get("GEMINI_PROJECT") or os.environ.get("GOOGLE_CLOUD_PROJECT") or project \
        or _gcloud("config", "get-value", "project")
    location = os.environ.get("GEMINI_LOCATION", "global")
    return genai.Client(vertexai=True, project=project, location=location, credentials=credentials)


def read_declaration(path: Path) -> dict | None:
    """The typed values on the upload, as Gemini reads them; None if it could not be asked."""
    from google.genai import types
    mime = MIME_TYPES.get(path.suffix.lower())
    if not mime:
        return None
    from google.genai import errors
    for attempt in range(4):
        try:
            response = _client().models.generate_content(
                model=os.environ.get("GEMINI_MODEL", "gemini-3.5-flash"),
                contents=[types.Part.from_bytes(data=path.read_bytes(), mime_type=mime), PROMPT],
                config=types.GenerateContentConfig(
                    temperature=0, response_mime_type="application/json", response_schema=SCHEMA,
                    thinking_config=types.ThinkingConfig(thinking_level=THINKING) if THINKING else None),
            )
            return json.loads(response.text)
        except errors.APIError as err:
            if err.code == 401:
                _client.cache_clear()  # an expired gcloud token: the next attempt fetches a fresh one
            elif err.code not in (429, 500, 503):
                return None
            time.sleep(2 * 2 ** attempt)  # busy or rate-limited: wait 2, 4, 8 seconds and try again
        except Exception:  # a dropped connection or a reply that was not JSON: try once more
            time.sleep(2 * 2 ** attempt)
    return None


def _number(value) -> float | None:
    try:
        return float(str(value).replace(",", "")) if value not in (None, "") else None
    except ValueError:
        return None


def register_from_gemini(read: dict) -> dict[str, dict]:
    """Gemini's reading in the register's columns and spelling: {column: {"value", "note"}}."""
    fields = {column: {"value": None, "note": ""} for column in REGISTER_COLUMNS}
    text = lambda key: (read.get(key) or "").strip()

    def put(column, value):
        fields[column] = {"value": value, "note": ""}

    exit_no = EXIT_NO.search(text("dec_no").replace(" ", ""))
    put("Exit No", exit_no.group() if exit_no else None)
    put("Date", _zone_date(text("dec_date")))
    put("TYPE", _zone_type(text("dec_type"))[0])
    # On an import declaration the consignee is in CONSIGNEE/EXPORTERS; EXPORT TO is empty.
    name = text("consignee_exporter") if fields["TYPE"]["value"] == "IMPORT" else text("export_to")
    put("CONSIGNEE NAME", consignee_name(name))
    containers, vehicles = marks_from_text(text("marks_and_numbers"))
    put_containers(fields, containers, vehicles)
    # The form prints the exit port as "<place>/U.A.E."; printed over its label, Gemini has given a
    # wrong port ("KHORFAKKAN", "EXH/HAMRIYAH"), so only a known port written that way counts.
    if re.search(r"/\s*U\.?\s*A\.?\s*E", text("exit_port"), re.I):
        port, note = _exit_port(text("exit_port"))
        put("point of loading", None if note else port)
    place = text("destination") or text("port_of_discharge")
    put("Destination", _destination(place) if place else None)
    cheque = re.sub(r"\D", "", text("cheque_no"))
    put("CHEQUE NUMBER", int(cheque) if cheque else None)
    put("CHEQUE DATE", _zone_date(text("cheque_date")))
    # As the scanner does (register_fields): the register keeps the deposit receipt's amount.
    amount = _number(read.get("receipt_amount"))
    put("CHEQUE AMOUNT", amount if amount is not None else _number(read.get("deposit_amount")))
    return fields


# The columns Gemini is asked for, and the notes that mark a scanner reading as doubtful.
COLUMNS = ["Exit No", "Date", "TYPE", "CONSIGNEE NAME", "Container No", "point of loading", "Destination",
           "CHEQUE NUMBER", "CHEQUE AMOUNT", "CHEQUE DATE"]
DOUBTFUL = re.compile(r"check|verify|could not|not readable|read as|closer look", re.I)


def doubtful(fields: dict[str, dict]) -> list[str]:
    """The columns the scanner left blank or flagged, where a second reading can help."""
    return [c for c in COLUMNS if fields[c]["value"] in (None, "") or DOUBTFUL.search(fields[c]["note"])]


def _same(a, b) -> bool:
    plain = lambda v: re.sub(r"[^A-Z0-9.]", "", str(v).upper()) if v is not None else ""
    return plain(a) == plain(b)


def reconcile(fields: dict[str, dict], read: dict) -> None:
    """Settle the scanner's doubtful columns with Gemini's reading.

    Only doubtful columns change. Where the scanner was sure, the two disagreed 10 times on the
    labelled documents and the scanner was right each time, so a confident reading stands. A doubtful
    one stays flagged for the reviewer either way, but shows Gemini's value where the two differ:
    that settled every overprinted field it differed on."""
    second = register_from_gemini(read)
    for column in doubtful(fields):
        mine, theirs = fields[column], second[column]
        if theirs["value"] in (None, ""):
            continue
        if _same(mine["value"], theirs["value"]):
            mine["note"] = "; ".join(filter(None, [mine["note"], "a second reading (Gemini) agrees"]))
            continue
        before = mine["value"]
        if column == "Container No":
            fields["Container No"] = dict(theirs)
            if second["NO. OF CONTAINERS"]["value"] is not None:
                fields["NO. OF CONTAINERS"] = dict(second["NO. OF CONTAINERS"])
        else:
            fields[column] = {"value": theirs["value"], "note": ""}
        seen = f"The scanner read '{before}'; this is a second reading (Gemini)" if before not in (None, "") \
            else "The scanner could not read this; this is a second reading (Gemini)"
        fields[column]["note"] = "; ".join(filter(None, [fields[column]["note"], seen + ", check the document"]))
