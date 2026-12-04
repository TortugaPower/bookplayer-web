"""
The Store package's icons: the app icon on a white rounded square, written to
src-tauri/msix/Assets. Run again after changing src-tauri/icons/icon.png:

    python3 scripts/msix-assets.py    (needs Pillow: pip install pillow)

Windows draws an MSIX app's icon on a plate of the accent colour wherever it
finds no "unplated" variant (taskbar, Start, search). The targetsize-*_altform-
unplated files are those variants; winapp pack indexes them into resources.pri.
"""

from pathlib import Path

from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parent.parent
SOURCE = ROOT / "src-tauri/icons/icon.png"
OUT = ROOT / "src-tauri/msix/Assets"

# The sizes winapp's own asset generator writes for the app icon.
TARGET_SIZES = [16, 20, 24, 30, 32, 36, 40, 48, 60, 64, 72, 80, 96, 256]

RADIUS = 0.22  # corner radius, as a share of the side
INSET = 0.10  # space between the square's edge and the icon, as a share of the side
SUPERSAMPLE = 8


def rounded_icon(size: int) -> Image.Image:
    big = size * SUPERSAMPLE
    canvas = Image.new("RGBA", (big, big), (0, 0, 0, 0))
    ImageDraw.Draw(canvas).rounded_rectangle(
        (0, 0, big - 1, big - 1), radius=round(big * RADIUS), fill=(255, 255, 255, 255)
    )
    inner = big - 2 * round(big * INSET)
    icon = Image.open(SOURCE).convert("RGBA").resize((inner, inner), Image.LANCZOS)
    at = (big - inner) // 2
    canvas.alpha_composite(icon, (at, at))
    return canvas.resize((size, size), Image.LANCZOS)


def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    files = {
        "StoreLogo.png": 50,
        "Square44x44Logo.png": 44,
        "Square71x71Logo.png": 71,
        "Square150x150Logo.png": 150,
        **{f"Square44x44Logo.targetsize-{s}_altform-unplated.png": s for s in TARGET_SIZES},
    }
    for name, size in files.items():
        rounded_icon(size).save(OUT / name, optimize=True)
        print(name)


if __name__ == "__main__":
    main()
