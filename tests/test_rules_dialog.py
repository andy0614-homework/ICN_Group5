import re

from interface.messages import EN, ZH
from interface.ui_text import UI
from output.web.web_view import build_page

RULES_KEYS = ("rules_title", "rules_body", "rules_close")
DIGIT_COUNT = 4


def test_rules_text_exists_in_both_languages():
    for lang in (ZH, EN):
        for key in RULES_KEYS:
            assert UI[lang][key], (lang, key)


def test_rules_body_fills_in_the_digit_count():
    for lang in (ZH, EN):
        text = UI[lang]["rules_body"].format(length=DIGIT_COUNT)
        assert f"{DIGIT_COUNT}A0B" in text and "{" not in text


def test_player_page_has_rules_dialog_and_help_buttons():
    page = build_page()
    assert 'id="rules"' in page and 'id="rules-body"' in page
    for view in ("connect", "lobby", "game"):
        view_start = page.index(f'id="{view}-view"')
        header_end = page.index('<div class="hero">' if view != "game" else '<div class="playing-viewport"', view_start)
        assert page[view_start:header_end].count('data-rules="open"') == 1
    assert "__ICON_" not in page and "__SHADE__" not in page
    assert re.search(r"--shade: #[0-9a-fA-F]{6,8};", page)
