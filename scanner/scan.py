"""Extract text and tables from scanned documents with Docling.

Usage:
    python scanner/scan.py input/                 # every supported file in a folder
    python scanner/scan.py input/file.pdf         # one file
    python scanner/scan.py input/ --out output/   # choose the output folder (default: output/)

Each document produces <name>.md and <name>.txt (all extracted text) and <name>.json
(the same text, plus the values mapped onto the register's columns).
"""
from __future__ import annotations

import argparse
import json
import re
import sys
import tempfile
from pathlib import Path

from docling.datamodel.base_models import InputFormat
from docling.datamodel.pipeline_options import PdfPipelineOptions, RapidOcrOptions, TableFormerMode
from docling.document_converter import DocumentConverter, ImageFormatOption, PdfFormatOption

from register_fields import (
    REFERENCE_WIDTH, _destination, container_check_digit_ok, looks_like_declaration, map_to_register, marks_from_text,
    put_containers, read_boxes,
)

SUPPORTED_SUFFIXES = {".pdf", ".png", ".jpg", ".jpeg", ".tif", ".tiff", ".bmp", ".webp"}


def build_converter(rec_model: Path | None = None) -> DocumentConverter:
    """Build a converter tuned for scans. Loading the models is slow, so reuse the result.

    `rec_model` replaces RapidOCR's text-recognition model with another ONNX one (its character
    list embedded, as PaddleOCR exports it): see evaluate.py for comparing models."""
    options = PdfPipelineOptions()
    options.do_ocr = True
    # RapidOCR on ONNX Runtime: the same reading as its PyTorch backend in about 60% of the time, and
    # OCR is nearly all of a scan's time. Named here rather than left to "auto", which silently fell
    # back to PyTorch while onnxruntime was not installed.
    options.ocr_options = RapidOcrOptions(backend="onnxruntime", rec_model_path=str(rec_model) if rec_model else None)
    # Scans have no reliable text layer, so every page is read from its image.
    options.ocr_options.force_full_page_ocr = True
    options.do_table_structure = True
    options.table_structure_options.mode = TableFormerMode.ACCURATE
    converter = DocumentConverter(
        format_options={
            InputFormat.PDF: PdfFormatOption(pipeline_options=options),
            InputFormat.IMAGE: ImageFormatOption(pipeline_options=options),
        }
    )
    # Load (and on first use, download) the models now rather than during the first scan.
    converter.initialize_pipeline(InputFormat.PDF)
    converter.initialize_pipeline(InputFormat.IMAGE)
    return converter


def warm_up(converter: DocumentConverter) -> None:
    """Run one throw-away conversion so the first real scan is not the slow one.

    Some of the models only finish loading during their first page, which made the first scan
    after the service started take a minute longer than the rest."""
    from PIL import Image, ImageDraw, ImageFont
    image = Image.new("RGB", (1240, 1754), "white")
    draw = ImageDraw.Draw(image)
    font = ImageFont.load_default(size=36)
    for i, line in enumerate(["DEC NO. 1-1-55-7-26-0000", "EXIT PORT JEBEL ALI PORT/U.A.E.", "MARKS & NUMBERS ABCU1234565"]):
        draw.text((120, 160 + 90 * i), line, fill="black", font=font)
    with tempfile.TemporaryDirectory() as folder:
        target = Path(folder) / "warm-up.png"
        image.save(target)
        converter.convert(target)


# A place as the form prints it: "Douala/CAMAROON".
PLACE_LINE = re.compile(r"^(?!DEST)[A-Za-z][^/\n]{2,40}/[A-Za-z. ]{2,30}$", re.I)


def page_image(path: Path, page_no: int, scale: float = 4.0):
    """One page of the upload as an image, at `scale` times its size in points."""
    if path.suffix.lower() == ".pdf":
        import pypdfium2
        page = pypdfium2.PdfDocument(str(path))[page_no - 1]
        return page.render(scale=scale).to_pil(), page.get_size()[0] * scale
    from PIL import Image
    image = Image.open(path)
    image.seek(page_no - 1)
    image = image.convert("RGB")
    return image, image.width


def reread_destination(converter: DocumentConverter, path: Path, boxes, fields: dict) -> None:
    """A second, closer read of the DESTINATION box when the first missed it.

    Printers often run the value over its label, and the full-page OCR then reads the two as one
    word ("DESTINCTAMAROON"). Read alone and enlarged, the box usually comes out clean. The box is
    found from the PORT OF LOADING label, which is always readable: it sits about 35-70 points below."""
    current = fields["Destination"]
    if current["value"] and "port of discharge" not in current["note"]:
        return
    loading = next((b for b in boxes if re.search(r"PORT\s*OF\s*LOAD", b.text, re.I)), None)
    if not loading:
        return
    text = read_region(converter, path, loading.page, (loading.left - 8, loading.top + 34, loading.left + 192, loading.top + 72))
    place = next((line.strip() for line in (text or "").splitlines() if PLACE_LINE.match(line.strip())), None)
    if place:
        fields["Destination"] = {"value": _destination(place), "note": "Read on a second, closer look at the DESTINATION box, check the document"}


def read_region(converter: DocumentConverter, path: Path, page: int, area: tuple[float, float, float, float]) -> str | None:
    """The text of one area of a page (left, top, right, bottom in reference points), read on its own
    and enlarged. None if it could not be read; the first reading then stands."""
    try:
        image, width = page_image(path, page)
        f = width / REFERENCE_WIDTH
        crop = image.crop(tuple(int(v * f) for v in area))
        with tempfile.TemporaryDirectory() as folder:
            target = Path(folder) / "region.png"
            crop.save(target)
            return converter.convert(target).document.export_to_text()
    except Exception:
        return None


def reread_marks(converter: DocumentConverter, path: Path, boxes, fields: dict) -> None:
    """A second, closer read of the MARKS & NUMBERS box when the first found no containers or vehicle,
    or a container number that fails its check digit.

    Full-page OCR sometimes misses the box's small print altogether, or only reads the seal numbers
    under it; read alone and enlarged it comes out whole ("EITU1348988/EITU1136696 NEED2 BIG SEAL")."""
    current = fields["Container No"]
    if current["value"] and "check digit failed" not in current["note"]:
        return
    label = next((b for b in boxes if re.search(r"MARKS\s*&", b.text, re.I)), None)
    if not label:
        return
    text = read_region(converter, path, label.page, (label.left - 6, label.top + 6, label.left + 178, label.top + 62))
    containers, vehicles = marks_from_text(text or "")
    if not containers and not vehicles:
        return
    if current["value"] and not (containers and len(containers) >= len(re.findall(r"[A-Z]{4}\d{7}", current["value"]))
                                 and all(container_check_digit_ok(c) for c in containers)):
        return  # only replace a doubtful reading with a complete, checked one
    put_containers(fields, containers, vehicles, "Read on a second, closer look at the MARKS & NUMBERS box, check the document")


def extract(converter: DocumentConverter, path: Path) -> dict:
    """Convert one file and return everything the callers need."""
    document = converter.convert(path).document
    boxes = read_boxes(document)
    declaration = looks_like_declaration(boxes)
    register = map_to_register(document)
    if declaration:
        reread_destination(converter, path, boxes, register)
        reread_marks(converter, path, boxes, register)
    return {
        "filename": path.name,
        "pages": document.num_pages(),
        "markdown": document.export_to_markdown(),
        "text": document.export_to_text(),
        "tables": [[[cell.text for cell in row] for row in table.data.grid] for table in document.tables],
        "register": register,
        "isDeclaration": declaration,
    }


def collect_files(target: Path) -> list[Path]:
    if target.is_file():
        return [target]
    return sorted(p for p in target.iterdir() if p.suffix.lower() in SUPPORTED_SUFFIXES)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("target", type=Path, help="a file, or a folder of files")
    parser.add_argument("--out", type=Path, default=Path("output"), help="output folder (default: output/)")
    args = parser.parse_args()

    if not args.target.exists():
        print(f"Not found: {args.target}", file=sys.stderr)
        return 2
    files = collect_files(args.target)
    if not files:
        print(f"No supported files in {args.target}", file=sys.stderr)
        return 2

    args.out.mkdir(parents=True, exist_ok=True)
    converter = build_converter()
    failed = 0
    for path in files:
        try:
            result = extract(converter, path)
        except Exception as err:  # keep going so one bad file does not stop the batch
            print(f"FAILED {path.name}: {err}", file=sys.stderr)
            failed += 1
            continue
        (args.out / f"{path.stem}.md").write_text(result["markdown"], encoding="utf-8")
        (args.out / f"{path.stem}.txt").write_text(result["text"], encoding="utf-8")
        (args.out / f"{path.stem}.json").write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8")
        print(f"OK {path.name}: {result['pages']} pages, {len(result['tables'])} tables -> {args.out}/{path.stem}.*")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
