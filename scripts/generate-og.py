from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "public" / "og" / "aglaia-og.png"
SOURCE = ROOT / "public" / "brand" / "preface-bg.webp"
FONT = "/System/Library/AssetsV2/com_apple_MobileAsset_Font8/86ba2c91f017a3749571a82f2c6d890ac7ffb2fb.asset/AssetData/PingFang.ttc"

W, H = 1200, 630
BG = "#F7F4ED"
INK = "#17233D"
MUTED = "#465168"
TEAL = "#087F73"
LINE = "#DCD9D1"

canvas = Image.new("RGB", (W, H), BG)
draw = ImageDraw.Draw(canvas)
font = lambda size: ImageFont.truetype(FONT, size)

# Full, uncropped two-cat artwork; contain rather than cover preserves ears and tails.
art = Image.open(SOURCE).convert("RGB")
art.thumbnail((510, 430), Image.Resampling.LANCZOS)
art_x = W - art.width - 34
art_y = (H - art.height) // 2 + 30
canvas.paste(art, (art_x, art_y))

draw.text((64, 58), "AGLAIA / WEBSITE DESIGN RECIPES", font=font(20), fill=TEAL)
draw.line((64, 108, 1136, 108), fill=INK, width=2)
draw.text((64, 165), "拆解好网站，", font=font(66), fill=INK)
draw.text((64, 255), "做出好产品。", font=font(66), fill=INK)
draw.text((67, 378), "只收录头部网站 · 给 AI 的整站配方", font=font(25), fill=MUTED)
draw.line((64, 458, 560, 458), fill=TEAL, width=5)
draw.text((64, 500), "头部来源  /  审美把控  /  原创结果", font=font(22), fill=MUTED)
draw.line((64, 572, 1136, 572), fill=LINE, width=1)

OUT.parent.mkdir(parents=True, exist_ok=True)
canvas.save(OUT, "PNG", optimize=True)
print(f"generated {OUT.relative_to(ROOT)} ({OUT.stat().st_size} bytes, {W}x{H})")

footer_out = ROOT / "public" / "brand" / "footer-cat-small.webp"
footer = Image.open(ROOT / "public" / "brand" / "footer-cat.webp").convert("RGBA")
footer.thumbnail((132, 180), Image.Resampling.LANCZOS)
footer.save(footer_out, "WEBP", quality=82, method=6)
print(f"generated {footer_out.relative_to(ROOT)} ({footer_out.stat().st_size} bytes, {footer.width}x{footer.height})")
