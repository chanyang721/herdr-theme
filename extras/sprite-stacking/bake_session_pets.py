"""Bake the four session cat poses with the vendored sprite stack renderer."""
from pathlib import Path
import sys

import numpy as np

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(Path(__file__).parent / "skills/sprite-stacking/scripts"))
from views_to_slices import render_stack_image

# Front silhouettes, top to bottom. The tail, paws and ears distinguish states.
POSES = {
    "sit":   ["   #   #", "   #####", "   #####", "   #####", "    ### ", "#  #### ", "## #### ", " ###### "],
    "raise": ["   #   #", "   #####", "   #####", "#  #####", "#   ### ", "## #### ", " #####  ", "   #### "],
    "walk":  [" #   #   ", " #####   ", " #####   ", " #####  #", "  #######", "  #####  ", "  ## ##  ", " ##   ## "],
    "sleep": ["          ", "  #   #   ", "  #####   ", " #######  ", "##########"],
}


def bake(rows):
    width = max(map(len, rows))
    volume = np.zeros((len(rows), 5, width, 4), dtype=np.uint8)
    for z, row in enumerate(reversed(rows)):
        for x, pixel in enumerate(row):
            if pixel == "#":
                for y, shade in enumerate((145, 180, 205, 225, 255)):
                    volume[z, y, x] = (shade, shade, shade, 255)
    frame = render_stack_image(volume, -20, squash=0.6, shadow=False, outline=False)
    frame = frame.crop(frame.getbbox())
    paths = {}
    for y in range(frame.height):
        for x in range(frame.width):
            shade, _, _, alpha = frame.getpixel((x, y))
            if alpha:
                paths.setdefault(shade, []).append(f"M{x} {y}h1v1h-1z")
    layers = "".join(f'<path fill="currentColor" opacity="{shade/255:.2f}" d="{"".join(cells)}"/>' for shade, cells in paths.items())
    return f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {frame.width} {frame.height}">{layers}</svg>\n'


if __name__ == "__main__":
    for pose, silhouette in POSES.items():
        (ROOT / f"mods/session-pets/icons/{pose}.svg").write_bytes(bake(silhouette).encode())
