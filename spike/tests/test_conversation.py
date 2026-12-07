import asyncio
import base64
import json
import struct
from collections.abc import AsyncIterator, Iterator
from typing import Any

import pytest
from starlette.testclient import TestClient

from spike_agent import main

VOICED_PCM = struct.pack("<4h", 8000, -8000, 8000, -8000)
AGENT_PCM = struct.pack("<2h", 100, -100)


class FakeModelStream:
    """Replies once the first audio arrives, then stays open until closed."""

    def __init__(self) -> None:
        self.sent: list[dict[str, Any]] = []
        self._audio_received = asyncio.Event()
        self._closed = asyncio.Event()

    async def send(self, event: dict[str, Any]) -> None:
        self.sent.append(event)
        if "audioInput" in event["event"]:
            self._audio_received.set()

    async def events(self) -> AsyncIterator[dict[str, Any]]:
        await self._audio_received.wait()
        script: list[dict[str, Any]] = [
            {"event": {"contentStart": {"contentId": "u", "role": "USER", "type": "TEXT"}}},
            {"event": {"textOutput": {"contentId": "u", "content": "Who is Nathan?"}}},
            {
                "event": {
                    "audioOutput": {
                        "contentId": "a",
                        "content": base64.b64encode(AGENT_PCM).decode(),
                    }
                }
            },
            {
                "event": {
                    "usageEvent": {
                        "details": {
                            "total": {
                                "input": {"speechTokens": 12, "textTokens": 300},
                                "output": {"speechTokens": 8, "textTokens": 4},
                            }
                        }
                    }
                }
            },
        ]
        for event in script:
            yield event
        await self._closed.wait()

    async def close(self) -> None:
        self._closed.set()


@pytest.fixture
def model(monkeypatch: pytest.MonkeyPatch) -> Iterator[FakeModelStream]:
    fake = FakeModelStream()

    async def open_model(region: str, model_id: str) -> FakeModelStream:
        return fake

    monkeypatch.setattr(main, "OPEN_MODEL", open_model)
    yield fake


def receive_until(ws: Any, message_type: str) -> list[Any]:
    received: list[Any] = []
    while True:
        message = ws.receive()
        if message.get("bytes") is not None:
            received.append(message["bytes"])
            continue
        parsed = json.loads(message["text"])
        received.append(parsed)
        if parsed["type"] == message_type:
            return received


def test_conversation_bridges_audio_transcripts_and_usage(model: FakeModelStream) -> None:
    with TestClient(main.app).websocket_connect("/ws") as ws:
        ws.send_json({"type": "start", "audioMode": "binary", "voiceId": "tiffany"})
        ready = ws.receive_json()
        ws.send_bytes(VOICED_PCM)
        replies = receive_until(ws, "usage")
        ws.send_json({"type": "end"})
        summary = receive_until(ws, "summary")[-1]

    assert ready["type"] == "ready"
    assert ready["voiceId"] == "tiffany"
    assert AGENT_PCM in replies
    assert {
        "type": "transcript",
        "role": "user",
        "stage": None,
        "text": "Who is Nathan?",
    } in replies
    assert any(isinstance(r, dict) and r["type"] == "latency" for r in replies)
    assert summary["endReason"] == "client_ended"
    assert summary["tokens"] == {
        "inputSpeech": 12,
        "inputText": 300,
        "outputSpeech": 8,
        "outputText": 4,
    }
    assert summary["agentSideLatency"]["count"] == 1


def test_model_receives_setup_then_audio_then_a_clean_shutdown(model: FakeModelStream) -> None:
    with TestClient(main.app).websocket_connect("/ws") as ws:
        ws.send_json({"type": "start", "audioMode": "json"})
        ws.receive_json()
        ws.send_json({"type": "audio", "data": base64.b64encode(VOICED_PCM).decode()})
        receive_until(ws, "usage")
        ws.send_json({"type": "end"})
        receive_until(ws, "summary")

    names = [next(iter(event["event"])) for event in model.sent]
    assert names[:4] == ["sessionStart", "promptStart", "contentStart", "textInput"]
    assert names[-3:] == ["contentEnd", "promptEnd", "sessionEnd"]
    audio = next(e["event"]["audioInput"] for e in model.sent if "audioInput" in e["event"])
    assert base64.b64decode(audio["content"]) == VOICED_PCM


def test_json_audio_mode_returns_agent_audio_as_base64_messages(model: FakeModelStream) -> None:
    with TestClient(main.app).websocket_connect("/ws") as ws:
        ws.send_json({"type": "start", "audioMode": "json"})
        ws.receive_json()
        ws.send_bytes(VOICED_PCM)
        replies = receive_until(ws, "usage")
        ws.send_json({"type": "end"})

    audio = [r for r in replies if isinstance(r, dict) and r["type"] == "audio"]
    assert base64.b64decode(audio[0]["data"]) == AGENT_PCM


def test_a_first_message_other_than_start_is_refused(model: FakeModelStream) -> None:
    with TestClient(main.app).websocket_connect("/ws") as ws:
        ws.send_json({"type": "hello"})

        assert ws.receive_json() == {"type": "error", "message": "The first message must be start."}
    assert model.sent == []
