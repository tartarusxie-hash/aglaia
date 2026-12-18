from pathlib import Path
from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
SOURCE = ROOT / "assets" / "source"
OUTPUT = ROOT / "assets"
EXPECTED_SIZE = (1672, 941)
IMAGES = {
    "包豪斯慵懒猫与绿松石球-1.png": "bauhaus.webp",
    "新艺术风格的躺卧披风猫-2.png": "art-nouveau.webp",
    "千禧光泽中的慵懒猫咪-3.png": "y2k.webp",
    "梦境中的披风猫-4.png": "surrealism.webp",
    "浮世绘慵懒猫与青绿球-5.png": "ukiyo-e.webp",
}

for source_name, output_name in IMAGES.items():
    source = SOURCE / source_name
    if not source.is_file():
        raise SystemExit(f"Missing source: {source}")
    with Image.open(source) as image:
        if image.size != EXPECTED_SIZE:
            raise SystemExit(f"Unexpected dimensions for {source_name}: {image.size}")
        image.save(OUTPUT / output_name, "WEBP", quality=84, method=6)
    output_size = (OUTPUT / output_name).stat().st_size
    print(f"{output_name}: {EXPECTED_SIZE[0]}x{EXPECTED_SIZE[1]}, {output_size} bytes")
