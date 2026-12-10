import base64
import logging
from decimal import Decimal
from typing import Any

import pytest
from fakes import (
    AGENT_PCM,
    SILENT_PCM,
    VOICED_PCM,
    FakeLedger,
    agent_audio,
    agent_says,
    make_config,
    settle,
    start_conversation,
    usage,
    user_says,
)

from chat_agent import protocol
from chat_agent.conversation import MAX_AUDIO_MESSAGE_BYTES


async def test_relays_a_conversation_and_settles_the_ledger() -> None:
    harness = await start_conversation()
    socket, model, ledger = harness.socket, harness.model, harness.ledger
    assert socket.sent == [protocol.ready(600)]

    socket.client_sends_audio(VOICED_PCM)
    await settle()
    model.emit(
        *user_says("Who is Nathan?"),
        agent_audio(),
        *agent_says("Nathan is a cloud engineer."),
        usage(input_speech=1000, output_speech=500),
    )
    await settle()
    socket.client_sends({"type": "end"})
    await harness.finished()

    assert model.sent_audio() == [base64.b64encode(VOICED_PCM).decode("ascii")]
    assert socket.types() == ["ready", "transcript", "audio", "transcript", "end"]
    assert socket.last("end") == protocol.end("visitor_ended")
    assert all(protocol.is_valid_server_message(message) for message in socket.sent)
    assert socket.close_code == 1000
    assert model.closed
    # 1000 speech tokens in at $3 and 500 out at $12 per million.
    assert ledger.used == Decimal("0.009")
    assert ledger.refund == Decimal("0.041")
    assert ledger.status == "ended"


async def test_never_logs_transcript_text(caplog: pytest.LogCaptureFixture) -> None:
    caplog.set_level(logging.DEBUG)
    harness = await start_conversation()
    harness.model.emit(*user_says("My email is someone@example.com"), *agent_says("Noted."))
    await settle()
    harness.socket.client_sends({"type": "end"})
    await harness.finished()

    assert "conversation_ended" in caplog.text
    assert "someone@example.com" not in caplog.text
    assert "Noted." not in caplog.text


async def test_splits_long_agent_audio_into_messages_the_schema_allows() -> None:
    harness = await start_conversation()
    harness.model.emit(agent_audio(AGENT_PCM * (MAX_AUDIO_MESSAGE_BYTES // 2)))
    await settle()

    audio = [message for message in harness.socket.sent if message["type"] == "audio"]
    assert len(audio) == 2
    assert all(protocol.is_valid_server_message(message) for message in audio)


async def test_refuses_a_session_that_is_not_reserved() -> None:
    harness = await start_conversation(ledger=FakeLedger(status="connected"))
    await harness.finished()

    assert harness.socket.sent[0]["code"] == "session_unavailable"
    assert harness.socket.close_code == 1008
    assert harness.model.sent == []


async def test_refuses_a_connection_without_a_session_id() -> None:
    harness = await start_conversation(session_id=None)
    await harness.finished()

    assert harness.socket.last("error")["code"] == "session_unavailable"
    assert harness.ledger.status == "reserved"


async def test_rejects_a_first_message_that_is_not_start() -> None:
    harness = await start_conversation(first_message={"type": "end"})
    await harness.finished()

    assert harness.socket.sent == [
        protocol.error("bad_request", "The conversation stopped unexpectedly. Start again.")
    ]
    assert harness.socket.close_code == 1008
    assert harness.ledger.status == "reserved"


async def test_rejects_binary_frames() -> None:
    harness = await start_conversation()
    harness.socket.client_sends(VOICED_PCM)
    await harness.finished()

    assert harness.socket.last("error")["code"] == "bad_request"
    assert harness.ledger.status == "ended"


async def test_ends_after_the_idle_time() -> None:
    harness = await start_conversation()
    harness.socket.client_sends_audio(SILENT_PCM)
    await harness.clock.advance(59)
    assert "end" not in harness.socket.types()

    await harness.clock.advance(1)
    await harness.finished()

    assert harness.socket.last("end") == protocol.end("idle")


async def test_speech_postpones_the_idle_end() -> None:
    harness = await start_conversation()
    await harness.clock.advance(40)
    harness.socket.client_sends_audio(VOICED_PCM)
    await harness.clock.advance(40)

    assert "end" not in harness.socket.types()


async def test_ends_at_the_maximum_duration() -> None:
    harness = await start_conversation(config=make_config(max_duration_seconds=30))
    await harness.clock.advance(30)
    await harness.finished()

    assert harness.socket.last("end") == protocol.end("max_duration")


async def test_charges_the_next_chunk_before_the_charged_amount_runs_out() -> None:
    harness = await start_conversation()
    harness.socket.client_sends_audio(VOICED_PCM)
    await harness.clock.advance(40)
    assert harness.ledger.charged == Decimal("0.05")

    harness.socket.client_sends_audio(VOICED_PCM)
    # At $0.05 a minute, 80% of the first chunk is used after 48 seconds; the meter runs every 10.
    await harness.clock.advance(10)

    assert harness.ledger.charged == Decimal("0.10")
    assert "limit_reached" not in harness.socket.types()


async def test_ends_with_limit_reached_when_the_cap_refuses_a_charge() -> None:
    harness = await start_conversation(ledger=FakeLedger(cap=Decimal("0.06")))
    harness.socket.client_sends_audio(VOICED_PCM)
    await harness.clock.advance(30)
    harness.socket.client_sends_audio(VOICED_PCM)
    await harness.clock.advance(20)

    assert harness.socket.last("limit_reached") == {
        "type": "limit_reached",
        "limit": "global_month",
        "resetsAt": "2027-01-01T00:00:00Z",
    }
    harness.socket.client_sends_audio(VOICED_PCM)
    await harness.clock.advance(2)
    await harness.finished()

    assert harness.socket.last("end") == protocol.end("limit_reached")
    assert len(harness.model.sent_audio()) == 2, "audio after the refusal is not forwarded"


async def test_lets_the_agent_finish_its_reply_after_a_refused_charge() -> None:
    harness = await start_conversation(ledger=FakeLedger(cap=Decimal("0.06")))
    harness.socket.client_sends_audio(VOICED_PCM)
    await harness.clock.advance(30)
    harness.socket.client_sends_audio(VOICED_PCM)
    await harness.clock.advance(20)
    harness.model.emit(agent_audio())
    await harness.clock.advance(1)

    assert "end" not in harness.socket.types()


async def test_stops_when_the_kill_switch_is_turned_on() -> None:
    harness = await start_conversation()
    harness.kill_switch.on = True
    await harness.clock.advance(10)
    await harness.finished()

    assert harness.socket.last("end") == protocol.end("service_paused")


async def test_ends_when_the_content_filter_intervenes() -> None:
    harness = await start_conversation()
    harness.content_filter.blocked.add("Something harmful")
    harness.model.emit(*user_says("Something harmful"))
    await harness.finished()

    assert harness.content_filter.checked == ["Something harmful"]
    assert harness.socket.last("error")["code"] == "content_blocked"
    assert harness.socket.close_code == 1008


async def test_checks_only_final_visitor_transcripts() -> None:
    harness = await start_conversation()
    harness.model.emit(*user_says("Hello"), *agent_says("Hi there."))
    await settle()

    assert harness.content_filter.checked == ["Hello"]


async def test_reports_model_unavailable_and_refunds_when_the_model_cannot_start() -> None:
    harness = await start_conversation(model_fails=True)
    await harness.finished()

    assert harness.socket.last("error")["code"] == "model_unavailable"
    assert harness.socket.close_code == 1011
    assert harness.ledger.refund == Decimal("0.05")
    assert harness.ledger.status == "ended"


async def test_reports_model_unavailable_when_the_stream_fails() -> None:
    harness = await start_conversation()
    harness.model.emit(RuntimeError("stream reset"))
    await harness.finished()

    assert harness.socket.last("error")["code"] == "model_unavailable"
    assert harness.ledger.status == "ended"


async def test_settles_without_a_message_when_the_visitor_disconnects() -> None:
    harness = await start_conversation()
    await harness.clock.advance(12)
    harness.socket.client_sends(None)
    await harness.finished()

    assert harness.socket.types() == ["ready"]
    # Charged by time until a usage report arrives: 12 seconds at $0.05 a minute.
    assert harness.ledger.used == Decimal("0.01")
    assert harness.ledger.refund == Decimal("0.04")


def prompt_voice(sent: list[dict[str, Any]]) -> str:
    starts = [event["event"]["promptStart"] for event in sent if "promptStart" in event["event"]]
    return str(starts[0]["audioOutputConfiguration"]["voiceId"])


@pytest.mark.parametrize(
    ("chosen", "spoken"),
    [("lupe", "lupe"), (None, "matthew"), ("someone", "matthew")],
    ids=["chosen voice", "no choice", "voice not offered"],
)
async def test_speaks_with_the_voice_the_visitor_chose(chosen: str | None, spoken: str) -> None:
    harness = await start_conversation(ledger=FakeLedger(voice_id=chosen))

    assert prompt_voice(harness.model.sent) == spoken
    harness.socket.client_sends({"type": "end"})
    await harness.finished()
