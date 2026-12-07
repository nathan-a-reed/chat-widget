import json
from datetime import UTC, datetime, timedelta, timezone
from pathlib import Path
from typing import Any

import pytest

from chat_agent import protocol

EXAMPLES: dict[str, Any] = json.loads(
    (Path(__file__).resolve().parents[2] / "protocol" / "examples.json").read_text()
)


def examples(direction: str, validity: str) -> list[Any]:
    return [pytest.param(m, id=name) for name, m in EXAMPLES[direction][validity].items()]


@pytest.mark.parametrize("message", examples("client", "valid"))
def test_parses_valid_client_examples(message: dict[str, Any]) -> None:
    assert protocol.parse_client_message(json.dumps(message)) == message


@pytest.mark.parametrize("message", examples("client", "invalid"))
def test_rejects_invalid_client_examples(message: dict[str, Any]) -> None:
    with pytest.raises(protocol.ProtocolError):
        protocol.parse_client_message(json.dumps(message))


def test_rejects_a_frame_that_is_not_json() -> None:
    with pytest.raises(protocol.ProtocolError, match="not JSON"):
        protocol.parse_client_message("{type: start")


@pytest.mark.parametrize("message", examples("server", "valid"))
def test_accepts_valid_server_examples(message: dict[str, Any]) -> None:
    assert protocol.is_valid_server_message(message)


@pytest.mark.parametrize("message", examples("server", "invalid"))
def test_rejects_invalid_server_examples(message: dict[str, Any]) -> None:
    assert not protocol.is_valid_server_message(message)


@pytest.mark.parametrize(
    "message",
    [
        protocol.ready(600),
        protocol.audio(b"\x00\x01" * 24_000),
        protocol.transcript("assistant", "Hello", final=False),
        protocol.transcript("user", "Hi", final=True),
        protocol.interrupted(),
        protocol.limit_reached("global_day", datetime(2026, 12, 8, tzinfo=UTC)),
        protocol.limit_reached("conversation", None),
        protocol.error("internal", "Something went wrong. Try again later."),
        protocol.end("visitor_ended"),
    ],
    ids=lambda message: str(message["type"]),
)
def test_builders_produce_schema_valid_messages(message: dict[str, Any]) -> None:
    assert protocol.is_valid_server_message(message)


def test_limit_reset_time_is_sent_in_utc() -> None:
    eastern = timezone(timedelta(hours=-5))
    message = protocol.limit_reached(
        "visitor_window", datetime(2026, 12, 7, 13, 30, tzinfo=eastern)
    )
    assert message["resetsAt"] == "2026-12-07T18:30:00Z"


def test_limit_reset_time_must_have_a_timezone() -> None:
    with pytest.raises(ValueError, match="timezone-aware"):
        protocol.limit_reached("visitor_window", datetime(2026, 12, 7, 13, 30))
