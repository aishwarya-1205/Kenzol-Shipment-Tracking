"""Read a declaration's fields from fixed places on the form, with the printed form taken out first.

The declaration is a pre-printed form: its labels, field numbers and box lines are printed in blue,
and the values are typed over it in black. When the printer is out of line a value lands on its own
label, and full-page OCR reads the two as one word ("RECEIPT No.14100", "EXPANOL INDUSTRIES" for
"EXPORT TO" + "PANOL INDUSTRIES"), so finding a value by its label fails exactly when it matters.

Here every field is read from where it sits on the form instead:

1. The page is aligned to a reference copy of the form, from whichever of its labels the full-page
   OCR did read cleanly (most of them are never printed over).
2. Only the black ink is kept: the blue labels and stamps, and the box lines, are removed.
3. Each field's area is read on its own, so a value comes out clean even where it covered its label.

Coordinates are in reference points (an A4 page 595 wide, as read_boxes gives them), measured on a
clean scan of the form.
"""
from __future__ import annotations

import re
from dataclasses import dataclass

import numpy as np

from register_fields import REFERENCE_WIDTH, Box

# Labels that are printed once on the form, and where they sit on the reference scan (top, left).
ANCHORS = {
    r"^Customs\s*Declaration": (91.2, 19.4),
    r"^NET\s*WEIGHT": (102.6, 22.0),
    r"^GROSS\s*WEIGHT": (125.5, 22.0),
    r"^MEASUREMENT": (149.3, 20.7),
    r"^CONSIGNEE\s*/\s*EXPORTERS": (103.9, 160.2),
    r"^COMMERCIAL\s*REG": (151.0, 159.4),
    r"^EXPORT\s*TO$": (174.7, 158.9),
    r"^MARKS\s*&\s*NUMBERS$": (197.2, 19.9),
    r"^PORT\s*OF\s*LOAD": (200.2, 200.8),
    r"^PORT\s*OF\s*DISCH": (225.2, 200.8),
    r"^DESTINATION$": (249.8, 200.8),
    r"^DELIVERY\s*ORDER": (107.3, 437.1),
    r"^CAR\.?\s*/\s*CAPT": (131.9, 437.9),
    r"^CARRIER'?S\s*NAME": (155.6, 437.1),
    r"^VOYAGE": (179.0, 436.2),
    r"^CURRENCY$": (277.8, 200.4),
    r"^GOODS\s*DESCRIPTION": (297.3, 393.9),
    r"^EXEMPTION\s*OF\s*DUTY": (459.7, 14.4),
    r"^CUSTOMS\s*RESTRICTIONS": (464.4, 402.0),
    r"^BENEFICIARY$": (483.9, 21.6),
    r"^CLEARING\s*AGENT$": (577.6, 207.1),
    r"^INSPECTION$": (579.3, 375.8),
    r"^REASONS\s*FOR": (592.4, 377.0),
    r"^HANDLING$": (598.8, 89.6),
    r"^STORAGE$": (609.8, 89.2),
    r"^LICEN[CS]E\s*No": (617.0, 205.8),
    r"^INSURED$": (639.9, 9.3),
    r"^TOTAL\s*FEE$": (640.8, 156.8),
    r"^PAYMENT\s*MET": (646.3, 8.0),
    r"^INSPECTOR$": (651.0, 374.9),
    r"^DEPOSIT$": (661.6, 9.3),
    r"^ROUTE$": (671.8, 206.3),
    r"^GROUP\s*SUPERVISOR": (675.1, 376.2),
    r"^OTHER\s*REMARKS": (699.7, 375.3),
    r"^EXIT\s*TRANSACTION": (731.5, 205.4),
}

# Field areas on the reference scan: (left, top, right, bottom).
CONSIGNEE_AREA = (155, 172, 434, 197)  # EXPORT TO; a long name runs on past its box
# CONSIGNEE/EXPORTERS: the exporter on a transit or export form, but the consignee on an import one,
# whose EXPORT TO box is empty. It ends above the AGENT label, whose value is often printed over it.
# It is read on its own (see read_all): put into the stacked image with the others, it changed how
# they read ("MEDU5872647" came out as "MEDU58/2647").
IMPORTER_AREA = (155, 104, 434, 127)
MARKS_AREA = (14, 200, 198, 240)
DEPOSIT_AREA = (30, 643, 152, 712)
TYPE_AREA = (160, 66, 285, 93)
DATE_AREA = (334, 69, 436, 94)
DISCHARGE_AREA = (198, 223, 336, 248)
DESTINATION_AREA = (198, 247, 336, 276)
EXIT_PORT_AREA = (202, 705, 372, 744)  # its value is often printed low, over EXIT TRANSACTION No.
AREAS = [CONSIGNEE_AREA, MARKS_AREA, DEPOSIT_AREA, TYPE_AREA, DATE_AREA, DISCHARGE_AREA, DESTINATION_AREA, EXIT_PORT_AREA]
# The lines of the deposit block, on the reference scan.
DEPOSIT_ROWS = {"method": 646.3, "deposit": 661.6, "receipt": 673.9, "cheque": 687.4, "date": 700.6}


@dataclass
class Line:
    """One line of text read in a field's area, in this page's reference points."""
    top: float
    left: float
    text: str
    score: float


class Alignment:
    """Maps the reference scan's coordinates onto this page's (an affine fit over the anchors found)."""

    def __init__(self, matrix: np.ndarray, anchors: int):
        self.matrix = matrix  # 2x3: [x, y] = matrix @ [x_ref, y_ref, 1]
        self.anchors = anchors

    def point(self, x: float, y: float) -> tuple[float, float]:
        mx, my = self.matrix @ np.array([x, y, 1.0])
        return float(mx), float(my)

    def area(self, area: tuple[float, float, float, float]) -> tuple[float, float, float, float]:
        (l, t), (r, b) = self.point(area[0], area[1]), self.point(area[2], area[3])
        return l, t, r, b

    def ref_y(self, y: float, x: float = 60) -> float:
        """A y on this page back on the reference scan (near column x)."""
        a = np.vstack([self.matrix, [0, 0, 1]])
        return float((np.linalg.inv(a) @ np.array([x, y, 1.0]))[1])


def align(boxes: list[Box], page: int) -> Alignment | None:
    """Fit this page to the reference scan from the anchors read cleanly; None if too few were."""
    pairs = []
    for pattern, (top, left) in ANCHORS.items():
        found = [b for b in boxes if b.page == page and re.search(pattern, b.text.strip(), re.I)]
        if len(found) == 1:
            pairs.append(((left, top), (found[0].left, found[0].top)))
    if len(pairs) < 4:
        return None
    ref = np.array([[x, y, 1.0] for (x, y), _ in pairs])
    got = np.array([p for _, p in pairs])
    keep = np.ones(len(pairs), bool)
    for _ in range(3):  # drop anchors that do not fit (a misread or misplaced label), then refit
        if keep.sum() < 4:
            return None
        solution, *_ = np.linalg.lstsq(ref[keep], got[keep], rcond=None)
        residual = np.linalg.norm(ref @ solution - got, axis=1)
        new_keep = residual <= max(4.0, 2.5 * float(np.median(residual[keep])))
        if (new_keep == keep).all():
            break
        keep = new_keep
    return Alignment(solution.T, int(keep.sum()))


def ink_only(image, scale: float) -> np.ndarray:
    """Part of a page with only its black ink: the blue print of the form and its box lines removed.
    `scale` is the image's pixels per reference point."""
    import cv2
    pixels = np.asarray(image.convert("RGB")).astype(np.int16)
    brightest, dullest = pixels.max(axis=2), pixels.min(axis=2)
    # A hard cut: dark and nearly grey. Keeping the ink's shades of grey let the blue field numbers
    # and Arabic captions through as noise, which cost more than the faint letters this thins.
    ink = ((brightest < 140) & (brightest - dullest < 60)).astype(np.uint8)
    long = max(int(18 * scale), 10)  # longer than any stroke of a character
    lines = cv2.morphologyEx(ink, cv2.MORPH_OPEN, cv2.getStructuringElement(cv2.MORPH_RECT, (long, 1)))
    lines |= cv2.morphologyEx(ink, cv2.MORPH_OPEN, cv2.getStructuringElement(cv2.MORPH_RECT, (1, long)))
    ink &= 1 - cv2.dilate(lines, np.ones((3, 3), np.uint8))
    return np.where(ink > 0, 0, 255).astype(np.uint8)


class ZoneReader:
    """Reads field areas of one page. `reader` is a RapidOCR engine (the converter's own).

    All the areas are read in one OCR call, stacked one under another: RapidOCR enlarges an image
    until its short side is 736 pixels before finding the text, so a thin strip read alone costs as
    much as a page, while a stack of them is about square and costs little more than one strip."""

    def __init__(self, reader, image, alignment: Alignment, areas: list[tuple[float, float, float, float]]):
        self.reader = reader
        self.alignment = alignment
        self.image = image
        self.scale = image.width / REFERENCE_WIDTH
        self.areas = areas
        self._lines: dict | None = None

    def lines(self, area_ref: tuple[float, float, float, float]) -> list[Line]:
        if self._lines is None:
            self._lines = self._read_all()
        return self._lines.get(area_ref, [])

    def _read_all(self) -> dict:
        s = self.scale
        pad = int(8 * s)  # a white margin: text touching an image's edge is often missed
        pieces = []  # (area, x0, y0, image)
        for area in self.areas:
            left, top, right, bottom = self.alignment.area(area)
            x0, y0 = max(int(left * s), 0), max(int(top * s), 0)
            crop = ink_only(self.image.crop((x0, y0, int(right * s), int(bottom * s))), s)
            if crop.size and (crop < 128).sum() >= 20:
                pieces.append((area, x0, y0, np.pad(crop, pad, constant_values=255)))
        found: dict = {area: [] for area in self.areas}
        if not pieces:
            return found
        width = max(p[3].shape[1] for p in pieces)
        offsets, rows, y = [], [], 0
        for *_, crop in pieces:
            offsets.append(y)
            rows.append(np.pad(crop, ((0, 0), (0, width - crop.shape[1])), constant_values=255))
            y += crop.shape[0]
        stack = np.vstack(rows)
        if stack.shape[0] < width:
            stack = np.pad(stack, ((0, width - stack.shape[0]), (0, 0)), constant_values=255)
        # The areas are always upright, and the orientation check turned some long lines upside down.
        # Lines are recognised one at a time: in a batch each is padded to the widest one's shape,
        # which changed how a line read depending on which other areas were read with it.
        recogniser = self.reader._load_rec_model() if hasattr(self.reader, "_load_rec_model") else None
        batch = getattr(recogniser, "rec_batch_num", None)
        try:
            if batch:
                recogniser.rec_batch_num = 1
            result = self.reader(np.stack([stack] * 3, axis=2), use_cls=False)
        finally:
            if batch:
                recogniser.rec_batch_num = batch
        if result is None or result.txts is None:
            return found
        for box, text, score in zip(result.boxes, result.txts, result.scores):
            top, left = float(min(p[1] for p in box)), float(min(p[0] for p in box))
            middle = (top + float(max(p[1] for p in box))) / 2
            i = max((i for i, o in enumerate(offsets) if o <= middle), default=None)
            if i is None or not text.strip():
                continue
            area, x0, y0, _ = pieces[i]
            found[area].append(Line(y0 / s + (top - offsets[i] - pad) / s, x0 / s + (left - pad) / s, text.strip(), float(score)))
        return {area: sorted(lines, key=lambda l: (round(l.top / 4), l.left)) for area, lines in found.items()}

    def rows(self, area_ref: tuple[float, float, float, float]) -> list[tuple[float, str]]:
        """The area's text a printed line at a time, top to bottom: (top, text). OCR splits a line
        where its words stand apart ("ACC" and "11110444"), so pieces on one line are joined."""
        rows: list[list[Line]] = []
        for line in self.lines(area_ref):
            if rows and abs(rows[-1][0].top - line.top) <= 4:
                rows[-1].append(line)
            else:
                rows.append([line])
        return [(row[0].top, " ".join(l.text for l in sorted(row, key=lambda l: l.left))) for row in rows]

    def text(self, area_ref: tuple[float, float, float, float]) -> str:
        return "\n".join(text for _, text in self.rows(area_ref))


# What OCR may still read of a label on a grey scan, where the form's print cannot be told from the ink.
# The end of a label left over before a value ("IPT No26525"): letters of RECEIPT, CHEQUE or DEPOSIT.
DEPOSIT_LABEL = re.compile(
    r"^(PAYMENT\s*MET\w*|DATE|(?:R?E?C?E?I?P?T|C?H?E?Q?U?E)\s*N[o0]\.?,?|D?E?P?O?S?I?T(?=\s|\d|$))\s*", re.I)
NUMBER = re.compile(r"^\d{2,7}(\.\d{1,2})?$")
DATE_LIKE = re.compile(r"\d{1,2}\s*[/NnIl|.\-]\s*\d{1,2}\s*[/NnIl|.\-]\s*\d{4}")


def deposit_amount(zone: ZoneReader) -> tuple[float | None, str]:
    """The DEPOSIT amount, from the block's values in order.

    The block holds, top to bottom: the payment method ("Cash/Chq", "ACC 11110444"), the amount, the
    receipt number and the date. A printer out of line moves them all a line down or up together, so
    their order is what tells them apart, not the line each one sits on."""
    values = []
    for top, text in zone.rows(DEPOSIT_AREA):
        text = DEPOSIT_LABEL.sub("", text).strip(" .:")
        text = re.sub(r"^[^\w(]+", "", text)  # a speck read before the value ("~9100")
        if not text or DATE_LIKE.search(text):
            continue
        row = min(DEPOSIT_ROWS, key=lambda r: abs(DEPOSIT_ROWS[r] - zone.alignment.ref_y(top)))
        values.append((row, text))
    numbers = [(row, text) for row, text in values if NUMBER.match(text)]
    if len(numbers) >= 2:  # the amount, then the receipt number
        row, text = numbers[0]
        return float(text), "" if row == "deposit" else "Printed a line out of place on the form, check the document"
    if len(numbers) == 1:
        row, text = numbers[0]
        method_low = any(r == "deposit" and not NUMBER.match(t) for r, t in values)
        if row == "deposit" or (row == "receipt" and method_low):
            return float(text), "" if row == "deposit" else "Printed a line out of place on the form, check the document"
    return None, ""


def consignee(zone: ZoneReader, area=None, label: str = r"^EXPORT\s*TO\b") -> str | None:
    """A name box (EXPORT TO, or CONSIGNEE/EXPORTERS): the name, joined if it wraps onto a second line."""
    text = " ".join(zone.text(area or CONSIGNEE_AREA).splitlines()).strip()
    text = re.sub(label + r"[\s:.]*", "", text, flags=re.I)  # grey scans keep the label
    words = re.sub(r"\s*\(\s*\)\s*$", "", text).split()
    # Specks and form marks read at the end of the box (" /", " 1"); a "(P2072)" code stays.
    while words and not words[-1].startswith("(") and len(re.findall(r"[A-Za-z]", words[-1])) < 2:
        words.pop()
    text = " ".join(words)
    return text if len(re.sub(r"[^A-Za-z]", "", text)) >= 3 else None


def marks(zone: ZoneReader) -> str:
    """The MARKS & NUMBERS box: containers or vehicle registrations, as lines of text."""
    return zone.text(MARKS_AREA)


def read_all(zone: ZoneReader, importer: ZoneReader | None = None) -> dict:
    """Every field area's reading, as map_to_register takes it. importer reads IMPORTER_AREA alone."""
    found = {
        "consignee": consignee(zone),
        "marks": marks(zone),
        "deposit": deposit_amount(zone),
        "type": zone.text(TYPE_AREA),
        "date": zone.text(DATE_AREA),
        "discharge": zone.text(DISCHARGE_AREA),
        "destination": zone.text(DESTINATION_AREA),
        "exit_port": zone.text(EXIT_PORT_AREA),
    }
    if importer is not None:
        found["importer"] = consignee(importer, IMPORTER_AREA, r"^CONSIGNEE\s*/?\s*EXPORTERS?\b")
    return found
