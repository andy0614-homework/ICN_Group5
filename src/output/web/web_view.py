import json
import re
from pathlib import Path

from client_side.client_session import ClientSession
from game.names import NAME_COMMAND, NAME_MAX
from game.time_limit import WARNING_SECONDS
from game.note_marks import DOUBLE_TAP_SECONDS
from input.confirm_guard import CONFIRM_SECONDS
from input.lobby_guard import LOBBY_GUARD_SECONDS
from interface import theme
from output.app_icon import favicon_data_uri
from output.icon_metrics import icon_em_for_text
from interface.messages import EN, ZH
from interface.ui_text import UI
from output.labels import header_labels


TEMPLATE = Path(__file__).with_name("page.html")
SHARED = Path(__file__).with_name("shared.html")
ICON_NAMES = ("x", "keyboard", "notebook-text", "circle-help")
COLORS = ("BG", "PANEL", "LINE", "TEXT", "MUTED", "BOX", "BOX_DISABLED", "BOX_TEXT", "KEY", "PLAYER", "ACCENT", "MAYBE",
          "EXCLUDED", "WARN", "ERROR", "OUTER", "SHADE")
MS_PER_SECOND = 1000


def icon_svg(name: str) -> str:
    text = (theme.ICONS / f"{name}.svg").read_text(encoding="utf-8")
    return re.sub(r"<!--.*?-->", "", text, flags=re.S).strip()


# 玩家頁與監控頁共用 語言切換 按鈕回饋 顏色 網頁 icon
def fill_common(page: str) -> str:
    page = page.replace("__SHARED__", SHARED.read_text(encoding="utf-8"))
    page = page.replace("__UI_TEXT__", json.dumps(UI, ensure_ascii=False))
    for name in COLORS:
        page = page.replace(f"__{name}__", getattr(theme, name))
    return page.replace("__FAVICON__", favicon_data_uri())


def build_page() -> str:
    page = fill_common(TEMPLATE.read_text(encoding="utf-8"))
    for name in ICON_NAMES:
        page = page.replace(f"__ICON_{name}__", icon_svg(name))
    page = page.replace("__LOBBY_GUARD_MS__", str(round(LOBBY_GUARD_SECONDS * MS_PER_SECOND)))
    page = page.replace("__CONFIRM_MS__", str(round(CONFIRM_SECONDS * MS_PER_SECOND)))
    page = page.replace("__NAME_MAX__", str(NAME_MAX)).replace("__NAME_COMMAND__", NAME_COMMAND)
    page = page.replace("__WARNING_SECONDS__", str(WARNING_SECONDS))
    page = page.replace("__X_SIZE_EM__", str(icon_em_for_text("x")))
    return page.replace("__DOUBLE_TAP_MS__", str(round(DOUBLE_TAP_SECONDS * MS_PER_SECOND)))


class WebView:
    def __init__(self, session: ClientSession) -> None:
        self.session = session

    def snapshot(self, lang: str = ZH) -> dict:
        lang = lang if lang in (ZH, EN) else ZH
        with self.session.lock:
            state = self.session.state
            return {"version": self.session.version, "state": state.to_dict(), "labels": header_labels(state, lang),
                    "default_target": self.session.default_target}
