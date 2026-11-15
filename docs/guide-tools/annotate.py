"""Draw numbered markers on the guide screenshots: an orange outline round each element and a
numbered badge beside it. Writes JPEGs to <dir>/annotated."""
import json
import sys
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

ORANGE = (217, 113, 26)
src = Path(sys.argv[1])
out = src / "annotated"
out.mkdir(exist_ok=True)
FONT = "C:/Windows/Fonts/arialbd.ttf"

for png in sorted(src.glob("*.png")):
    meta = json.loads(png.with_suffix(".json").read_text())
    img = Image.open(png).convert("RGB")
    W, H = img.size
    dsf = meta["dsf"]
    clip = meta["clip"]
    ox, oy = (clip["x"], clip["y"]) if clip else (0, 0)
    scale = dsf
    overlay = Image.new("RGBA", img.size, (0, 0, 0, 0))
    draw = ImageDraw.Draw(overlay)
    stroke = max(3, round(2.2 * scale))
    radius = round(14 * scale)
    font = ImageFont.truetype(FONT, round(15 * scale))
    badges = []
    for m in meta["marks"]:
        r = m["rect"]
        pad = 4 * scale
        x0 = (r["x"] - ox) * scale - pad
        y0 = (r["y"] - oy) * scale - pad
        x1 = (r["x"] - ox + r["w"]) * scale + pad
        y1 = (r["y"] - oy + r["h"]) * scale + pad
        x0, y0 = max(stroke, x0), max(stroke, y0)
        x1, y1 = min(W - stroke, x1), min(H - stroke, y1)
        if x1 <= x0 or y1 <= y0:
            continue
        draw.rounded_rectangle([x0, y0, x1, y1], radius=round(6 * scale), fill=ORANGE + (22,))
        draw.rounded_rectangle([x0, y0, x1, y1], radius=round(6 * scale), outline=ORANGE + (255,), width=stroke)
        # Badge on the outline's top-left corner, kept inside the picture.
        cx = min(max(x0, radius + 2), W - radius - 2)
        cy = min(max(y0, radius + 2), H - radius - 2)
        badges.append((cx, cy, str(m["n"])))
    img = Image.alpha_composite(img.convert("RGBA"), overlay)
    draw = ImageDraw.Draw(img)
    for cx, cy, label in badges:
        draw.ellipse([cx - radius - 2, cy - radius - 2, cx + radius + 2, cy + radius + 2], fill=(255, 255, 255, 255))
        draw.ellipse([cx - radius, cy - radius, cx + radius, cy + radius], fill=ORANGE + (255,))
        draw.text((cx, cy), label, font=font, fill=(255, 255, 255, 255), anchor="mm")
    # Keep the files small: at most 1600 px wide is plenty for a page.
    img = img.convert("RGB")
    if img.width > 1600:
        img = img.resize((1600, round(img.height * 1600 / img.width)), Image.LANCZOS)
    img.save(out / f"{png.stem}.jpg", quality=86, optimize=True)
    print(png.stem, img.size)
