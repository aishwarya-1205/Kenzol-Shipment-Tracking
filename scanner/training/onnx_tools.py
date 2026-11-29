"""Finish an exported recognition model for the scanner, and compare two models line by line.

    python onnx_tools.py embed MODEL.onnx DICT.txt          # store the character list in the model
    python onnx_tools.py compare A.onnx B.onnx [N]          # read N training lines with both

RapidOCR reads a recognition model's characters from its "character" metadata, as PaddleOCR's own
ONNX releases carry them, so an exported model is only usable once they are embedded.

compare runs both models on the same preprocessed line images (work/lines.json) and reports how
often they read the same text, and where they differ: after export it should show no differences
from the published model the training started from; after training it shows what changed.
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

import numpy as np

WORK = Path(__file__).parent / "work"


def embed(model: Path, dictionary: Path) -> None:
    import onnx
    chars = dictionary.read_text(encoding="utf-8").splitlines()
    proto = onnx.load(str(model))
    for prop in [p for p in proto.metadata_props if p.key == "character"]:
        proto.metadata_props.remove(prop)
    proto.metadata_props.add(key="character", value="\n".join(chars))
    onnx.save(proto, str(model))
    print(f"embedded {len(chars)} characters in {model}")


def prepare(path: Path) -> np.ndarray:
    """PP-OCR recognition input: height 48, width kept in proportion, BGR scaled to [-1, 1]."""
    from PIL import Image
    image = Image.open(path).convert("RGB")
    width = max(16, min(1600, int(48 * image.width / image.height)))
    pixels = np.asarray(image.resize((width, 48)), dtype=np.float32)[:, :, ::-1] / 255.0
    return ((pixels - 0.5) / 0.5).transpose(2, 0, 1)[None]


def decode(probabilities: np.ndarray, chars: list[str]) -> str:
    """Greedy CTC: index 0 is the blank; the last index is the space PaddleOCR appends."""
    out, last = [], 0
    for index in probabilities.argmax(-1)[0]:
        if index != last and index != 0:
            out.append(chars[index - 1] if index - 1 < len(chars) else " ")
        last = index
    return "".join(out)


class Model:
    def __init__(self, path: Path):
        import onnxruntime
        self.session = onnxruntime.InferenceSession(str(path))
        self.chars = self.session.get_modelmeta().custom_metadata_map["character"].splitlines()
        self.input = self.session.get_inputs()[0].name

    def read(self, image: np.ndarray) -> tuple[str, np.ndarray]:
        out = self.session.run(None, {self.input: image})[0]
        return decode(out, self.chars), out


def compare(a: Path, b: Path, count: int = 200) -> None:
    first, second = Model(a), Model(b)
    lines = json.loads((WORK / "lines.json").read_text(encoding="utf-8"))
    sample = lines[:: max(1, len(lines) // count)][:count]
    same, largest, differing = 0, 0.0, []
    for line in sample:
        image = prepare(WORK / line["image"])
        (ta, pa), (tb, pb) = first.read(image), second.read(image)
        same += ta == tb
        if pa.shape == pb.shape:
            largest = max(largest, float(np.abs(pa - pb).max()))
        if ta != tb:
            differing.append((line["image"], ta, tb))
    print(f"{len(sample)} lines: same text {same}/{len(sample)}; largest output difference {largest:.2e}")
    for image, ta, tb in differing[:25]:
        print(f"  {image}: {ta!r} -> {tb!r}")


if __name__ == "__main__":
    command, *rest = sys.argv[1:]
    if command == "embed":
        embed(Path(rest[0]), Path(rest[1]))
    elif command == "compare":
        compare(Path(rest[0]), Path(rest[1]), int(rest[2]) if len(rest) > 2 else 200)
    else:
        sys.exit(__doc__)
