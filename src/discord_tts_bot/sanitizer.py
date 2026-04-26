from __future__ import annotations

import re


URL_RE = re.compile(
    r"\b(?:https?://|www\.)\S+|\bdiscord(?:app)?\.com/\S+|\bdiscord\.gg/\S+",
    re.IGNORECASE,
)
MARKDOWN_LINK_RE = re.compile(r"\[([^\]]+)\]\((?:https?://|www\.)[^)]+\)", re.IGNORECASE)
CUSTOM_EMOJI_RE = re.compile(r"<a?:[A-Za-z0-9_~]+:\d+>")
DISCORD_TAG_RE = re.compile(r"<(?:@!?|@&|#|t:)[^>]*\d{5,}[^>]*>")
LONG_NUMBER_RE = re.compile(r"\b\d{7,}\b")
MARKDOWN_CONTROL_RE = re.compile(r"[*_`~|>]+")
CONTROL_CHAR_RE = re.compile(r"[\x00-\x1f\x7f]")
WHITESPACE_RE = re.compile(r"\s+")


def sanitize_message_text(text: str, max_chars: int) -> str:
    """Remove data that sounds bad or unsafe when spoken aloud."""
    text = text.strip()
    if not text:
        return ""

    text = MARKDOWN_LINK_RE.sub(r"\1", text)
    text = URL_RE.sub(" ", text)
    text = CUSTOM_EMOJI_RE.sub(" ", text)
    text = DISCORD_TAG_RE.sub(" ", text)
    text = text.replace("@everyone", " ").replace("@here", " ")
    text = LONG_NUMBER_RE.sub(" ", text)
    text = MARKDOWN_CONTROL_RE.sub("", text)
    text = CONTROL_CHAR_RE.sub(" ", text)
    text = WHITESPACE_RE.sub(" ", text).strip()

    if not text:
        return ""
    if len(text) <= max_chars:
        return text

    trimmed = text[:max_chars].rsplit(" ", 1)[0].strip()
    if not trimmed:
        trimmed = text[:max_chars].strip()
    return f"{trimmed}..."


def sanitize_speaker_handle(handle: str) -> str:
    handle = sanitize_message_text(handle, max_chars=40)
    handle = handle.strip("@# ")
    return handle or "Someone"
