from typing import Any

from spike_agent.translator import OutputTranslator


def event(name: str, **data: Any) -> dict[str, Any]:
    return {"event": {name: data}}


def test_assistant_text_carries_the_generation_stage_from_its_content_start() -> None:
    translator = OutputTranslator()
    translator.translate(
        event(
            "contentStart",
            contentId="c1",
            role="ASSISTANT",
            type="TEXT",
            additionalModelFields='{"generationStage":"SPECULATIVE"}',
        )
    )

    messages = translator.translate(event("textOutput", contentId="c1", content="Hello there"))

    assert messages == [
        {"type": "transcript", "role": "assistant", "stage": "SPECULATIVE", "text": "Hello there"}
    ]


def test_user_text_is_reported_as_the_user_role() -> None:
    translator = OutputTranslator()
    translator.translate(event("contentStart", contentId="u1", role="USER", type="TEXT"))

    messages = translator.translate(event("textOutput", contentId="u1", content="Who is Nathan?"))

    assert messages[0]["role"] == "user"


def test_audio_output_is_passed_through_as_base64() -> None:
    assert OutputTranslator().translate(event("audioOutput", contentId="a1", content="AAAA")) == [
        {"type": "audio", "data": "AAAA"}
    ]


def test_content_end_with_an_interruption_stop_reason_signals_barge_in() -> None:
    messages = OutputTranslator().translate(
        event("contentEnd", contentId="a1", stopReason="INTERRUPTED")
    )

    assert messages == [{"type": "interrupted"}]


def test_interrupted_text_payload_signals_barge_in_instead_of_a_transcript() -> None:
    messages = OutputTranslator().translate(
        event("textOutput", contentId="c1", content='{ "interrupted" : true }')
    )

    assert messages == [{"type": "interrupted"}]


def test_unknown_events_produce_no_messages() -> None:
    translator = OutputTranslator()

    assert translator.translate(event("completionStart", completionId="x")) == []
    assert translator.translate({"unexpected": True}) == []
