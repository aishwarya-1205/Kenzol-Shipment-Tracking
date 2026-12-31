"""Map a scanned customs declaration and deposit receipt onto the register's columns.

Values are located by position: OCR splits the form into separate boxes, so each value is
found relative to its printed label. A column the document does not hold stays empty, for
the reviewer or the tracking API to fill in.
"""
from __future__ import annotations

import re
import unicodedata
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
EXIT_NO_TAIL = re.compile(r"(?<!\d)55-(\d)-(\d{2})-(\d{3,6})\b")
# ISO 6346: a three-letter owner code, then U, J or Z (or a letter the OCR reads for U, which the check
# digit repairs), then seven digits. "SEAL4275580", a seal number, is not a container.
CONTAINER = re.compile(r"[A-Z]{3}[UJZOVD]\d{7}")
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


def below(boxes: list[Box], label: str, value: re.Pattern = LETTERS, max_gap: float = 26, own_box: bool = False) -> Box | None:
    """The nearest box under a label, sharing its column, whose text looks like the value.

    With own_box, the value must also start inside the label's box: an empty box otherwise takes
    the next box's text, as the EXPORT TO box of an import declaration took the MARKS & NUMBERS
    line beside and below it ("VEH NO. 46339-DXB DEPOSIT FOR DUTY...")."""
    candidates = [
        b for a in _labels(boxes, label) for b in boxes
        if b.page == a.page and 0 < b.top - a.top <= max_gap
        and b.left < a.right + 40 and b.right > a.left and (not own_box or b.left >= a.left - 20)
        and not re.search(label, b.text, re.I) and value.search(b.text)
    ]
    return min(candidates, key=lambda b: b.top) if candidates else None


def field_text(boxes: list[Box], label: str, value: re.Pattern = LETTERS, max_gap: float = 26, own_box: bool = False) -> str | None:
    """The value printed under a label. OCR sometimes reads the label and its value as one box
    ("DEC DATE 27/10/2026", "EXIT PORT GHUAIFAT/U.A.E."), so text after the label counts too."""
    pattern = re.compile(label, re.I)
    for box in _labels(boxes, label):
        rest = box.text[pattern.search(box.text).end():].strip(" :.-")
        if rest and value.search(rest):
            return rest
    found = below(boxes, label, value, max_gap, own_box)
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


MARGIN_CAPTION = re.compile(r"AGENT\S*\s*USE|CLEARING\s*USE|CUSTOMS\s*BANK", re.I)


def containers_from(boxes: list[Box], page: int = 1) -> list[str]:
    """Container numbers in the MARKS & NUMBERS box; they may wrap across lines.

    OCR sometimes reads the box's value over its label, so the label is gone; then any container
    number on the declaration page counts (they are printed nowhere else on the form)."""
    labels = _labels(boxes, r"MARKS\s*&")
    if labels:
        label = labels[0]
        # The box can run to three or four lines for many containers. The form's vertical margin
        # captions ("CARRIER'S AGENT USE") sit just left of it on the same lines and must not be
        # joined in: "...TCLU" + "CARRIER'S AGENT USE" + "7350586" reads as "TUSE7350586".
        lines = [
            b.text for b in boxes
            if b.page == label.page and 0 < b.top - label.top <= 36 and label.left - 10 <= b.left < label.left + 40
            and not MARGIN_CAPTION.search(b.text)
        ]
    else:
        lines = [b.text for b in boxes if b.page == page and CONTAINER.search(b.text.replace(" ", "").upper())]
    joined = "".join(lines).replace(" ", "").upper()
    return list(dict.fromkeys(CONTAINER.findall(joined)))


VEHICLE = re.compile(r"\bVEH\w*\.?\s*N[O0]\.?\s*[:.]?\s*(.+?)(?=\s+NEED\b|\s*;|\s*\bBIG\s+SEAL|$)", re.I)
# The end of the registrations: "NEED n BIG SEAL;", or a "NEE" cut off at the end of the line.
VEHICLE_END = re.compile(r"\bNEED\b|\bNEE\s*$|;|\bBIG\s+SEAL", re.I)
# A registration as these forms print it: "18627-DXB" or "98237-AJMAN" (number, emirate) or "82-SYR-33814" (code,
# country, number), or a Jordanian plate, all digits: "60-81924", maybe followed by the country ("60-87988
# JORDAN"); its dash is required, so a stray number does not read as a plate. Only this much of each
# "/"-separated part is kept: the OCR sometimes runs the next box into the line, which put a consignee's
# name or a stray "NEE" in the vehicle number.
DIGIT_PLATE = re.compile(r"(\d{1,3})\s*-\s*(\d{3,6})(?![\d-])(?:\s+(JORDAN|IRAQ|SYRIA|KSA|OMAN|KUWAIT|LEBANON|YEMEN))?(?![A-Z])", re.I)
PLATE = re.compile(r"\d{1,3}\s*-?\s*[A-Z]{2,4}\s*-?\s*\d{3,6}(?!\d)|\d{3,6}\s*-?\s*[A-Z]{2,8}(?![A-Z\d])|" + DIGIT_PLATE.pattern, re.I)
PLATE_TAIL = re.compile(r"^[\s.:]*(N\s*E\s*E?\s*D?)?[\s.:]*$", re.I)  # a cut-off "NEED" after the last plate


def _plate(text: str) -> str:
    """'18627-DXB' -> '18627 DXB', '82-SYR-33814' -> '82 SYR 33814', '60-87988 jordan' -> '60-87988 JORDAN'."""
    digits = DIGIT_PLATE.fullmatch(text.strip())
    if digits:
        return " ".join(filter(None, [f"{digits.group(1)}-{digits.group(2)}", (digits.group(3) or "").upper()]))
    collapsed = re.sub(r"[\s-]+", "", text).upper()
    return re.sub(r"(?<=\d)(?=[A-Z])|(?<=[A-Z])(?=\d)", " ", collapsed)


def vehicles_in(text: str) -> tuple[list[str], str]:
    """Vehicle registrations of a truck export ("VEH NO: 18627-DXB NEED 1 BIG SEAL;"), as printed in
    the MARKS & NUMBERS box, and a note when part of the line did not read as a registration.
    Several may be listed, separated by "/" or ","."""
    match = VEHICLE.search(_plain(text))  # OCR sometimes reads accents in ("NÉED")
    if not match:
        return [], ""
    plates, doubtful = [], False
    for part in re.split(r"\s*[/,&]\s*", match.group(1).strip()):
        part = re.sub(r"(?<=\d-[A-Z]{2})8(?![\dA-Z])", "B", part, flags=re.I)  # "43102-DX8" for DXB
        plate = PLATE.match(part.strip(" .:"))
        if not plate:
            doubtful = doubtful or bool(re.search(r"\w", part))
            continue
        plates.append(_plate(plate.group()))
        doubtful = doubtful or not PLATE_TAIL.match(part.strip(" .:")[plate.end():])
    note = f"Read as '{match.group(1).strip()}', check the vehicle number on the document" if plates and doubtful else ""
    return list(dict.fromkeys(plates)), note


def _join_wrapped(first: str, second: str) -> str:
    """Two lines of the box as one: a registration split across them ("43102-DXB/1934" and
    "9-DXB NEED") is joined without a space."""
    tight = re.search(r"[\d/-]$", first) and re.match(r"[\d-]", second)
    return first + ("" if tight else " ") + second


def vehicles_from(boxes: list[Box], page: int = 1) -> tuple[list[str], str]:
    for b in boxes:
        if b.page != page or not VEHICLE.search(b.text):
            continue
        text = b.text
        if not VEHICLE_END.search(text):
            # The list can wrap onto the next line of the box, under this one.
            following = next((n for n in boxes if n.page == page and 6 < n.top - b.top <= 20
                              and abs(n.left - b.left) <= 20 and not MARGIN_CAPTION.search(n.text)), None)
            if following:
                text = _join_wrapped(text, following.text)
        plates, note = vehicles_in(text)
        if plates:
            return plates, note
    return [], ""


def marks_from_text(text: str) -> tuple[list[str], list[str]]:
    """Containers and vehicles in a separate, closer reading of the MARKS & NUMBERS box alone.
    Vehicles are returned only when every part of the line read cleanly as a registration."""
    containers = list(dict.fromkeys(CONTAINER.findall(re.sub(r"\s+", "", text).upper())))
    vehicles = []
    if not containers:
        lines = [line.strip() for line in text.splitlines() if line.strip()]
        for i, line in enumerate(lines):
            if not VEHICLE.search(line):
                continue
            if not VEHICLE_END.search(line) and i + 1 < len(lines):
                line = _join_wrapped(line, lines[i + 1])
            plates, note = vehicles_in(line)
            if plates and not note:
                vehicles = plates
            break
    if not containers and not vehicles:
        # The "VEH NO:" may be cut off: "44096-DXB NEED 1 BIG SEAL;". Only truck exports ask for seals
        # this way, so registrations ("44096-DXB") before NEED count.
        for line in text.splitlines():
            match = re.match(r"^\s*(.+?)\s+NEE\s*D\b", line, re.I)
            plates = [re.sub(r"\s*-\s*", " ", p).strip(" .:").upper() for p in re.split(r"\s*[/,&]\s*", match.group(1))] if match else []
            plates = [p for p in plates if re.fullmatch(r"\d{2,6} ?[A-Z]{2,6}|\d{2,3} [A-Z]{2,4} \d{3,6}", p)]
            if plates:
                vehicles = list(dict.fromkeys(plates))
                break
    return containers, vehicles


def put_containers(fields: dict, containers: list[str], vehicles: list[str], note: str = "") -> None:
    """Fill Container No and NO. OF CONTAINERS, checking each number's check digit."""
    if vehicles:
        # Truck exports: the register keeps the vehicle registration in the container column,
        # written "VEHICLE NO. 18627 DXB" as in its earlier rows.
        fields["Container No"] = {"value": ", ".join(f"VEHICLE NO. {v}" for v in vehicles),
                                  "note": "; ".join(filter(None, ["Sent by truck: this is the vehicle registration, there is no container", note]))}
    if containers:
        notes, fixed = [], []
        for number in containers:
            if container_check_digit_ok(number):
                fixed.append(number)
                continue
            repaired = repair_container(number, containers)
            notes.append(f"read as {number}, corrected to {repaired} by its check digit" if repaired else f"check digit failed for {number}")
            fixed.append(repaired or number)
        fixed = list(dict.fromkeys(fixed))
        fields["Container No"] = {"value": ", ".join(fixed), "note": "; ".join(filter(None, [("Verify: " + "; ".join(notes)) if notes else "", note]))}
        fields["NO. OF CONTAINERS"] = {"value": len(fixed), "note": ""}


# Letters OCR confuses in a container's owner code ("SOBU" for "SUDU").
LOOKALIKES = {"O": "UDQC", "U": "OVD", "D": "OB", "B": "DER", "Q": "O", "C": "OG", "G": "C", "I": "LTJ",
              "L": "I", "T": "I", "J": "I", "E": "BF", "F": "E", "V": "U", "M": "N", "N": "M", "R": "B"}


def repair_container(number: str, others: list[str]) -> str | None:
    """A misread owner code fixed by the check digit, when exactly one fix fits.

    Up to two letters may be swapped for their lookalikes. About one code in ten passes the check
    by chance, so a fix counts only if it is the sole candidate sharing its owner code with another
    container on the same form; otherwise the number is left as read and flagged."""
    code, digits = number[:4], number[4:]
    one, two = set(), set()
    for i, a in enumerate(code):
        for x in LOOKALIKES.get(a, ""):
            first = code[:i] + x + code[i + 1:]
            one.add(first)
            for j in range(i + 1, 4):
                for y in LOOKALIKES.get(first[j], ""):
                    two.add(first[:j] + y + first[j + 1:])
    valid = lambda codes: {c + digits for c in codes if c[3] in "UJZ" and container_check_digit_ok(c + digits)}
    owners = {o[:4] for o in others if o != number and container_check_digit_ok(o)}
    shared = [c for c in valid(one | two) if c[:4] in owners]
    return shared[0] if len(shared) == 1 else None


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


UAE = re.compile(r"^U\.?\s*A\.?\s*E\.?$", re.I)
# Spellings the forms use for places in the UAE, and the register's name for each.
UAE_SPELLINGS = [
    (r"\bF\.?\s*Z(ONE)?\b\.?", "FREE ZONE"),       # "JEBEL ALI F.ZONE"
    (r"\bJEBELALI\b", "JEBEL ALI"),
    (r"\bUMM\s*AL\s*Q\w*N\b", "UMM AL QUWAIN"),   # Qaiwain, Quwain, Quaiwain
]


def _uae_place(place: str) -> str:
    """A place in the UAE as the register names it: 'Jebelali F.Zone' -> 'JEBEL ALI FREE ZONE'."""
    place = re.sub(r"\s+", " ", place.upper()).strip()
    for spelling, name in UAE_SPELLINGS:
        place = re.sub(spelling, name, place)
    return place


def _destination(text: str) -> str:
    """'Douala/CAMAROON' -> 'Douala (CAMAROON)', as the register writes it; a place in the UAE
    by its name alone ('Umm al Qaiwain/U.A.E.' -> 'UMM AL QUWAIN')."""
    city, _, country = text.partition("/")
    if UAE.match(country.strip()):
        return _uae_place(city)
    return f"{city.strip()} ({country.strip().upper()})" if country.strip() else city.strip()


def consignee_name(name: str | None) -> str | None:
    """The consignee's name as the register keeps it: without a customs code in brackets after it
    ('PANOL INDUSTRIES RMC FZE. (P2072)' -> 'PANOL INDUSTRIES RMC FZE.'). The code is often misread,
    and the name alone finds the company."""
    if not name:
        return name
    name = re.sub(r"(\s*\([^()]*\d[^()]*\)|\s*\(\s*\))+\s*$", "", re.sub(r"\s+", " ", name)).strip()
    return name or None


# Declaration types as the form prints them; anything else under DEC TYPE is a misread.
DEC_TYPE = re.compile(r"\b(transit|import|export|re-?export|internal\s+transfer|local|temporary\s+admission)\b", re.I)

DEC_TYPES = ["TRANSIT", "IMPORT", "EXPORT", "REEXPORT", "INTERNAL TRANSFER", "LOCAL", "TEMPORARY ADMISSION"]


def _plain(text: str) -> str:
    """Accented letters as plain ones: the OCR sometimes reads "Transit" as "Třansit"."""
    return "".join(c for c in unicodedata.normalize("NFKD", text) if not unicodedata.combining(c))


def _dec_type(boxes: list[Box]) -> tuple[str | None, str]:
    """The DEC TYPE box, read exactly or as the closest declaration type ("Exopot" is EXPORT)."""
    text = field_text(boxes, r"DEC\s*TYPE", DEC_TYPE, max_gap=20)
    if text:
        return DEC_TYPE.search(text).group().upper(), ""
    text = field_text(boxes, r"DEC\s*TYPE", LETTERS, max_gap=20)
    word = _letters(_plain(text or ""))
    if len(word) < 4:
        return None, ""
    score, best = max((SequenceMatcher(None, word, _letters(t)).ratio(), t) for t in DEC_TYPES)
    if score >= 0.7:
        return best.replace("REEXPORT", "RE-EXPORT"), f"Read as '{text}', check the document"
    return None, ""


# UAE exit points seen on these forms, as the form prints them. A misread exit port is matched to
# the closest one, and the note tells the reviewer what was actually read.
KNOWN_EXIT_PORTS = [
    "JEBEL ALI PORT", "KHOR AL FAKKAN", "HAMRIAH PORT DUBAI", "HAMRIYAH FREE ZONE", "GHUAIFAT",
    "KHATMAT MELAHA,SHJ", "HATTA", "HATTA CUSTOMS", "AL FUJAYRAH PORT", "AL FUJAYRAH PORT (AIR/SEA)", "DUBAI DRY DOCK",
    "MINA KHALID", "MINA RASHID", "KHORFAKKAN PORT", "KHATMAT MALEHA (SOHAR)",
]


_letters = lambda text: re.sub(r"[^A-Z]", "", text.upper())


def _port_letters(read: str) -> str:
    """The letters of a misread exit port, without what the printer ran into it.

    The value is often printed over its own label, so the reading starts with the EXIT of "EXIT
    PORT" ("EXHardyabAre@Zote" for HAMRIYAH FREE ZONE) and may end with the "No." of the EXIT
    TRANSACTION No. label below it ("EXGHHANFATCYIANFNO." for GHUAIFAT)."""
    text = read.upper()
    if not text.startswith("EXIT"):
        text = re.sub(r"^E[XK]?(?=[A-Z])", "", text)
    text = re.sub(r"[.\-\s]*N[O0]\.?$", "", text)
    text = re.sub(r"U\.?\s*A\.?\s*E\.?$", "", text.rstrip(". "))
    return _letters(text)


def _exit_port(text: str) -> tuple[str, str]:
    read = _place(text)
    if read in KNOWN_EXIT_PORTS:
        return read, ""
    letters = _port_letters(read)
    scored = sorted(((SequenceMatcher(None, letters, _letters(port)).ratio(), port) for port in KNOWN_EXIT_PORTS), reverse=True)
    score, best = scored[0]
    # Spellings of one place (KHOR AL FAKKAN, KHORFAKKAN PORT) share their first letters; the runner-up
    # is the best other place, and the match counts only if it is clearly ahead of it.
    rival = next((s for s, port in scored[1:] if _letters(port)[:4] != _letters(best)[:4]), 0)
    if score >= 0.9 or (score >= 0.5 and score - rival >= 0.08):
        return best, f"Read as '{read}', check the document"
    return read, "Unclear on the scan, check the document"


AMOUNT = re.compile(r"^\d{2,7}(\.\d{1,2})?$")
LEFT_COLUMN = 120  # the deposit block's values sit in the form's first column


def _deposit(boxes: list[Box]) -> tuple[float | None, str]:
    """The DEPOSIT amount from the declaration's payment block.

    The block is DEPOSIT, RECEIPT No., CHEQUE No., DATE, one line each. Printers sometimes run a
    line low, which puts the amount on the RECEIPT No. line, often printed over the label itself
    ("RECEIPT No.14100"). That shows as "Cash/Chq", the payment method, sitting on the DEPOSIT line
    instead of its own, or as the receipt number moved down onto the CHEQUE No. line, which the
    declaration otherwise leaves empty ("CHEQUE No. 28242")."""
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
    if cheque and not shifted:
        # The receipt number (a plain number, not the cheque date) read into or beside the CHEQUE No. label.
        on_cheque_line = [b for b in boxes if b.page == page and b.left <= LEFT_COLUMN and abs(b.top - cheque.top) <= 6]
        shifted = any(re.fullmatch(r"\d{4,7}", re.sub(r"^CHEQUE\s*N\w*\.?", "", b.text, flags=re.I).strip(" .:"))
                      for b in on_cheque_line)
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


@dataclass
class Receipt:
    """The separate deposit receipt page, when it was scanned with the declaration."""
    amount: float | None = None
    cheque_date: str | None = None
    entry: str | None = None  # "6043" from "Transit/6043": the last part of its declaration's Exit No


def _receipt(boxes: list[Box]) -> Receipt | None:
    label = next(iter(_labels(boxes, r"RECEIPT\s+FOR\s+DEPOSIT")), None)
    if not label:
        return None
    page = [b for b in boxes if b.page == label.page]
    receipt = Receipt()
    receipt.amount = next((float(b.text.replace(",", "")) for b in page
                           if 0 < b.top - label.top <= 60 and re.fullmatch(r"\d[\d,]*\.\d{2}", b.text)), None)
    date_text = field_text(page, r"Cheq\s*Date", DATE) or (lambda b: b.text if b else None)(right_of(page, r"Cheq\s*Date", DATE))
    receipt.cheque_date = _iso_date(date_text) if date_text else None
    receipt.entry = next((m.group(1) for b in page for m in [re.search(r"\b(?:Transit|Import|Export|Re-?export)\s*/\s*(\d+)\b", b.text, re.I)] if m), None)
    return receipt


# The declaration's identity labels; a document showing none of them is something else.
DECLARATION_LABELS = [r"DEC\s*NO", r"DEC\s*TYPE", r"Customs\s*Declaration", r"EXPORT\s*TO", r"EXIT\s*PORT", r"MARKS\s*&", r"RECEIPT\s+FOR\s+DEPOSIT"]


def looks_like_declaration(boxes: list[Box]) -> bool:
    return any(EXIT_NO.search(b.text) for b in boxes) or sum(bool(_labels(boxes, label)) for label in DECLARATION_LABELS) >= 2


def _dec_date(boxes: list[Box]) -> str | None:
    """The DEC DATE box. OCR often garbles its label ("D�C DATE"), so after the label, a date
    printed on the header line beside DEC NO. (the box to its left) counts too."""
    text = field_text(boxes, r"D.?C\s*DATE", DATE)
    if text:
        return _iso_date(text)
    dec_no = next(iter(_labels(boxes, r"^DEC\s*NO")), None)
    if dec_no:
        for b in boxes:
            if b.page == dec_no.page and b.right <= dec_no.left + 4 and b.left > dec_no.left - 140 and -6 <= b.top - dec_no.top <= 18:
                if DATE.search(b.text):
                    return _iso_date(b.text)
    return None


# Columns where a reading from the form's own area (zones.py) wins over the one found beside the
# label when both were read and differ; elsewhere it only fills a column the label reading left empty.
ZONE_FIRST: set[str] = set()


def _zone_type(text: str) -> tuple[str | None, str]:
    """The DEC TYPE area: a declaration type, exactly or as the closest one ("Exopot" is EXPORT)."""
    match = DEC_TYPE.search(_plain(text))
    if match:
        return match.group().upper(), ""
    for line in text.splitlines():
        word = _letters(_plain(re.sub(r"^\W*(Customs)?\s*DEC\s*TYPE", "", line, flags=re.I)))
        if len(word) >= 4:
            score, best = max((SequenceMatcher(None, word, _letters(t)).ratio(), t) for t in DEC_TYPES)
            if score >= 0.7:
                return best.replace("REEXPORT", "RE-EXPORT"), f"Read as '{line.strip()}', check the document"
    return None, ""


def _zone_date(text: str) -> str | None:
    match = LOOSE_DATE.search(text)
    if not match:
        return None
    day, month, year = (int(g) for g in match.groups())
    try:
        return datetime(year, month, day).strftime("%Y-%m-%d")
    except ValueError:
        return None


def _zone_place(text: str) -> str | None:
    """The place in a port or destination area: the line written "<place>/<country>"."""
    lines = [line.strip(" .:") for line in text.splitlines() if line.strip()]
    return next((line for line in lines if re.search(r"[A-Za-z]{3}.*/\s*[A-Za-z]", line)), None)


def map_to_register(document, zone: dict | None = None) -> dict[str, dict]:
    return register_from_boxes(read_boxes(document), zone)


def register_from_boxes(boxes: list[Box], zone: dict | None = None) -> dict[str, dict]:
    """Return {column: {"value", "note"}} for every register column.

    `zone` holds what was read from the field areas with the printed form taken out (zones.read_all).
    Those readings come out clean where a value was printed over its label, but taking the form out
    also thins some letters. So the deposit amount and a complete MARKS & NUMBERS reading are taken
    from them first, while for the other columns they fill in only what the label readings missed
    (measured on the labelled documents with evaluate.py; see ZONE_FIRST)."""
    zone = zone or {}
    fields = {column: {"value": None, "note": ""} for column in REGISTER_COLUMNS}

    def put(column: str, value, note: str = "") -> None:
        fields[column] = {"value": value, "note": note}

    if not looks_like_declaration(boxes):
        put("Exit No", None, "This does not look like a customs declaration or deposit receipt. Check that the right file was chosen.")
        return fields

    exit_box = next((b for b in boxes if EXIT_NO.search(b.text)), None)
    exit_no = EXIT_NO.search(exit_box.text).group() if exit_box else None
    put("Exit No", exit_no, "" if exit_no else "Could not be read; type it from the DEC NO. box")
    if not exit_no:
        # Printed over its label, "DEC NO. 1-1-55-2-26-27583" reads as "DEC1N9-55-2-26-27583". Every
        # Exit No on these forms starts 1-1-55-, so the rest is enough.
        loose = next(((b, m) for b in boxes for m in [EXIT_NO_TAIL.search(b.text)] if m), None)
        if loose:
            exit_box, match = loose
            exit_no = f"1-1-55-{match.group(1)}-{match.group(2)}-{match.group(3)}"
            put("Exit No", exit_no, f"Read as '{match.group()}' over its label, check the document")
    page = exit_box.page if exit_box else min((b.page for b in boxes), default=1)

    put("Date", _dec_date(boxes))

    put("TYPE", *_dec_type(boxes))

    # The consignee is the EXPORT TO box on a transit or export declaration. On an import one that
    # box is empty and the consignee is in CONSIGNEE/EXPORTERS (which on the others is the exporter).
    importing = fields["TYPE"]["value"] == "IMPORT"
    label, zone_key, box = (r"CONSIGNEE\s*/\s*EXPORT\w*", "importer", "CONSIGNEE/EXPORTERS") if importing else (r"EXPORT\s*TO", "consignee", "EXPORT TO")
    consignee = field_text(boxes, label, own_box=True)
    consignee = consignee_name(consignee)
    # Read beside its label the name comes out cleaner; the form's own area stands in when the
    # value was printed over the label and that reading failed.
    if consignee or not zone.get(zone_key):
        put("CONSIGNEE NAME", consignee, "" if consignee else f"Could not be read; type it from the {box} box")
    else:
        put("CONSIGNEE NAME", consignee_name(zone[zone_key]), f"Printed over its label; read from the {box} box, check the document")

    # The register records where the goods leave the UAE, which is the exit port on a transit form.
    # OCR misreads the label too ("EXIT POAT"). Failing that, the exit port is the only place in the
    # lower half of the form written as "<place>/U.A.E.".
    exit_port = field_text(boxes, r"EXIT\s*P[O0Q]\w{1,3}\b(?!\s*TRANS)", max_gap=30)
    unlabelled = None if exit_port else next(
        (b.text for b in boxes if b.page == page and b.top > 500 and re.search(r"/\s*U\.?\s*A\.?\s*E", b.text, re.I)), None)
    if exit_port:
        put("point of loading", *_exit_port(exit_port))
    elif unlabelled:
        port, note = _exit_port(unlabelled)
        put("point of loading", port, note or "The EXIT PORT label was not readable; check this is the exit port")
    else:
        loading = field_text(boxes, r"PORT\s*OF\s*LOADING")
        put("point of loading", _place(loading) if loading else None, "No exit port on the form; this is the port of loading" if loading else "")

    # "DESTTION" and similar misreads of the label are common.
    destination = field_text(boxes, r"\bDEST\w{0,4}ION\b")
    if destination:
        put("Destination", _destination(destination))
    else:
        # When the DESTINATION box is unreadable, the port of discharge (usually the same place) stands in.
        discharge = field_text(boxes, r"PORT\s*OF\s*DISCH\w*")
        put("Destination", _destination(discharge) if discharge else None,
            "Not readable on the scan; this is the port of discharge, check the document" if discharge
            else "Could not be read; type it from the DESTINATION box")

    def use_zone(column: str, value, note: str, box: str) -> None:
        """A reading from the column's own area of the form: it fills the column if the label
        reading found nothing, and wins over it in the ZONE_FIRST columns."""
        current = fields[column]["value"]
        if value is None or value == current:
            return
        if current is None:
            put(column, value, note or f"Read from the {box} box with the printed form taken out, check the document")
        elif column in ZONE_FIRST:
            put(column, value, note or f"Read as '{current}' beside its label and '{value}' in the {box} box, check the document")

    if zone.get("type"):
        use_zone("TYPE", *_zone_type(zone["type"]), "DEC TYPE")
    if zone.get("date"):
        use_zone("Date", _zone_date(zone["date"]), "", "DEC DATE")
    exit_line = _zone_place(zone.get("exit_port") or "")
    if exit_line:
        use_zone("point of loading", *_exit_port(exit_line), "EXIT PORT")
    destination_line = _zone_place(zone.get("destination") or "")
    if destination_line:
        use_zone("Destination", _destination(destination_line), "", "DESTINATION")
    elif _zone_place(zone.get("discharge") or "") and not fields["Destination"]["value"]:
        put("Destination", _destination(_zone_place(zone["discharge"])),
            "Not readable on the scan; this is the port of discharge, check the document")

    containers = containers_from(boxes, page)
    vehicles, vehicle_note = ([], "") if containers else vehicles_from(boxes, page)
    if zone.get("marks"):
        # marks_from_text gives vehicles only from a line that read cleanly.
        zone_containers, zone_vehicles = marks_from_text(zone["marks"])
        if zone_containers and all(container_check_digit_ok(c) for c in zone_containers) and len(zone_containers) >= len(containers):
            containers, vehicles, vehicle_note = zone_containers, [], ""
        elif zone_vehicles and not zone_containers and not containers and len(zone_vehicles) >= len(vehicles):
            vehicles, vehicle_note = zone_vehicles, ""
    put_containers(fields, containers, vehicles, vehicle_note)

    receipt = _receipt(boxes)

    # The number is either its own box after the label, or read into the label box ("CHEQUE No. 22456").
    # The declaration itself rarely prints it: it is on the deposit receipt ("Cheq No. 004644").
    cheque = right_of(boxes, r"CHEQ\s*NO", re.compile(r"^\d{4,}$"))
    merged = next((m.group(1) for b in _labels(boxes, r"^CHEQUE\s*N") for m in [re.match(r"^CHEQUE\s*N[o0]?\W*\s*(\d{4,})$", b.text, re.I)] if m), None)
    number = cheque.text if cheque else merged
    # Stored as a number without leading zeros, matching the register (004598 -> 4598).
    put("CHEQUE NUMBER", int(number) if number else None,
        "" if number else "Not printed on the declaration; it is on the deposit receipt" + ("" if receipt else ", which was not scanned with it"))

    cheque_date, cheque_note = _cheque_date(boxes, fields["Date"]["value"])
    if receipt and receipt.cheque_date:
        if not cheque_date:
            cheque_date, cheque_note = receipt.cheque_date, "From the deposit receipt"
        elif receipt.cheque_date != cheque_date:
            cheque_note = f"Declaration says {cheque_date}, receipt says {receipt.cheque_date}, check the document"
    put("CHEQUE DATE", cheque_date, cheque_note)

    if not fields["Date"]["value"] and cheque_date:
        put("Date", cheque_date, "The declaration date could not be read; this is the cheque date (usually the same day), check the document")
    elif not fields["Date"]["value"]:
        fields["Date"]["note"] = "Could not be read; type it from the DEC DATE box"

    deposit_amount, deposit_note = _deposit(boxes)
    zone_amount, zone_note = zone.get("deposit") or (None, "")
    if zone_amount is not None:
        if deposit_amount is not None and deposit_amount != zone_amount:
            zone_note = f"Read as {zone_amount:g} here and {deposit_amount:g} beside its label, check the document"
        deposit_amount, deposit_note = zone_amount, zone_note
    receipt_amount = receipt.amount if receipt else None
    # The register keeps what the deposit receipt says: on all 45 labelled documents with a receipt
    # the two agreed, and where a declaration's DEPOSIT line differs (28576 against a receipt and
    # register of 14200) the receipt was right.
    if deposit_amount is not None and receipt_amount is not None and deposit_amount != receipt_amount:
        put("CHEQUE AMOUNT", receipt_amount, f"From the deposit receipt; the declaration says {deposit_amount:g}, check the document")
    elif receipt_amount is not None:
        put("CHEQUE AMOUNT", receipt_amount, deposit_note if deposit_amount is not None else "From the deposit receipt; not readable on the declaration")
    elif deposit_amount is not None:
        put("CHEQUE AMOUNT", deposit_amount, deposit_note)
    else:
        put("CHEQUE AMOUNT", None, deposit_note)

    # A receipt scanned with the wrong declaration.
    if receipt and receipt.entry and exit_no and receipt.entry.lstrip("0") != exit_no.rsplit("-", 1)[-1].lstrip("0"):
        mismatch = f"The deposit receipt is for declaration {receipt.entry}, not {exit_no}; check the pages belong together"
        for column in ("CHEQUE NUMBER", "CHEQUE AMOUNT"):
            fields[column]["note"] = mismatch

    if not containers and not vehicles and _labels(boxes, r"VEH\w*\.?\s*N[O0]"):
        fields["Container No"]["note"] = "Sent by truck, but the vehicle number could not be read; type it from MARKS & NUMBERS"
    return fields
