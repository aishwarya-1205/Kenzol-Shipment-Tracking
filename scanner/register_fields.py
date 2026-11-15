"""Map a scanned customs declaration and deposit receipt onto the register's columns.

Values are located by position: OCR splits the form into separate boxes, so each value is
found relative to its printed label. A column the document does not hold stays empty, for
the reviewer or the tracking API to fill in.
"""
from __future__ import annotations

import re
from dataclasses import dataclass
from datetime import datetime
from difflib import SequenceMatcher

REGISTER_COLUMNS = [
    "EST NUMBER", "Date", "Exit No", "TYPE", "CHEQUE NUMBER", "CONSIGNEE NAME", "Container No",
    "point of loading", "Destination", "Agent Name", "Shipping Line", "NO. OF CONTAINERS",
    "VESSEL ETD", "VESSEL ETA", "BL NUMBER", "CHEQUE AMOUNT", "CHEQUE DATE",
]

DATE = re.compile(r"\b(\d{2})/(\d{2})/(\d{4})\b")
EXIT_NO = re.compile(r"\b\d+-\d+-\d+-\d+-\d+-\d+\b")
CONTAINER = re.compile(r"[A-Z]{4}\d{7}")
LETTERS = re.compile(r"[A-Za-z]{3}")
REFERENCE_WIDTH = 595  # the coordinates below assume an A4 page in points; other sizes are scaled


@dataclass
class Box:
    page: int
    top: float
    left: float
    right: float
    text: str


def read_boxes(document) -> list[Box]:
    """Every OCR text box, with coordinates normalised to the reference page width."""
    boxes = []
    for item in document.texts:
        for prov in item.prov:
            page = document.pages[prov.page_no]
            scale = REFERENCE_WIDTH / page.size.width
            bbox = prov.bbox.to_top_left_origin(page.size.height)
            boxes.append(Box(prov.page_no, bbox.t * scale, bbox.l * scale, bbox.r * scale, item.text.strip()))
    return sorted(boxes, key=lambda b: (b.page, b.top, b.left))


def _labels(boxes: list[Box], label: str) -> list[Box]:
    pattern = re.compile(label, re.I)
    return [b for b in boxes if pattern.search(b.text)]


def below(boxes: list[Box], label: str, value: re.Pattern = LETTERS, max_gap: float = 26) -> Box | None:
    """The nearest box under a label, sharing its column, whose text looks like the value."""
    candidates = [
        b for a in _labels(boxes, label) for b in boxes
        if b.page == a.page and 0 < b.top - a.top <= max_gap
        and b.left < a.right + 40 and b.right > a.left
        and not re.search(label, b.text, re.I) and value.search(b.text)
    ]
    return min(candidates, key=lambda b: b.top) if candidates else None


def field_text(boxes: list[Box], label: str, value: re.Pattern = LETTERS, max_gap: float = 26) -> str | None:
    """The value printed under a label. OCR sometimes reads the label and its value as one box
    ("DEC DATE 27/10/2026", "EXIT PORT GHUAIFAT/U.A.E."), so text after the label counts too."""
    pattern = re.compile(label, re.I)
    for box in _labels(boxes, label):
        rest = box.text[pattern.search(box.text).end():].strip(" :.-")
        if rest and value.search(rest):
            return rest
    found = below(boxes, label, value, max_gap)
    return found.text if found else None


def right_of(boxes: list[Box], label: str, value: re.Pattern, max_gap: float = 90) -> Box | None:
    """The nearest box on the same line after a label, whose text looks like the value."""
    candidates = [
        b for a in _labels(boxes, label) for b in boxes
        if b.page == a.page and abs(b.top - a.top) <= 8 and 0 <= b.left - a.right <= max_gap
        and value.search(b.text)
    ]
    return min(candidates, key=lambda b: b.left) if candidates else None


def container_check_digit_ok(number: str) -> bool:
    """ISO 6346 check digit: catches most OCR misreads of a container number."""
    alphabet = "0123456789A BCDEFGHIJK LMNOPQRSTU VWXYZ".replace(" ", "?")
    total = sum(alphabet.index(char) * 2**position for position, char in enumerate(number[:10]))
    return total % 11 % 10 == int(number[10])


def containers_from(boxes: list[Box]) -> list[str]:
    """Container numbers in the MARKS & NUMBERS box; they may wrap across lines."""
    labels = _labels(boxes, r"MARKS\s*&")
    if not labels:
        return []
    label = labels[0]
    lines = [
        b.text for b in boxes
        if b.page == label.page and 0 < b.top - label.top <= 24 and b.left < label.left + 40
    ]
    joined = "".join(lines).replace(" ", "").upper()
    return list(dict.fromkeys(CONTAINER.findall(joined)))


def _iso_date(text: str) -> str | None:
    match = DATE.search(text)
    if not match:
        return None
    day, month, year = match.groups()
    try:
        return datetime(int(year), int(month), int(day)).strftime("%Y-%m-%d")
    except ValueError:
        return None


def _place(text: str) -> str:
    """'Jebel Ali Port/U.A.E.' -> 'JEBEL ALI PORT'."""
    return text.split("/")[0].strip().upper()


def _destination(text: str) -> str:
    """'Douala/CAMAROON' -> 'Douala (CAMAROON)', as the register writes it."""
    city, _, country = text.partition("/")
    return f"{city.strip()} ({country.strip().upper()})" if country.strip() else city.strip()


# Declaration types as the form prints them; anything else under DEC TYPE is a misread.
DEC_TYPE = re.compile(r"\b(transit|import|export|re-?export|internal\s+transfer|local|temporary\s+admission)\b", re.I)

# UAE exit points seen on these forms, as the form prints them. A misread exit port is matched to
# the closest one, and the note tells the reviewer what was actually read.
KNOWN_EXIT_PORTS = [
    "JEBEL ALI PORT", "KHOR AL FAKKAN", "HAMRIAH PORT DUBAI", "HAMRIYAH FREE ZONE", "GHUAIFAT",
    "KHATMAT MELAHA,SHJ", "HATTA", "AL FUJAYRAH PORT", "DUBAI DRY DOCK", "MINA KHALID", "MINA RASHID",
]


def _exit_port(text: str) -> tuple[str, str]:
    read = _place(text)
    if read in KNOWN_EXIT_PORTS:
        return read, ""
    best = max(KNOWN_EXIT_PORTS, key=lambda port: SequenceMatcher(None, read, port).ratio())
    if SequenceMatcher(None, read, best).ratio() >= 0.65:
        return best, f"Read as '{read}', check the document"
    return read, "Unclear on the scan, check the document"


AMOUNT = re.compile(r"^\d{2,7}(\.\d{1,2})?$")
LEFT_COLUMN = 120  # the deposit block's values sit in the form's first column


def _deposit(boxes: list[Box]) -> tuple[float | None, str]:
    """The DEPOSIT amount from the declaration's payment block.

    The block is DEPOSIT, RECEIPT No., CHEQUE No., DATE, one line each. Printers sometimes run a
    line low, which puts the amount on the RECEIPT No. line; that shows as "Cash/Chq", the payment
    method, sitting on the DEPOSIT line instead of its own."""
    deposit = next(iter(_labels(boxes, r"^DEPOSIT")), None)
    method = next(iter(_labels(boxes, r"PAYMENT\s*MET")), None)
    if not deposit and not method:
        return None, ""
    top = deposit.top if deposit else method.top + 10
    page = (deposit or method).page
    cheque = next((b for b in _labels(boxes, r"^CHEQUE\s*No") if b.page == page and b.top > top), None)
    bottom = cheque.top - 4 if cheque else top + 24

    values = []
    for b in boxes:
        if b.page != page or b.left > LEFT_COLUMN or not top - 6 <= b.top <= bottom:
            continue
        text = re.sub(r"^(DEPOSIT|RECEIPT\s*N\w*\.?)", "", b.text, flags=re.I).strip(" .:")
        if AMOUNT.match(text):
            values.append((b.top, float(text)))
    on_deposit_line = [v for t, v in values if abs(t - top) <= 6]
    if on_deposit_line:
        return on_deposit_line[0], ""
    shifted = any(re.search(r"cash\s*/\s*chq", b.text, re.I) and abs(b.top - top) <= 6 for b in boxes if b.page == page)
    if shifted and values:
        return values[0][1], "Printed a line low on the form, check the document"
    return None, "The deposit amount could not be read (it may be under a stamp)"


# OCR reads the slashes of a handwritten or stamped date as other characters ("27N08/2026").
LOOSE_DATE = re.compile(r"(?<!\d)(\d{1,2})\s*[/NnIl|.\-]\s*(\d{1,2})\s*[/NnIl|.\-]\s*(\d{4})(?!\d)")


def _cheque_date(boxes: list[Box], dec_date: str | None) -> tuple[str | None, str]:
    """The DATE line of the deposit block (DEPOSIT, RECEIPT No., CHEQUE No., DATE).

    Like the amount, the value is often printed between the CHEQUE No. and DATE labels, or read
    into the CHEQUE No. box itself, so anything date-like in that band of the first column counts."""
    cheque = next((b for b in _labels(boxes, r"^CHEQUE\s*N") if b.left <= LEFT_COLUMN), None)
    missing = "The cheque date could not be read; the declaration date is used until it is entered"
    if not cheque:
        return None, missing
    label = next((b for b in _labels(boxes, r"^DATE$") if b.page == cheque.page and 0 < b.top - cheque.top <= 30), None)
    bottom = (label.top if label else cheque.top + 14) + 8
    band = [b for b in boxes if b.page == cheque.page and b.left <= LEFT_COLUMN and cheque.top - 2 <= b.top <= bottom]
    for b in sorted(band, key=lambda b: b.top):
        match = LOOSE_DATE.search(b.text)
        if not match:
            continue
        day, month, year = (int(g) for g in match.groups())
        try:
            iso = datetime(year, month, day).strftime("%Y-%m-%d")
        except ValueError:
            continue
        note = "" if DATE.search(match.group()) else f"Read as '{match.group()}', check the document"
        if dec_date and abs((datetime.fromisoformat(iso) - datetime.fromisoformat(dec_date)).days) > 45:
            note = "More than 45 days from the declaration date, check the document"
        return iso, note
    return None, missing


def _receipt_amount(boxes: list[Box]) -> float | None:
    """The amount on a separate deposit receipt page, if one was scanned with the declaration."""
    for label in _labels(boxes, r"RECEIPT\s+FOR\s+DEPOSIT"):
        for b in boxes:
            if b.page == label.page and 0 < b.top - label.top <= 60 and re.fullmatch(r"\d[\d,]*\.\d{2}", b.text):
                return float(b.text.replace(",", ""))
    return None


def map_to_register(document) -> dict[str, dict]:
    """Return {column: {"value", "note"}} for every register column."""
    boxes = read_boxes(document)
    fields = {column: {"value": None, "note": ""} for column in REGISTER_COLUMNS}

    def put(column: str, value, note: str = "") -> None:
        fields[column] = {"value": value, "note": note}

    exit_no = next((m.group() for b in boxes for m in [EXIT_NO.search(b.text)] if m), None)
    put("Exit No", exit_no)

    date_text = field_text(boxes, r"DEC\s*DATE", DATE)
    put("Date", _iso_date(date_text) if date_text else None)

    type_text = field_text(boxes, r"DEC\s*TYPE", DEC_TYPE, max_gap=20)
    put("TYPE", DEC_TYPE.search(type_text).group().upper() if type_text else None)

    consignee = field_text(boxes, r"EXPORT\s*TO")
    put("CONSIGNEE NAME", re.sub(r"\s*\(\s*\)\s*$", "", consignee) if consignee else None)

    # The register records where the goods leave the UAE, which is the exit port on a transit form.
    exit_port = field_text(boxes, r"EXIT\s*PORT", max_gap=30)
    if exit_port:
        put("point of loading", *_exit_port(exit_port))
    else:
        loading = field_text(boxes, r"PORT\s*OF\s*LOADING")
        put("point of loading", _place(loading) if loading else None, "No exit port on the form; this is the port of loading" if loading else "")

    # "DESTTION" and similar misreads of the label are common.
    destination = field_text(boxes, r"\bDEST\w{0,4}ION\b")
    put("Destination", _destination(destination) if destination else None)

    containers = containers_from(boxes)
    if containers:
        bad = [c for c in containers if not container_check_digit_ok(c)]
        put("Container No", ", ".join(containers), f"Check digit failed, verify: {', '.join(bad)}" if bad else "")
        put("NO. OF CONTAINERS", len(containers))

    # The number is either its own box after the label, or read into the label box ("CHEQUE No. 22456").
    cheque = right_of(boxes, r"CHEQ\s*NO", re.compile(r"^\d{4,}$"))
    merged = next((m.group(1) for b in _labels(boxes, r"^CHEQUE\s*N") for m in [re.match(r"^CHEQUE\s*N[o0]?\W*\s*(\d{4,})$", b.text, re.I)] if m), None)
    number = cheque.text if cheque else merged
    # Stored as a number without leading zeros, matching the register (004598 -> 4598).
    put("CHEQUE NUMBER", int(number) if number else None)
    put("CHEQUE DATE", *_cheque_date(boxes, fields["Date"]["value"]))

    deposit_amount, deposit_note = _deposit(boxes)
    receipt_amount = _receipt_amount(boxes)
    if deposit_amount is not None and receipt_amount is not None and deposit_amount != receipt_amount:
        put("CHEQUE AMOUNT", deposit_amount, f"Declaration says {deposit_amount:g}, receipt says {receipt_amount:g}")
    elif deposit_amount is not None:
        put("CHEQUE AMOUNT", deposit_amount, deposit_note)
    elif receipt_amount is not None:
        put("CHEQUE AMOUNT", receipt_amount, "From the deposit receipt; not readable on the declaration")
    else:
        put("CHEQUE AMOUNT", None, deposit_note)

    if not containers and _labels(boxes, r"VEH\s*NO"):
        fields["Container No"]["note"] = "Sent by truck, no container number on the form"
    return fields
