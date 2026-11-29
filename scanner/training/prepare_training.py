"""Assemble PaddleOCR's training lists and config for fine-tuning the recognition model.

    scanner/training/.venv/Scripts/python scanner/training/prepare_training.py input/ocr-dataset

Uses the lines cut by build_crops.py: those kept as read, and those a person checked in review.html
(work/reviewed.json; lines nobody has checked yet are left out). Adds synthetic overprints: on these
forms the printer often runs a value over its own label ("EXIT PORT" under "Hamriyah Free Zone/U.A.E."),
which is what the OCR misreads most. Real label and value images from the same forms are laid over
each other, darkest ink winning, and the model learns to read the value alone.

A few training documents are kept back for validation during training (whole documents, so a form
never sits on both sides). The "test" documents are not touched at all: evaluate.py measures them.

Writes work/train_data/{train,val}_list.txt and work/finetune_<base>.yml. Then, from PaddleOCR/:

    ..\\.venv\\Scripts\\python tools\\train.py -c ..\\work\\finetune_v6.yml
"""
from __future__ import annotations

import argparse
import hashlib
import json
import random
import re
from pathlib import Path

import numpy as np
import yaml

HERE = Path(__file__).parent
WORK = HERE / "work"
# base: (training config, character list, weights in work/pretrained/). "v6" is the model the scanner
# runs today (RapidOCR's PP-OCRv6_rec_small), and read these forms better than the English and Latin
# models as they come, so fine-tuning starts from it.
BASES = {
    "v6": ("configs/rec/PP-OCRv6/PP-OCRv6_small_rec.yml", "ppocr/utils/dict/ppocrv6_dict.txt", "PP-OCRv6_small_rec_pretrained"),
    "en": ("configs/rec/PP-OCRv5/multi_language/en_PP-OCRv5_mobile_rec.yaml", "ppocr/utils/dict/ppocrv5_en_dict.txt", "en_PP-OCRv5_mobile_rec_pretrained"),
    "latin": ("configs/rec/PP-OCRv5/multi_language/latin_PP-OCRv5_mobile_rec.yml", "ppocr/utils/dict/ppocrv5_latin_dict.txt", "latin_PP-OCRv5_mobile_rec_pretrained"),
}
MAX_CHARS = 25  # the trained model's own limit (its NRTR head is sized by it, so a larger one would not load from the weights); also keeps lines from being squeezed into 320 px
# Each label the printer overprints, and what is printed over it.
OVERPRINTS = {
    r"^EXIT\s*PORT$": re.compile(r"^[A-Za-z][A-Za-z .,()&-]{2,30}/U\.?A\.?E\.?$"),
    r"^DEC\s*DATE$": re.compile(r"^\d{2}/\d{2}/\d{4}$"),
    r"^DEC\s*NO\.?$": re.compile(r"^1-1-55-\d-\d{2}-\d{3,6}$"),
    r"^DEC\s*TYPE$": re.compile(r"^(Transit|Export|Import|Re-?export|Local)$", re.I),
    r"^DESTINATION$": re.compile(r"^[A-Z][a-z][A-Za-z ()'-]{1,28}/[A-Z][A-Z .]{2,24}$"),  # "Douala/CAMAROON"
}


def is_validation(doc: str) -> bool:
    return int(hashlib.sha256(doc.encode()).hexdigest(), 16) % 8 == 0  # about one training document in eight


def gather(lines: list[dict], reviewed: dict[int, dict]) -> list[dict]:
    """(image, text) for every line with a trusted text."""
    out = []
    for index, line in enumerate(lines):
        if line["status"] == "auto":
            text = line["text"]
        elif index in reviewed and not reviewed[index]["skip"]:
            text = reviewed[index]["text"].strip()
        else:
            continue
        if text and len(text) <= MAX_CHARS:
            out.append({"image": line["image"], "text": text, "doc": line["doc"]})
    return out


def overprint(label: np.ndarray, value: np.ndarray, rng: random.Random) -> np.ndarray:
    """The value printed over the label: both at 48 px high, value shifted along and slightly up or
    down, the darker ink winning in each colour channel as it does on paper. Colour is kept: the
    form's labels are pre-printed in light blue and the values in black, and that difference is
    what lets a reader tell them apart."""
    from PIL import Image

    def at48(a: np.ndarray) -> np.ndarray:
        image = Image.fromarray(a).convert("RGB")
        return np.asarray(image.resize((max(8, int(image.width * 48 / image.height)), 48)), dtype=np.uint8)

    lab, val = at48(label), at48(value)
    dx = rng.randint(0, max(0, lab.shape[1] // 2))
    dy = rng.randint(-6, 6)
    width = max(lab.shape[1], dx + val.shape[1])
    canvas_l = np.full((48, width, 3), 255, np.uint8)
    canvas_v = np.full((48, width, 3), 255, np.uint8)
    canvas_l[:, : lab.shape[1]] = lab
    canvas_v[:, dx: dx + val.shape[1]] = np.roll(val, dy, axis=0)
    return np.minimum(canvas_l, canvas_v)


def blue_ink(path: Path) -> bool:
    """True when most of the ink in a line image is the form's blue pre-print."""
    from PIL import Image
    a = np.asarray(Image.open(path).convert("RGB"), dtype=np.int16)
    ink = a.sum(axis=-1) < 500
    if not ink.any():
        return False
    return float(((a[..., 2] - a[..., 0]) > 30)[ink].mean()) > 0.5


def synthesise(samples: list[dict], count: int, rng: random.Random) -> list[dict]:
    from PIL import Image
    out_dir = WORK / "synthetic"
    out_dir.mkdir(exist_ok=True)
    made = []
    pairs = []
    for label_pattern, value_pattern in OVERPRINTS.items():
        labels = [s for s in samples if re.match(label_pattern, s["text"], re.I)]
        # A value is printed in black; the form also pre-prints words like "TRANSIT" in blue.
        values = [s for s in samples if value_pattern.match(s["text"]) and not blue_ink(WORK / s["image"])]
        if labels and values:
            pairs.append((labels, values))
        print(f"  overprint {label_pattern}: {len(labels)} label images, {len(values)} values")
    if not pairs:
        return made
    for n in range(count):
        labels, values = pairs[n % len(pairs)]
        label, value = rng.choice(labels), rng.choice(values)
        image = overprint(np.asarray(Image.open(WORK / label["image"]).convert("RGB")),
                          np.asarray(Image.open(WORK / value["image"]).convert("RGB")), rng)
        name = f"synthetic/over_{n:05d}.png"
        Image.fromarray(image).save(WORK / name)
        made.append({"image": name, "text": value["text"], "doc": value["doc"]})
    return made


def write_config(base: str, train_count: int) -> Path:
    config_path, dict_path, weights = BASES[base]
    config = yaml.safe_load((HERE / "PaddleOCR" / config_path).read_text(encoding="utf-8"))
    g = config["Global"]
    batch = 32
    steps_per_epoch = max(1, train_count // batch)
    # Paths relative to PaddleOCR/, where training runs, so the same config works on Windows and on
    # a Linux GPU machine (gpu_train.sh); use_gpu is switched on there with -o.
    g.update({
        "use_gpu": False, "distributed": False, "epoch_num": 30, "print_batch_step": 20,
        "save_model_dir": f"../work/output/{base}", "save_epoch_step": 5,
        "eval_batch_step": [0, steps_per_epoch * 2], "max_text_length": MAX_CHARS,
        "pretrained_model": f"../work/pretrained/{weights}",
        "character_dict_path": dict_path,
        "save_res_path": f"../work/output/{base}/predicts.txt",
    })
    # Fine-tuning: a tenth of the original learning rate, so the model keeps what it knows.
    config["Optimizer"]["lr"].update({"learning_rate": 0.00005, "warmup_epoch": 1})
    for head in config["Architecture"]["Head"]["head_list"]:
        if "NRTRHead" in head:
            head["NRTRHead"]["max_text_length"] = MAX_CHARS
    for part, listing in (("Train", "train_list.txt"), ("Eval", "val_list.txt")):
        dataset = config[part]["dataset"]
        dataset["data_dir"] = "../work"
        dataset["label_file_list"] = [f"../work/train_data/{listing}"]
        for t in dataset["transforms"]:
            for key in ("RecConAug",):
                if key in t:
                    t[key]["max_text_length"] = MAX_CHARS
        config[part]["loader"].update({"num_workers": 0})  # worker processes are unreliable on Windows
    config["Train"]["sampler"].update({"first_bs": batch})
    config["Train"]["loader"]["batch_size_per_card"] = batch
    config["Eval"]["loader"]["batch_size_per_card"] = batch
    target = WORK / f"finetune_{base}.yml"
    target.write_text(yaml.safe_dump(config, sort_keys=False, allow_unicode=True), encoding="utf-8")
    return target


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("dataset", type=Path)
    parser.add_argument("--base", choices=sorted(BASES), default="v6")
    parser.add_argument("--synthetic", type=int, default=1500, help="number of synthetic overprints")
    args = parser.parse_args()

    labels = json.loads((args.dataset / "labels.json").read_text(encoding="utf-8"))
    lines = json.loads((WORK / "lines.json").read_text(encoding="utf-8"))
    reviewed_file = WORK / "reviewed.json"
    reviewed = {r["i"]: r for r in json.loads(reviewed_file.read_text(encoding="utf-8"))} if reviewed_file.exists() else {}
    if not reviewed:
        print("No work/reviewed.json yet: only the lines kept as read are used, and no value lines.")
    if any(labels.get(l["doc"], {}).get("split") == "test" for l in lines):
        raise SystemExit("lines.json holds test documents; they must never be trained on")

    rng = random.Random(1205)
    samples = gather(lines, reviewed)
    print(f"{len(samples)} real lines with a trusted text ({len(reviewed)} checked by a person)")
    synthetic = synthesise(samples, args.synthetic, rng)
    everything = samples + synthetic
    train = [s for s in everything if not is_validation(s["doc"])]
    val = [s for s in everything if is_validation(s["doc"])]
    rng.shuffle(train)
    out = WORK / "train_data"
    out.mkdir(exist_ok=True)
    for name, items in (("train_list.txt", train), ("val_list.txt", val)):
        (out / name).write_text("".join(f"{s['image']}\t{s['text']}\n" for s in items), encoding="utf-8")
    config = write_config(args.base, len(train))
    print(f"train {len(train)} lines ({len(synthetic)} synthetic), validation {len(val)} lines from "
          f"{len({s['doc'] for s in val})} documents; config {config}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
