"""Cut the training documents into one-line images for fine-tuning the OCR's text recognition.

    scanner/.venv/Scripts/python scanner/training/build_crops.py input/ocr-dataset

Only documents in the "train" split are used (see scripts/export-ocr-dataset.mjs); the "test" ones
stay unseen so evaluate.py can measure the trained model honestly.

Every line the text detector finds is cut out at the resolution the scanner reads it (pages are
rendered at 3x, as Docling does for OCR) and read by the current model. Then:

  - lines read with high confidence and only plain Latin characters are kept as read ("auto");
  - every line that looks like a declaration value (an Exit No, a date, a container, an exit
    port...) or holds non-Latin characters goes to review.html, where a person types what is
    actually printed, starting from a cleaned-up suggestion;
  - the rest (box numbers, stamp fragments, smudges) is left out of training.

Run again with --reclassify to re-sort the lines already cut without running the OCR.

Writes scanner/training/work/crops/*.png and work/lines.json, and work/review.html to correct the
"review" lines in a browser (its Save button downloads reviewed.json; put that file in work/).
"""
from __future__ import annotations

import html
import json
import re
import sys
from pathlib import Path

import numpy as np

SCALE = 3.0  # Docling's RapidOCR page scale
AUTO_SCORE = 0.97
PLAIN = re.compile(r"^[A-Za-z0-9 .,:;/&()\-'\"#%+*@!?]+$")
# Text that belongs to the declaration's values; worth a person's look even when read confidently.
VALUE_HINT = re.compile(r"\d+-\d+-\d+-\d+|\d{1,2}[/.\-]\d{1,2}[/.\-]\d{2,4}|[A-Z]{4}\s?\d{7}|/\s*U\.?A\.?E|EXIT|DEC|DEST|VEH|NEE\s*D|TRANSIT|EXPORT|IMPORT", re.I)
# The form's own labels, exactly as printed.
FORM_LABEL = re.compile(r"^(EXIT PORT|DEC DATE|DEC NO\.|DEC TYPE|DESTINATION|PORT OF LOADING|PORT OF DISCHARGE|EXPORT TO|"
                        r"MARKS & NUMBERS|EXIT TRANSACTION No\.|TRANSIT|TRANSIT OFFICER|PORT TYPE)$")
WORK = Path(__file__).parent / "work"


def page_images(path: Path):
    import pypdfium2
    pdf = pypdfium2.PdfDocument(str(path))
    for number, page in enumerate(pdf, start=1):
        yield number, np.array(page.render(scale=SCALE).to_pil().convert("RGB"))


def crop(image: np.ndarray, quad) -> np.ndarray:
    """The axis-aligned box around a detected line, with a little margin (as RapidOCR crops it)."""
    xs, ys = [p[0] for p in quad], [p[1] for p in quad]
    pad = 3
    top, bottom = max(int(min(ys)) - pad, 0), min(int(max(ys)) + pad, image.shape[0])
    left, right = max(int(min(xs)) - pad, 0), min(int(max(xs)) + pad, image.shape[1])
    return image[top:bottom, left:right]


def main() -> int:
    from PIL import Image
    from rapidocr import RapidOCR

    dataset = Path(sys.argv[1])
    labels = json.loads((dataset / "labels.json").read_text(encoding="utf-8"))
    if "--reclassify" in sys.argv:  # sort the lines already cut again, without running the OCR
        return finish(json.loads((WORK / "lines.json").read_text(encoding="utf-8")), labels)
    engine = RapidOCR()
    out = WORK / "crops"
    out.mkdir(parents=True, exist_ok=True)
    lines = []
    for doc, entry in labels.items():
        if entry["split"] != "train":
            continue
        path = next((dataset / "docs").glob(f"{doc}.*"))
        for page, image in page_images(path):
            result = engine(image)
            for i, (quad, text, score) in enumerate(zip(result.boxes, result.txts, result.scores)):
                piece = crop(image, quad)
                if piece.size == 0 or piece.shape[0] < 8:
                    continue
                name = f"{doc[:12]}_p{page}_{i:03d}.png"
                Image.fromarray(piece).save(out / name)
                lines.append({"image": f"crops/{name}", "doc": doc, "page": page, "read": text, "score": round(float(score), 3)})
        print(f"{doc[:8]}: {sum(1 for l in lines if l['doc'] == doc)} lines", flush=True)
    return finish(lines, labels)


def classify(line: dict) -> tuple[str, str]:
    """(status, suggested text). "auto" lines train as read; "review" lines need a person; "drop"
    lines (box numbers, stamp fragments, smudges read as stray characters) are left out of training."""
    read = line["read"]
    suggestion = _latin(read)
    if line["score"] >= AUTO_SCORE and FORM_LABEL.match(read):
        return "auto", read  # a printed label read cleanly: also what the synthetic overprints are made from
    if VALUE_HINT.search(read) or VALUE_HINT.search(suggestion):
        return "review", suggestion
    if read != suggestion and len(_letters_digits(suggestion)) >= 4:
        return "review", suggestion  # non-Latin characters in otherwise Latin text: "Γransit/6093"
    if line["score"] >= AUTO_SCORE and PLAIN.match(read) and len(read.strip()) >= 2:
        return "auto", read
    return "drop", read


# Letters from other alphabets that the OCR puts in place of Latin ones.
LOOKALIKE = str.maketrans({"Γ": "T", "Τ": "T", "Α": "A", "Β": "B", "Ε": "E", "Η": "H", "Ι": "I", "Κ": "K", "Μ": "M", "Ν": "N",
                           "Ο": "O", "Ρ": "P", "Χ": "X", "Υ": "Y", "Ζ": "Z", "А": "A", "В": "B", "Е": "E", "К": "K", "М": "M",
                           "Н": "H", "О": "O", "Р": "P", "С": "C", "Т": "T", "Х": "X", "а": "a", "е": "e", "о": "o", "р": "p",
                           "с": "c", "х": "x", "ı": "i", "ł": "l", "ø": "o", "ß": "B"})


def _latin(text: str) -> str:
    import unicodedata
    text = unicodedata.normalize("NFKD", text.translate(LOOKALIKE))
    return "".join(c for c in text if not unicodedata.combining(c) and ord(c) < 128).strip()


def _letters_digits(text: str) -> str:
    return re.sub(r"[^A-Za-z0-9]", "", text)


def finish(lines: list[dict], labels: dict) -> int:
    for line in lines:
        line["status"], line["text"] = classify(line)
    (WORK / "lines.json").write_text(json.dumps(lines, indent=1, ensure_ascii=False), encoding="utf-8")
    write_review(lines, labels)
    counts = {s: sum(1 for l in lines if l["status"] == s) for s in ("auto", "review", "drop")}
    print(f"{len(lines)} lines: {counts['auto']} kept as read, {counts['review']} to review in {WORK / 'review.html'}, {counts['drop']} left out")
    return 0


def write_review(lines: list[dict], labels: dict) -> None:
    """A page listing each line to check beside its image; Save downloads the corrections."""
    rows = []
    for index, line in enumerate(lines):
        if line["status"] != "review":
            continue
        saved = labels[line["doc"]]["values"]
        hint = " · ".join(f"{k}: {v}" for k, v in saved.items() if v not in (None, "") and k in ("Exit No", "Date", "TYPE", "Container No", "point of loading", "Destination"))
        rows.append(
            f'<tr data-i="{index}"><td><img src="{line["image"]}" alt=""></td>'
            f'<td><input value="{html.escape(line["text"])}" spellcheck="false" aria-label="Text printed in this line">'
            f'<div class="meta">read {html.escape(line["read"])} ({line["score"]:.2f})</div></td>'
            f'<td><label><input type="checkbox" class="skip"> unreadable / skip</label><div class="meta">{html.escape(hint)}</div></td></tr>'
        )
    page = f"""<!doctype html><meta charset="utf-8"><title>OCR line review</title>
<style>
body {{ font: 14px system-ui, sans-serif; margin: 24px; color: #1d2433; }}
table {{ border-collapse: collapse; width: 100%; }} td {{ border-bottom: 1px solid #e3e6ec; padding: 8px; vertical-align: top; }}
img {{ max-width: 520px; image-rendering: pixelated; background: #fff; border: 1px solid #ccd; }}
input[type=text], td input:not([type]) {{ font: 15px ui-monospace, monospace; width: 100%; padding: 6px; box-sizing: border-box; }}
.meta {{ color: #667; font-size: 12px; margin-top: 4px; }} header {{ position: sticky; top: 0; background: #fff; padding: 8px 0; }}
</style>
<header><strong>{len(rows)} lines to check.</strong> Type exactly what is printed in each image (case, spaces and punctuation as printed).
Where a value is printed over its label, type only the value. Tick "skip" for lines nobody could read.
<button id="save">Save reviewed.json</button></header>
<table>{''.join(rows)}</table>
<script>
document.getElementById("save").onclick = () => {{
  const out = [...document.querySelectorAll("tr[data-i]")].map((tr) => ({{
    i: Number(tr.dataset.i), text: tr.querySelector("td input:not([type])").value, skip: tr.querySelector(".skip").checked }}));
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([JSON.stringify(out, null, 1)], {{ type: "application/json" }}));
  a.download = "reviewed.json"; a.click();
}};
</script>"""
    (WORK / "review.html").write_text(page, encoding="utf-8")


if __name__ == "__main__":
    sys.exit(main())
