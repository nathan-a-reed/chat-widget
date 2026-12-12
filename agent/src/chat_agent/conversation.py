"""One WebSocket connection is one voice conversation between a visitor and Nova Sonic.

The conversation follows ``protocol/README.md``: it waits for ``start``, claims the session
record once, opens the model stream and answers ``ready``. From then on it relays audio both
ways, sends captions, meters cost into the ledger, and ends the conversation on the visitor's
``end``, silence, the maximum length, a refused charge, the kill switch or the content filter.
"""

import asyncio
import base64
import contextlib
import logging
import math
import sys
import time
import uuid
from array import array
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from datetime import UTC, datetime
from decimal import Decimal
from typing import Any, Protocol

import usage_ledger

from chat_agent import protocol, sonic_events
from chat_agent.config import AgentConfig
from chat_agent.controls import ContentFilter, KillSwitch
from chat_agent.ledger import Ledger, Session, refund_amount
from chat_agent.meter import Meter
from chat_agent.model_stream import ModelStream
from chat_agent.protocol import EndReason, ErrorCode, ProtocolError, ServerMessage
from chat_agent.translator import (
    AgentAudio,
    Interrupted,
    ModelOutput,
    OutputTranslator,
    Transcript,
    Usage,
)

logger = logging.getLogger("chat_agent")

START_TIMEOUT_SECONDS = 10.0
TICK_SECONDS = 1.0
METER_INTERVAL_SECONDS = 10.0
# The next chunk is charged once this share of what has been charged is used.
RECHARGE_THRESHOLD = Decimal("0.8")
# After a refused charge, the agent's reply counts as finished after this much silence from it,
# and the conversation ends regardless after the grace period.
REPLY_FINISHED_SECONDS = 1.5
LIMIT_GRACE_SECONDS = 15.0
FINAL_EVENTS_DRAIN_SECONDS = 3.0
MAX_AUDIO_MESSAGE_BYTES = 49_152
# Speech after the browser's noise suppression sits well above this RMS (full scale 1.0).
VOICE_RMS_THRESHOLD = 0.02

ERROR_MESSAGES: dict[ErrorCode, str] = {
    "bad_request": "The conversation stopped unexpectedly. Start again.",
    "session_unavailable": "This conversation link has expired. Start again.",
    "model_unavailable": "The voice service is unavailable. Try again in a few minutes.",
    "content_blocked": "The conversation was ended because of its content.",
    "internal": "Something went wrong. Try again later.",
}
CLOSE_CODES: dict[ErrorCode, int] = {
    "bad_request": 1008,
    "session_unavailable": 1008,
    "model_unavailable": 1011,
    "content_blocked": 1008,
    "internal": 1011,
}


class ClientSocket(Protocol):
    async def receive(self) -> str | bytes | None:
        """The next frame from the widget, or None once it disconnects."""
        ...

    async def send(self, message: ServerMessage) -> None: ...

    async def close(self, code: int) -> None: ...


class Clock(Protocol):
    def monotonic(self) -> float: ...

    def utc_now(self) -> datetime: ...

    async def sleep(self, seconds: float) -> None: ...


class SystemClock:
    def monotonic(self) -> float:
        return time.monotonic()

    def utc_now(self) -> datetime:
        return datetime.now(UTC)

    async def sleep(self, seconds: float) -> None:
        await asyncio.sleep(seconds)


@dataclass(frozen=True)
class Services:
    open_model: Callable[[], Awaitable[ModelStream]]
    ledger: Ledger
    kill_switch: KillSwitch
    content_filter: ContentFilter
    clock: Clock


@dataclass(frozen=True)
class Ended:
    reason: EndReason


@dataclass(frozen=True)
class Failed:
    code: ErrorCode


@dataclass(frozen=True)
class Disconnected:
    pass


Outcome = Ended | Failed | Disconnected


def pcm16_rms(pcm: bytes) -> float:
    """Root mean square of little-endian 16-bit PCM, scaled so full scale is 1.0."""
    usable = len(pcm) - (len(pcm) % 2)
    if usable == 0:
        return 0.0
    samples = array("h")
    samples.frombytes(pcm[:usable])
    if sys.byteorder == "big":
        samples.byteswap()
    return math.sqrt(sum(s * s for s in samples) / len(samples)) / 32768.0


class Conversation:
    def __init__(
        self,
        socket: ClientSocket,
        session_id: str | None,
        config: AgentConfig,
        services: Services,
    ) -> None:
        self._socket = socket
        self._session_id = session_id
        self._config = config
        self._services = services
        self._clock = services.clock
        self._translator = OutputTranslator()
        self._prompt_name = str(uuid.uuid4())
        self._audio_content_name = str(uuid.uuid4())
        self._outcome: asyncio.Future[Outcome] = asyncio.get_running_loop().create_future()
        self._filter_tasks: set[asyncio.Task[None]] = set()
        self._session: Session | None = None
        self._meter: Meter | None = None
        self._started_at = 0.0
        self._last_activity = 0.0
        self._last_agent_audio = 0.0
        self._limit_refused_at: float | None = None
        self._content_interventions = 0

    async def run(self) -> None:
        if not await self._receive_start():
            return
        session = await self._services.ledger.claim(self._session_id) if self._session_id else None
        if session is None:
            await self._fail("session_unavailable")
            return
        self._session = session

        try:
            model = await self._services.open_model()
            await self._send_setup_events(model)
        except Exception:
            logger.exception("model_setup_failed", extra=self._log_fields())
            await self._fail("model_unavailable")
            await self._settle(Decimal(0))
            return

        self._started_at = self._clock.monotonic()
        self._last_activity = self._started_at
        self._meter = Meter(
            self._config.token_prices, self._config.usd_per_minute, self._started_at
        )
        await self._socket.send(protocol.ready(self._config.max_duration_seconds))
        logger.info("conversation_started", extra=self._log_fields())

        inbound = asyncio.create_task(self._relay_client_to_model(model))
        outbound = asyncio.create_task(self._relay_model_to_client(model))
        ticker = asyncio.create_task(self._tick())
        outcome = await self._outcome

        for task in (inbound, ticker, *self._filter_tasks):
            task.cancel()
        await self._end_model_stream(model)
        # The final usage report can arrive after the stream is told to end.
        with contextlib.suppress(TimeoutError, asyncio.CancelledError):
            await asyncio.wait_for(outbound, timeout=FINAL_EVENTS_DRAIN_SECONDS)
        outbound.cancel()

        used = self._meter.used_usd(self._clock.monotonic())
        await self._report(outcome)
        await self._settle(used)
        self._log_summary(outcome, used)

    async def _receive_start(self) -> bool:
        try:
            raw = await asyncio.wait_for(self._socket.receive(), timeout=START_TIMEOUT_SECONDS)
        except TimeoutError:
            await self._fail("bad_request")
            return False
        if raw is None:
            return False
        try:
            message = protocol.parse_client_message(raw) if isinstance(raw, str) else None
        except ProtocolError:
            message = None
        if message is None or message["type"] != "start":
            await self._fail("bad_request")
            return False
        return True

    async def _send_setup_events(self, model: ModelStream) -> None:
        await model.send(sonic_events.session_start())
        voice_id = self._config.voice_for(self._session.voice_id if self._session else None)
        await model.send(sonic_events.prompt_start(self._prompt_name, voice_id))
        for event in sonic_events.system_prompt_events(
            self._prompt_name, str(uuid.uuid4()), self._config.system_prompt
        ):
            await model.send(event)
        await model.send(
            sonic_events.audio_content_start(self._prompt_name, self._audio_content_name)
        )

    def _finish(self, outcome: Outcome) -> None:
        if not self._outcome.done():
            self._outcome.set_result(outcome)

    async def _relay_client_to_model(self, model: ModelStream) -> None:
        while True:
            raw = await self._socket.receive()
            if raw is None:
                self._finish(Disconnected())
                return
            try:
                if not isinstance(raw, str):
                    raise ProtocolError("Binary frames are not part of the protocol")
                message = protocol.parse_client_message(raw)
            except ProtocolError:
                self._finish(Failed("bad_request"))
                return
            if message["type"] == "end":
                self._finish(Ended("visitor_ended"))
                return
            if message["type"] == "start":
                self._finish(Failed("bad_request"))
                return
            if self._limit_refused_at is not None:
                # The agent finishes its current reply and starts no new one.
                continue
            data = message["data"]
            if pcm16_rms(base64.b64decode(data)) >= VOICE_RMS_THRESHOLD:
                self._last_activity = self._clock.monotonic()
            await model.send(
                sonic_events.audio_input(self._prompt_name, self._audio_content_name, data)
            )

    async def _relay_model_to_client(self, model: ModelStream) -> None:
        try:
            async for event in model.events():
                for output in self._translator.translate(event):
                    await self._handle_model_output(output)
        except Exception:
            logger.exception("model_stream_failed", extra=self._log_fields())
            self._finish(Failed("model_unavailable"))
            return
        # The stream only ends on its own if the model ended the session.
        self._finish(Failed("model_unavailable"))

    async def _handle_model_output(self, output: ModelOutput) -> None:
        if isinstance(output, Usage):
            if self._meter is not None:
                self._meter.record_usage(output.totals)
            return
        if self._outcome.done():
            return
        now = self._clock.monotonic()
        if isinstance(output, AgentAudio):
            self._last_activity = now
            self._last_agent_audio = now
            for offset in range(0, len(output.pcm), MAX_AUDIO_MESSAGE_BYTES):
                chunk = output.pcm[offset : offset + MAX_AUDIO_MESSAGE_BYTES]
                await self._socket.send(protocol.audio(chunk))
        elif isinstance(output, Transcript):
            await self._socket.send(
                protocol.transcript(output.role, output.text, final=output.final)
            )
            if output.role == "user" and output.final:
                task = asyncio.create_task(self._check_content(output.text))
                self._filter_tasks.add(task)
                task.add_done_callback(self._filter_tasks.discard)
        elif isinstance(output, Interrupted):
            await self._socket.send(protocol.interrupted())

    async def _check_content(self, text: str) -> None:
        try:
            blocked = await self._services.content_filter.blocks(text)
        except Exception:
            # Failing open keeps a filter outage from ending every conversation.
            logger.warning("content_filter_failed", exc_info=True, extra=self._log_fields())
            return
        if blocked:
            self._content_interventions += 1
            self._finish(Failed("content_blocked"))

    async def _tick(self) -> None:
        next_meter_at = self._started_at
        while True:
            now = self._clock.monotonic()
            if now - self._started_at >= self._config.max_duration_seconds:
                self._finish(Ended("max_duration"))
                return
            if now - self._last_activity >= self._config.idle_seconds:
                self._finish(Ended("idle"))
                return
            if self._limit_refused_at is not None and (
                now - self._last_agent_audio >= REPLY_FINISHED_SECONDS
                or now - self._limit_refused_at >= LIMIT_GRACE_SECONDS
            ):
                self._finish(Ended("limit_reached"))
                return
            if now >= next_meter_at:
                next_meter_at = now + METER_INTERVAL_SECONDS
                if await self._kill_switch_on():
                    self._finish(Ended("service_paused"))
                    return
                try:
                    await self._charge_if_needed(now)
                except Exception:
                    logger.exception("ledger_charge_failed", extra=self._log_fields())
                    self._finish(Failed("internal"))
                    return
            await self._clock.sleep(TICK_SECONDS)

    async def _kill_switch_on(self) -> bool:
        try:
            return await self._services.kill_switch.is_on()
        except Exception:
            logger.warning("kill_switch_unreadable", exc_info=True, extra=self._log_fields())
            return False

    async def _charge_if_needed(self, now: float) -> None:
        if self._limit_refused_at is not None or self._session is None or self._meter is None:
            return
        used = self._meter.used_usd(now)
        while used >= self._session.charged_usd * RECHARGE_THRESHOLD:
            utc_now = self._clock.utc_now()
            charged = await self._services.ledger.charge(
                self._session, self._config.chunk_usd, utc_now
            )
            if charged is None:
                self._limit_refused_at = now
                await self._socket.send(
                    protocol.limit_reached("global_month", usage_ledger.next_period_start(utc_now))
                )
                return
            self._session = charged

    async def _end_model_stream(self, model: ModelStream) -> None:
        try:
            await model.send(sonic_events.content_end(self._prompt_name, self._audio_content_name))
            await model.send(sonic_events.prompt_end(self._prompt_name))
            await model.send(sonic_events.session_end())
            await model.close()
        except Exception:
            logger.warning("model_close_failed", exc_info=True, extra=self._log_fields())

    async def _report(self, outcome: Outcome) -> None:
        if isinstance(outcome, Ended):
            await self._send_quietly(protocol.end(outcome.reason))
            await self._close(1000)
        elif isinstance(outcome, Failed):
            await self._fail(outcome.code)
        else:
            await self._close(1000)

    async def _fail(self, code: ErrorCode) -> None:
        await self._send_quietly(protocol.error(code, ERROR_MESSAGES[code]))
        await self._close(CLOSE_CODES[code])

    async def _send_quietly(self, message: ServerMessage) -> None:
        with contextlib.suppress(Exception):
            await self._socket.send(message)

    async def _close(self, code: int) -> None:
        with contextlib.suppress(Exception):
            await self._socket.close(code)

    async def _settle(self, used: Decimal) -> None:
        if self._session is None:
            return
        refund = refund_amount(self._session, used, self._config.chunk_usd)
        try:
            await self._services.ledger.settle(self._session, used, refund)
        except Exception:
            # Nothing is refunded, so the ledger overcounts rather than undercounts.
            logger.exception("ledger_settle_failed", extra=self._log_fields())

    def _log_fields(self) -> dict[str, Any]:
        return {"fields": {"sessionId": self._session_id}}

    def _log_summary(self, outcome: Outcome, used: Decimal) -> None:
        result: str
        if isinstance(outcome, Ended):
            result = outcome.reason
        elif isinstance(outcome, Failed):
            result = f"error:{outcome.code}"
        else:
            result = "disconnected"
        meter = self._meter
        fields: dict[str, Any] = {
            "sessionId": self._session_id,
            "result": result,
            "durationSeconds": round(self._clock.monotonic() - self._started_at, 1),
            "usedUsd": str(used),
            "chargedUsd": str(self._session.charged_usd) if self._session else None,
            "meterSource": meter.source if meter else None,
            "tokens": meter.totals.as_dict() if meter and meter.totals else None,
            "contentInterventions": self._content_interventions,
        }
        logger.info("conversation_ended", extra={"fields": fields})
