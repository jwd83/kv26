from discord_tts_bot.sanitizer import sanitize_message_text, sanitize_speaker_handle


def clean(text: str) -> str:
    return sanitize_message_text(text, max_chars=280)


def test_sanitizes_links() -> None:
    assert clean("look https://example.com/a?b=1 now") == "look now"
    assert clean("read [docs](https://example.com/docs)") == "read docs"


def test_sanitizes_discord_tags_and_custom_emoji() -> None:
    assert clean("hi <@123456789012345678> <#222222222222222222>") == "hi"
    assert clean("nice <:party:123456789012345678> ok") == "nice ok"
    assert clean("at <t:1713548400:F>") == "at"


def test_sanitizes_long_number_jumbles() -> None:
    assert clean("ticket 1234567890123 is noisy") == "ticket is noisy"
    assert clean("room 204 is fine") == "room 204 is fine"


def test_truncates_on_word_boundary() -> None:
    assert sanitize_message_text("one two three", max_chars=8) == "one two..."


def test_speaker_handle_has_fallback() -> None:
    assert sanitize_speaker_handle("<@123456789012345678>") == "Someone"
    assert sanitize_speaker_handle("@Jane_Doe") == "JaneDoe"
