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
import sys
from pathlib import Path

from docling.datamodel.base_models import InputFormat
from docling.datamodel.pipeline_options import PdfPipelineOptions, TableFormerMode
from docling.document_converter import DocumentConverter, ImageFormatOption, PdfFormatOption

from register_fields import map_to_register

SUPPORTED_SUFFIXES = {".pdf", ".png", ".jpg", ".jpeg", ".tif", ".tiff", ".bmp", ".webp"}


def build_converter() -> DocumentConverter:
    """Build a converter tuned for scans. Loading the models is slow, so reuse the result."""
    options = PdfPipelineOptions()
    options.do_ocr = True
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


def extract(converter: DocumentConverter, path: Path) -> dict:
    """Convert one file and return everything the callers need."""
    document = converter.convert(path).document
    return {
        "filename": path.name,
        "pages": document.num_pages(),
        "markdown": document.export_to_markdown(),
        "text": document.export_to_text(),
        "tables": [[[cell.text for cell in row] for row in table.data.grid] for table in document.tables],
        "register": map_to_register(document),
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
