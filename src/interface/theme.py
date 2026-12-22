from pathlib import Path

ASSETS = Path(__file__).resolve().parent.parent / "assets"
ICONS = ASSETS / "icons"
FONTS = ASSETS / "fonts"
FONT_FILE = FONTS / "NotoSansTC-VF.ttf"
FONT_FAMILY = "Noto Sans TC"
FONT_WEIGHT = {False: 400, True: 700}

OUTER = "#E8E1D5"
BG = "#FAF7F2"
PANEL = "#F1EBE1"
LINE = "#DDD3C4"
TEXT = "#1F1A16"
MUTED = "#655A50"
BOX = "#EBD5B8"
BOX_DISABLED = "#E5DDD1"
BOX_TEXT = "#1F1A16"
KEY = "#F3ECE2"
PLAYER = "#B04620"
ACCENT = "#C85A2C"
MAYBE = "#246B3E"
EXCLUDED = "#B83B2A"
WARN = "#9A5B0B"
ERROR = "#B42318"
# 選單後面半透明的遮罩
SHADE = "#1F1A1680"
