from pathlib import Path
from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "public" / "og" / "aglaia-og.png"
OUT.parent.mkdir(parents=True, exist_ok=True)

image = Image.new("RGB", (1200, 630), "#f4f4f4")
draw = ImageDraw.Draw(image)
font_path = "/System/Library/Fonts/Helvetica.ttc"
brand = ImageFont.truetype(font_path, 94)
title = ImageFont.truetype(font_path, 48)
body = ImageFont.truetype(font_path, 25)
label = ImageFont.truetype(font_path, 20)

draw.rounded_rectangle((48, 48, 1152, 582), radius=28, fill="#ffffff", outline="#dedede", width=2)
draw.text((92, 92), "AGLAIA / DESIGN ARCHIVE", font=label, fill="#55534e")
draw.text((86, 176), "Aglaia", font=brand, fill="#141414")
draw.text((92, 306), "The AI-native", font=title, fill="#141414")
draw.text((92, 368), "design archive.", font=title, fill="#141414")
draw.text((94, 492), "Styles  ·  Components  ·  Effects  ·  Prompts", font=body, fill="#55534e")
draw.line((92, 458, 580, 458), fill="#12a594", width=4)

avatar_path = ROOT / "public" / "brand" / "avatars" / "original.webp"
avatar = Image.open(avatar_path).convert("RGB")
avatar.thumbnail((360, 360), Image.Resampling.LANCZOS)
mask = Image.new("L", avatar.size, 0)
ImageDraw.Draw(mask).rounded_rectangle((0, 0, avatar.width, avatar.height), radius=28, fill=255)
x = 1088 - avatar.width
y = 315 - avatar.height // 2
image.paste(avatar, (x, y), mask)

image.save(OUT, format="PNG", optimize=True)
print(f"generated {OUT.relative_to(ROOT)} ({OUT.stat().st_size} bytes)")
