"""Crop the court card pictures to the upper half of a card: python tools/faces.py <folder> [width]

<folder> holds CK.jpg, SK.jpg, ... (suit C S H D, rank K Q J), each 864 x 1152 with a plain light
background, and back.jpg, the card back. The result, public/faces/*.webp, has a transparent background; the card (src/ui/cards.ts)
shows it twice, the second time turned round. Needs pillow.
"""

import sys
from pathlib import Path

from PIL import Image, ImageChops, ImageDraw, ImageFilter, ImageOps

ratio = 120 / 118  # size of half a picture on the card
# browsers paint pictures above 512 kB (4 bytes per pixel) a moment late, which flashes on redrawing
size = (360, 354)
# centre and top of the figure, scale: SK is drawn smaller than the others, coin and lute need more room
places = {"SK": (430, 100, 0.9), "CK": (440, 28, 1), "DJ": (440, 66, 1.12), "DK": (432, 42, 1.1)}
default = (432, 42, 1)


def cut_out(image: Image.Image) -> Image.Image:
    """Make the background transparent: everything light that is connected to the upper border."""
    grey = image.convert("L").point(lambda v: 255 if v > 236 else 0).convert("RGB")
    framed = Image.new("RGB", (image.width + 2, image.height + 2), "white")
    framed.paste(grey, (1, 1))
    ImageDraw.floodfill(framed, (0, 0), (255, 0, 0))
    red, green, _ = framed.crop((1, 1, image.width + 1, image.height + 1)).split()
    outside = ImageChops.subtract(red, green)
    alpha = ImageChops.invert(outside).filter(ImageFilter.GaussianBlur(0.7))
    result = image.convert("RGBA")
    result.putalpha(alpha)
    return result


def card_back(image: Image.Image) -> Image.Image:
    """Mirror the upper left quarter, so that the back looks the same from every side."""
    half_width = round(image.width * 0.49)
    half_height = round(half_width * 7 / 5)
    x, y = image.width // 2, image.height // 2
    quarter = image.crop((x - half_width, y - half_height, x, y))
    result = Image.new("RGB", (2 * half_width, 2 * half_height))
    result.paste(quarter, (0, 0))
    result.paste(ImageOps.mirror(quarter), (half_width, 0))
    result.paste(ImageOps.flip(result.crop((0, 0, 2 * half_width, half_height))), (0, half_height))
    return result.resize((250, 350), Image.Resampling.LANCZOS)


folder = Path(sys.argv[1])
full = float(sys.argv[2]) if len(sys.argv) > 2 else 760
target = Path(__file__).parent.parent / "public" / "faces"
target.mkdir(exist_ok=True)
for source in sorted(folder.glob("??.jpg")):
    x, y, scale = places.get(source.stem, default)
    width = full * scale
    box = [round(v) for v in (x - width / 2, y, x + width / 2, y + width / ratio)]
    image = cut_out(Image.open(source).convert("RGB")).crop(box).resize(size, Image.Resampling.LANCZOS)
    image.save(target / f"{source.stem}.webp", quality=82, method=6)
back = folder / "back.jpg"
if back.exists():
    card_back(Image.open(back).convert("RGB")).save(target / "back.webp", quality=85, method=6)
