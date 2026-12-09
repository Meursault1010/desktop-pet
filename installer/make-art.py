"""Compose setup artwork from the project's own Yuki character and icon."""

import sys
from pathlib import Path

from PIL import Image


project = Path(__file__).resolve().parents[1]
output = Path(sys.argv[1])
art = project / "console-v2/frontend"

portrait = Image.open(art / "public/pet-preview.png").convert("RGBA")
portrait = portrait.crop(portrait.getbbox())
portrait.thumbnail((264, 482), Image.Resampling.LANCZOS)
welcome = Image.new("RGB", (328, 628), "#d7e6f0")
welcome.paste(portrait, ((welcome.width - portrait.width) // 2, (welcome.height - portrait.height) // 2), portrait)
welcome.save(output / "welcome.bmp")

icon = Image.open(art / "electron/icons/yuki-desktop-frozen-block-v10.ico").convert("RGBA")
icon.thumbnail((104, 104), Image.Resampling.LANCZOS)
header = Image.new("RGB", (110, 110), "#eef4f8")
header.paste(icon, ((header.width - icon.width) // 2, (header.height - icon.height) // 2), icon)
header.save(output / "icon.bmp")
