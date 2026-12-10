"""Fakes at the conversation's boundaries: the widget's socket, the model stream, the ledger,
the kill switch, the content filter and the clock."""

import asyncio
import base64
import json
import struct
from collections.abc import AsyncIterator
from dataclasses import dataclass, field, replace
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from typing import Any

from chat_agent.config import AgentConfig
from chat_agent.conversation import Conversation, Services
from chat_agent.ledger import Session
from chat_agent.meter import TokenPrices
from chat_agent.protocol import ServerMessage

VOICED_PCM = struct.pack("<4h", 8000, -8000, 8000, -8000)
SILENT_PCM = struct.pack("<4h", 0, 0, 0, 0)
AGENT_PCM = struct.pack("<2h", 100, -100)
CLOCK_START = datetime(2026, 12, 8, 15, 0, tzinfo=UTC)


async def settle() -> None:
    """Lets every task that can run, run."""
    for _ in range(50):
        await asyncio.sleep(0)


def make_config(**overrides: Any) -> AgentConfig:
    values: dict[str, Any] = {
        "region": "us-east-1",
        "model_id": "amazon.nova-2-5-sonic",
        "voice_id": "matthew",
        "voices": frozenset({"matthew", "lupe"}),
        "system_prompt": "You are a test assistant.",
        "max_duration_seconds": 600,
        "idle_seconds": 60,
        "ledger_table": "ledger",
        "global_monthly_cap_usd": Decimal("25"),
        "usd_per_minute": Decimal("0.05"),
        "token_prices": TokenPrices(Decimal(3), Decimal(12), Decimal("0.06"), Decimal("0.24")),
        "kill_switch_parameter": "kill-switch",
        "guardrail_id": "guardrail",
        "guardrail_version": "1",
    }
    values.update(overrides)
    return AgentConfig(**values)


class FakeSocket:
    def __init__(self) -> None:
        self._incoming: asyncio.Queue[str | bytes | None] = asyncio.Queue()
        self.sent: list[ServerMessage] = []
        self.close_code: int | None = None

    async def receive(self) -> str | bytes | None:
        return await self._incoming.get()

    async def send(self, message: ServerMessage) -> None:
        self.sent.append(message)

    async def close(self, code: int) -> None:
        self.close_code = code

    def client_sends(self, message: dict[str, Any] | str | bytes | None) -> None:
        self._incoming.put_nowait(json.dumps(message) if isinstance(message, dict) else message)

    def client_sends_audio(self, pcm: bytes) -> None:
        self.client_sends({"type": "audio", "data": base64.b64encode(pcm).decode("ascii")})

    def types(self) -> list[str]:
        return [str(message["type"]) for message in self.sent]

    def last(self, message_type: str) -> ServerMessage:
        return [message for message in self.sent if message["type"] == message_type][-1]


class FakeModel:
    def __init__(self) -> None:
        self.sent: list[dict[str, Any]] = []
        self.closed = False
        self._output: asyncio.Queue[dict[str, Any] | Exception | None] = asyncio.Queue()

    async def send(self, event: dict[str, Any]) -> None:
        self.sent.append(event)

    async def events(self) -> AsyncIterator[dict[str, Any]]:
        while True:
            item = await self._output.get()
            if item is None:
                return
            if isinstance(item, Exception):
                raise item
            yield item

    async def close(self) -> None:
        self.closed = True
        self._output.put_nowait(None)

    def emit(self, *events: dict[str, Any] | Exception) -> None:
        for event in events:
            self._output.put_nowait(event)

    def sent_audio(self) -> list[str]:
        return [
            e["event"]["audioInput"]["content"] for e in self.sent if "audioInput" in e["event"]
        ]


class FakeLedger:
    """One session and the global monthly counter. The Session API's first chunk is already
    charged, as it would be when the agent connects."""

    def __init__(
        self,
        *,
        cap: Decimal = Decimal("25"),
        first_chunk: Decimal = Decimal("0.05"),
        status: str = "reserved",
        voice_id: str | None = None,
    ) -> None:
        self.cap = cap
        self.status = status
        self.voice_id = voice_id
        self.charged = first_chunk
        self.spent = first_chunk
        self.used: Decimal | None = None
        self.refund: Decimal | None = None

    async def claim(self, session_id: str) -> Session | None:
        if self.status != "reserved":
            return None
        self.status = "connected"
        return Session(session_id, self.charged, "2026-12", self.voice_id)

    async def charge(self, session: Session, amount: Decimal, now: datetime) -> Session | None:
        if self.spent + amount > self.cap:
            return None
        self.spent += amount
        self.charged += amount
        return replace(session, charged_usd=session.charged_usd + amount)

    async def settle(self, session: Session, used: Decimal, refund: Decimal) -> None:
        self.status = "ended"
        self.used = used
        self.refund = refund
        self.spent -= refund
        self.charged -= refund


@dataclass
class FakeKillSwitch:
    on: bool = False

    async def is_on(self) -> bool:
        return self.on


@dataclass
class FakeContentFilter:
    blocked: set[str] = field(default_factory=set)
    checked: list[str] = field(default_factory=list)

    async def blocks(self, text: str) -> bool:
        self.checked.append(text)
        return text in self.blocked


class FakeClock:
    """Time moves only when a test advances it; sleepers wake as their time passes."""

    def __init__(self) -> None:
        self.now = 0.0
        self._sleepers: list[tuple[float, asyncio.Future[None]]] = []

    def monotonic(self) -> float:
        return self.now

    def utc_now(self) -> datetime:
        return CLOCK_START + timedelta(seconds=self.now)

    async def sleep(self, seconds: float) -> None:
        future: asyncio.Future[None] = asyncio.get_running_loop().create_future()
        self._sleepers.append((self.now + seconds, future))
        await future

    async def advance(self, seconds: float) -> None:
        for _ in range(int(seconds)):
            self.now += 1
            due = [future for wake_at, future in self._sleepers if wake_at <= self.now]
            self._sleepers = [(w, f) for w, f in self._sleepers if f not in due]
            for future in due:
                if not future.done():
                    future.set_result(None)
            await settle()


@dataclass
class Harness:
    socket: FakeSocket
    model: FakeModel
    ledger: FakeLedger
    kill_switch: FakeKillSwitch
    content_filter: FakeContentFilter
    clock: FakeClock
    task: "asyncio.Task[None]"

    async def finished(self) -> None:
        await asyncio.wait_for(self.task, timeout=2)


async def start_conversation(
    *,
    config: AgentConfig | None = None,
    ledger: FakeLedger | None = None,
    model_fails: bool = False,
    session_id: str | None = "session-1",
    first_message: dict[str, Any] | str | bytes | None = None,
) -> Harness:
    socket = FakeSocket()
    model = FakeModel()
    clock = FakeClock()

    async def open_model() -> FakeModel:
        if model_fails:
            raise ConnectionError("model unreachable")
        return model

    harness_ledger = ledger or FakeLedger()
    kill_switch = FakeKillSwitch()
    content_filter = FakeContentFilter()
    services = Services(
        open_model=open_model,
        ledger=harness_ledger,
        kill_switch=kill_switch,
        content_filter=content_filter,
        clock=clock,
    )
    conversation = Conversation(socket, session_id, config or make_config(), services)
    task = asyncio.create_task(conversation.run())
    socket.client_sends(
        first_message if first_message is not None else {"type": "start", "protocolVersion": 1}
    )
    await settle()
    return Harness(socket, model, harness_ledger, kill_switch, content_filter, clock, task)


def user_says(text: str, content_id: str = "user-1") -> list[dict[str, Any]]:
    return [
        {"event": {"contentStart": {"contentId": content_id, "role": "USER", "type": "TEXT"}}},
        {"event": {"textOutput": {"contentId": content_id, "content": text}}},
    ]


def agent_says(text: str, content_id: str = "agent-1") -> list[dict[str, Any]]:
    return [
        {
            "event": {
                "contentStart": {
                    "contentId": content_id,
                    "role": "ASSISTANT",
                    "type": "TEXT",
                    "additionalModelFields": json.dumps({"generationStage": "FINAL"}),
                }
            }
        },
        {"event": {"textOutput": {"contentId": content_id, "content": text}}},
    ]


def agent_audio(pcm: bytes = AGENT_PCM) -> dict[str, Any]:
    return {"event": {"audioOutput": {"content": base64.b64encode(pcm).decode("ascii")}}}


def usage(input_speech: int, output_speech: int, input_text: int = 0) -> dict[str, Any]:
    return {
        "event": {
            "usageEvent": {
                "details": {
                    "total": {
                        "input": {"speechTokens": input_speech, "textTokens": input_text},
                        "output": {"speechTokens": output_speech, "textTokens": 0},
                    }
                }
            }
        }
    }
