"""Score the scanner against documents whose register values a person has checked.

Every scan is reviewed before it is saved, and the documents table links each stored file to the
row it was saved to, so those rows are the right answers for their documents. This script reads the
documents again and reports, column by column, how many values come out right, wrong or blank.
Run it before changing the OCR (a new recognition model, other settings) and after; a change is
only worth deploying if it does not lose anything.

    python scanner/evaluate.py input/ocr-dataset                      # the deployed setup
    python scanner/evaluate.py input/ocr-dataset --rec-model rec.onnx # another recognition model
    python scanner/evaluate.py input/ocr-dataset --split test         # only the held-out documents

The dataset folder holds docs/<document id>.pdf and labels.json, made by scripts/export-ocr-dataset.mjs.
Results go to <dataset>/results/<name>.json, so two runs can be compared with --compare.
"""
from __future__ import annotations

import argparse
import json
import re
import sys
import time
from pathlib import Path

COLUMNS = [
    "Exit No", "Date", "TYPE", "CONSIGNEE NAME", "Container No", "NO. OF CONTAINERS", "point of loading",
    "Destination", "CHEQUE NUMBER", "CHEQUE AMOUNT", "CHEQUE DATE",
]
NUMERIC = {"CHEQUE AMOUNT", "CHEQUE NUMBER", "NO. OF CONTAINERS"}


def normalise(column: str, value) -> str:
    """The part of a value that must match. Spacing, punctuation and case do not count, and a list
    of containers is compared as a set; a truck's registration is compared by its digits."""
    if value is None:
        return ""
    text = str(value).upper().strip()
    if column == "Container No":
        containers = re.findall(r"[A-Z]{4}\d{7}", text.replace(" ", ""))
        return ",".join(sorted(set(containers or re.findall(r"\d{4,6}", text))))
    if column in NUMERIC:
        try:
            return str(int(float(text.replace(",", ""))))
        except ValueError:
            return text
    return re.sub(r"[^A-Z0-9]", "", text)


def score(labels: dict, results: dict) -> dict:
    """{column: {"right", "wrong", "blank", "unlabelled", "misses": [...]}}"""
    report = {c: {"right": 0, "wrong": 0, "blank": 0, "unlabelled": 0, "misses": []} for c in COLUMNS}
    for doc, truth in labels.items():
        if doc not in results:
            continue
        got = results[doc]
        for column in COLUMNS:
            want, have = normalise(column, truth.get(column)), normalise(column, got.get(column))
            entry = report[column]
            if not want:
                entry["unlabelled"] += 1
            elif have == want:
                entry["right"] += 1
            else:
                entry["blank" if not have else "wrong"] += 1
                entry["misses"].append({"doc": doc, "read": got.get(column), "saved": truth.get(column)})
    return report


def print_report(report: dict, name: str) -> None:
    right = sum(r["right"] for r in report.values())
    labelled = sum(r["right"] + r["wrong"] + r["blank"] for r in report.values())
    print(f"\n{name}: {right}/{labelled} labelled values right ({100 * right / max(labelled, 1):.1f}%)")
    print(f"  {'column':18} right  wrong  blank")
    for column, r in report.items():
        print(f"  {column:18} {r['right']:5}  {r['wrong']:5}  {r['blank']:5}")
    for column, r in report.items():
        for miss in r["misses"]:
            print(f"  - {column}: {miss['doc'][:8]} read {str(miss['read'])[:50]!r}, saved {str(miss['saved'])[:50]!r}")


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("dataset", type=Path)
    parser.add_argument("--rec-model", type=Path, help="an ONNX text-recognition model to use instead of RapidOCR's")
    parser.add_argument("--name", help="name for the results file (default: the model's name, or 'default')")
    parser.add_argument("--split", choices=["all", "train", "test"], default="all")
    parser.add_argument("--compare", nargs=2, metavar=("A", "B"), help="compare two saved results instead of scanning")
    args = parser.parse_args()

    labels_file = json.loads((args.dataset / "labels.json").read_text(encoding="utf-8"))
    labels = {doc: dict(entry["values"]) for doc, entry in labels_file.items() if args.split in ("all", entry.get("split"))}
    # Register values known to be wrong (checked against the document), as {doc id: {column: value}}.
    corrections_file = args.dataset / "corrections.json"
    if corrections_file.exists():
        for doc, values in json.loads(corrections_file.read_text(encoding="utf-8")).items():
            if doc in labels:
                labels[doc].update({k: v for k, v in values.items() if not k.startswith("_")})
    results_dir = args.dataset / "results"

    if args.compare:
        runs = [json.loads((results_dir / f"{name}.json").read_text(encoding="utf-8")) for name in args.compare]
        reports = [score(labels, run["fields"]) for run in runs]
        for name, report in zip(args.compare, reports):
            print_report(report, name)
        print("\nChanged values:")
        for doc in labels:
            for column in COLUMNS:
                a, b = (normalise(column, run["fields"].get(doc, {}).get(column)) for run in runs)
                want = normalise(column, labels[doc].get(column))
                if a != b and want:  # a column the register left blank says nothing either way
                    verdict = "better" if b == want else "worse" if a == want else "different"
                    print(f"  {verdict:9} {column}: {doc[:8]} {a!r} -> {b!r} (saved {want!r})")
        return 0

    from scan import build_converter, extract, warm_up  # slow to import; not needed for --compare
    name = args.name or (args.rec_model.stem if args.rec_model else "default")
    converter = build_converter(args.rec_model)
    warm_up(converter)
    fields, seconds = {}, {}
    for doc in labels:
        path = next((args.dataset / "docs").glob(f"{doc}.*"), None)
        if not path:
            print(f"missing document {doc}", file=sys.stderr)
            continue
        started = time.time()
        register = extract(converter, path)["register"]
        seconds[doc] = round(time.time() - started, 1)
        fields[doc] = {column: value["value"] for column, value in register.items()}
        print(f"{doc[:8]} {seconds[doc]}s", flush=True)
    results_dir.mkdir(exist_ok=True)
    (results_dir / f"{name}.json").write_text(json.dumps({"fields": fields, "seconds": seconds}, indent=1, ensure_ascii=False), encoding="utf-8")
    print_report(score(labels, fields), name)
    print(f"\nmedian {sorted(seconds.values())[len(seconds) // 2]}s per document")
    return 0


if __name__ == "__main__":
    sys.exit(main())
