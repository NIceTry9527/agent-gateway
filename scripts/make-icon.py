#!/usr/bin/env python3
"""Generate icon.ico (multi-size) for the desktop shortcut.

Design: black rounded square (white/black panel theme), white gateway
path with Apple-colour node dots. PNG-in-ICO entries: 16..256.
Run: python3 scripts/make-icon.py   (needs Pillow; build-time only,
the gateway itself stays zero-dependency.)
"""
import io
import struct
from pathlib import Path

from PIL import Image, ImageDraw

SIZES = [16, 24, 32, 48, 64, 128, 256]
ROOT = Path(__file__).resolve().parent.parent


def draw(size: int) -> Image.Image:
    ss = 4  # supersample for smooth edges at small sizes
    n = size * ss
    img = Image.new("RGBA", (n, n), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    m = n * 0.04
    d.rounded_rectangle([m, m, n - m, n - m], radius=n * 0.24, fill=(17, 17, 19, 255))
    # gateway path: in -> hub -> out (like the panel logo polyline)
    pts = [(0.18, 0.68), (0.38, 0.34), (0.55, 0.60), (0.68, 0.42), (0.84, 0.68)]
    xy = [(x * n, y * n) for x, y in pts]
    d.line(xy, fill=(255, 255, 255, 255), width=max(2, int(n * 0.075)), joint="curve")
    dots = [(pts[0], (10, 132, 255)), (pts[1], (48, 209, 88)),
            (pts[3], (191, 90, 242)), (pts[4], (255, 55, 95))]
    r = n * 0.085
    for (x, y), color in dots:
        cx, cy = x * n, y * n
        d.ellipse([cx - r, cy - r, cx + r, cy + r], fill=color + (255,),
                  outline=(255, 255, 255, 255), width=max(1, int(n * 0.02)))
    return img.resize((size, size), Image.LANCZOS)


def main() -> None:
    pngs = []
    for size in SIZES:
        buf = io.BytesIO()
        draw(size).save(buf, format="PNG")
        pngs.append((size, buf.getvalue()))
    header = struct.pack("<HHH", 0, 1, len(pngs))
    offset = len(header) + 16 * len(pngs)
    entries, blobs = b"", b""
    for size, data in pngs:
        entries += struct.pack("<BBBBHHII", size % 256, size % 256, 0, 0, 1, 32,
                               len(data), offset)
        blobs += data
        offset += len(data)
    out = ROOT / "icon.ico"
    out.write_bytes(header + entries + blobs)
    print(f"wrote {out} ({out.stat().st_size} bytes, sizes {SIZES})")


if __name__ == "__main__":
    main()
