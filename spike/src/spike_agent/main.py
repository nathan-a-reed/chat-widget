"""AgentCore Runtime entry point: one WebSocket connection is one voice conversation.

Spike protocol (browser <-> agent):

- Browser sends a ``start`` message first: ``{"type": "start", "audioMode": "binary" | "json",
  "modelId": ..., "voiceId": ...}``. Then microphone audio as 16 kHz mono 16-bit PCM, either as
  binary frames or as ``{"type": "audio", "data": <base64>}``, and ``{"type": "end"}`` to finish.
- Agent sends ``ready``, agent audio as 24 kHz mono 16-bit PCM (binary frames or ``audio``
  messages), ``transcript``, ``interrupted``, ``usage``, ``latency``, ``guardrail``, ``error``
  and a final ``summary``.
"""

import asyncio
import base64
import binascii
import contextlib
import json
import logging
import sys
import time
import uuid
from collections.abc import Awaitable, Callable
from typing import Any

import boto3
from bedrock_agentcore.runtime import BedrockAgentCoreApp
from starlette.websockets import WebSocket, WebSocketDisconnect

from spike_agent import sonic_events
from spike_agent.config import AgentConfig, load_config
from spike_agent.metrics import (
    VOICE_RMS_THRESHOLD,
    TurnLatencyTracker,
    UsageTracker,
    latency_stats,
    pcm16_rms,
)
from spike_agent.sonic_session import ModelStream, SonicStreamError, open_sonic
from spike_agent.translator import OutputTranslator


class JsonFormatter(logging.Formatter):
    def format(self, record: logging.LogRecord) -> str:
        entry: dict[str, Any] = {
            "level": record.levelname,
            "logger": record.name,
            "message": record.getMessage(),
        }
        fields = getattr(record, "fields", None)
        if isinstance(fields, dict):
            entry.update(fields)
        if record.exc_info and record.exc_info[0] is not None:
            entry["error"] = record.exc_info[0].__name__
        return json.dumps(entry)


handler = logging.StreamHandler(sys.stdout)
handler.setFormatter(JsonFormatter())
logging.basicConfig(level=logging.INFO, handlers=[handler], force=True)
logger = logging.getLogger("spike_agent")

app = BedrockAgentCoreApp()
CONFIG = load_config()
GUARDRAIL_DRAIN_SECONDS = 3.0
FINAL_EVENTS_DRAIN_SECONDS = 3.0

ModelOpener = Callable[[str, str], Awaitable[ModelStream]]
OPEN_MODEL: ModelOpener = open_sonic


class Conversation:
    def __init__(
        self,
        websocket: WebSocket,
        session_id: str | None,
        config: AgentConfig,
        open_model: ModelOpener,
    ) -> None:
        self._ws = websocket
        self._open_model = open_model
        self._session_id = session_id or "unknown"
        self._config = config
        self._send_lock = asyncio.Lock()
        self._binary_audio = True
        self._prompt_name = str(uuid.uuid4())
        self._audio_content_name = str(uuid.uuid4())
        self._latency = TurnLatencyTracker()
        self._translator = OutputTranslator()
        self._usage: UsageTracker | None = None
        self._interruptions = 0
        self._guardrail_latencies: list[float] = []
        self._guardrail_interventions = 0
        self._guardrail_tasks: set[asyncio.Task[None]] = set()
        self._guardrail_client: Any = (
            boto3.client("bedrock-runtime", region_name=config.region)
            if config.guardrail_id
            else None
        )

    async def run(self) -> None:
        try:
            start = await asyncio.wait_for(
                self._ws.receive_json(), timeout=self._config.start_timeout_seconds
            )
        except (TimeoutError, WebSocketDisconnect, json.JSONDecodeError, KeyError):
            await self._close(code=1008)
            return
        if not isinstance(start, dict) or start.get("type") != "start":
            await self._send({"type": "error", "message": "The first message must be start."})
            await self._close(code=1008)
            return

        self._binary_audio = start.get("audioMode", "binary") != "json"
        model_id = self._config.resolve_model_id(start.get("modelId"))
        voice_id = str(start.get("voiceId") or self._config.default_voice_id)

        setup_started = time.monotonic()
        try:
            sonic = await self._open_model(self._config.region, model_id)
            await self._send_setup_events(sonic, voice_id)
        except Exception:
            logger.exception("sonic_setup_failed", extra={"fields": self._log_fields(model_id)})
            await self._send({"type": "error", "message": "Could not start the voice model."})
            await self._close(code=1011)
            return

        started = time.monotonic()
        self._usage = UsageTracker(started_at=started)
        await self._send(
            {
                "type": "ready",
                "sessionId": self._session_id,
                "modelId": model_id,
                "voiceId": voice_id,
                "setupSeconds": round(started - setup_started, 3),
                "maxConversationSeconds": self._config.max_conversation_seconds,
            }
        )

        inbound = asyncio.create_task(self._pump_client_to_model(sonic), name="inbound")
        outbound = asyncio.create_task(self._pump_model_to_client(sonic), name="outbound")
        deadline = asyncio.create_task(
            asyncio.sleep(self._config.max_conversation_seconds, result="max_duration"),
            name="deadline",
        )
        done, _ = await asyncio.wait(
            {inbound, outbound, deadline}, return_when=asyncio.FIRST_COMPLETED
        )
        end_reason = self._end_reason(done)

        inbound.cancel()
        deadline.cancel()
        await self._end_model_stream(sonic)
        if not outbound.done():
            # Let the final usage event arrive after sessionEnd, then stop waiting.
            with contextlib.suppress(TimeoutError, asyncio.CancelledError):
                await asyncio.wait_for(outbound, timeout=FINAL_EVENTS_DRAIN_SECONDS)
        outbound.cancel()
        if self._guardrail_tasks:
            await asyncio.wait(self._guardrail_tasks, timeout=GUARDRAIL_DRAIN_SECONDS)

        summary = self._summary(model_id, voice_id, end_reason, time.monotonic() - started)
        logger.info("conversation_summary", extra={"fields": summary})
        await self._send({"type": "summary", **summary})
        await self._close(code=1000)

    async def _send_setup_events(self, sonic: ModelStream, voice_id: str) -> None:
        await sonic.send(sonic_events.session_start())
        await sonic.send(sonic_events.prompt_start(self._prompt_name, voice_id))
        for event in sonic_events.system_prompt_events(
            self._prompt_name, str(uuid.uuid4()), self._config.system_prompt
        ):
            await sonic.send(event)
        await sonic.send(
            sonic_events.audio_content_start(self._prompt_name, self._audio_content_name)
        )

    async def _pump_client_to_model(self, sonic: ModelStream) -> str:
        while True:
            message = await self._ws.receive()
            if message["type"] == "websocket.disconnect":
                return "client_disconnected"
            raw_bytes = message.get("bytes")
            if raw_bytes is not None:
                await self._forward_audio(sonic, raw_bytes)
                continue
            text = message.get("text")
            if text is None:
                continue
            try:
                parsed = json.loads(text)
            except json.JSONDecodeError:
                continue
            if not isinstance(parsed, dict):
                continue
            if parsed.get("type") == "end":
                return "client_ended"
            if parsed.get("type") == "audio" and isinstance(parsed.get("data"), str):
                try:
                    pcm = base64.b64decode(parsed["data"], validate=True)
                except binascii.Error:
                    continue
                await self._forward_audio(sonic, pcm)

    async def _forward_audio(self, sonic: ModelStream, pcm: bytes) -> None:
        self._latency.on_user_audio(time.monotonic(), pcm16_rms(pcm) >= VOICE_RMS_THRESHOLD)
        await sonic.send(
            sonic_events.audio_input(
                self._prompt_name,
                self._audio_content_name,
                base64.b64encode(pcm).decode("ascii"),
            )
        )

    async def _pump_model_to_client(self, sonic: ModelStream) -> str:
        try:
            async for event in sonic.events():
                await self._handle_model_event(event)
        except Exception as error:
            # Service errors (throttling, validation, model access) arrive as exceptions raised
            # while reading; error events in the stream arrive as SonicStreamError.
            detail = str(error) if isinstance(error, SonicStreamError) else str(error)[:300]
            logger.error(
                "sonic_stream_error",
                extra={"fields": {"errorType": type(error).__name__, "detail": detail}},
            )
            await self._send({"type": "error", "message": "The voice model stream failed."})
            return "model_error"
        return "model_stream_ended"

    async def _handle_model_event(self, event: dict[str, Any]) -> None:
        body = event.get("event", {})
        usage_event = body.get("usageEvent") if isinstance(body, dict) else None
        if isinstance(usage_event, dict) and self._usage is not None:
            totals = self._usage.on_usage_event(usage_event, time.monotonic())
            await self._send({"type": "usage", "tokens": totals.as_dict()})

        for message in self._translator.translate(event):
            kind = message["type"]
            if kind == "audio":
                latency = self._latency.on_assistant_audio(time.monotonic())
                if latency is not None:
                    await self._send({"type": "latency", "agentSideSeconds": round(latency, 3)})
                await self._send_audio(message["data"])
                continue
            if kind == "interrupted":
                self._interruptions += 1
            if (
                kind == "transcript"
                and message["role"] == "user"
                and message["stage"] == "FINAL"
                and self._guardrail_client is not None
            ):
                task = asyncio.create_task(self._check_guardrail(message["text"]))
                self._guardrail_tasks.add(task)
                task.add_done_callback(self._guardrail_tasks.discard)
            await self._send(message)

    async def _check_guardrail(self, text: str) -> None:
        started = time.monotonic()
        try:
            response = await asyncio.to_thread(
                self._guardrail_client.apply_guardrail,
                guardrailIdentifier=self._config.guardrail_id,
                guardrailVersion=self._config.guardrail_version,
                source="INPUT",
                content=[{"text": {"text": text}}],
            )
        except Exception:
            logger.exception("guardrail_failed")
            return
        elapsed = time.monotonic() - started
        self._guardrail_latencies.append(elapsed)
        action = str(response.get("action", "NONE"))
        if action == "GUARDRAIL_INTERVENED":
            self._guardrail_interventions += 1
        await self._send(
            {"type": "guardrail", "action": action, "latencySeconds": round(elapsed, 3)}
        )

    async def _end_model_stream(self, sonic: ModelStream) -> None:
        try:
            await sonic.send(sonic_events.content_end(self._prompt_name, self._audio_content_name))
            await sonic.send(sonic_events.prompt_end(self._prompt_name))
            await sonic.send(sonic_events.session_end())
            await sonic.close()
        except Exception:
            logger.exception("sonic_close_failed")

    async def _send_audio(self, base64_pcm: str) -> None:
        if self._binary_audio:
            try:
                await self._send_bytes(base64.b64decode(base64_pcm))
            except binascii.Error:
                return
        else:
            await self._send({"type": "audio", "data": base64_pcm})

    async def _send(self, message: dict[str, Any]) -> None:
        async with self._send_lock:
            with contextlib.suppress(WebSocketDisconnect, RuntimeError):
                await self._ws.send_json(message)

    async def _send_bytes(self, data: bytes) -> None:
        async with self._send_lock:
            with contextlib.suppress(WebSocketDisconnect, RuntimeError):
                await self._ws.send_bytes(data)

    async def _close(self, code: int) -> None:
        with contextlib.suppress(RuntimeError):
            await self._ws.close(code=code)

    @staticmethod
    def _end_reason(done: set[asyncio.Task[Any]]) -> str:
        for task in done:
            if not task.cancelled() and task.exception() is None:
                return str(task.result())
        for task in done:
            if not task.cancelled() and task.exception() is not None:
                return f"failed:{type(task.exception()).__name__}"
        return "unknown"

    def _log_fields(self, model_id: str) -> dict[str, Any]:
        return {"sessionId": self._session_id, "modelId": model_id}

    def _summary(
        self, model_id: str, voice_id: str, end_reason: str, duration_seconds: float
    ) -> dict[str, Any]:
        usage = self._usage
        return {
            "sessionId": self._session_id,
            "modelId": model_id,
            "voiceId": voice_id,
            "audioMode": "binary" if self._binary_audio else "json",
            "endReason": end_reason,
            "durationSeconds": round(duration_seconds, 1),
            "tokens": usage.totals.as_dict() if usage else None,
            "usageEvents": {
                "count": len(usage.event_offsets_seconds) if usage else 0,
                **(usage.interval_stats() if usage else {}),
            },
            "agentSideLatency": latency_stats(self._latency.latencies_seconds),
            "interruptions": self._interruptions,
            "guardrail": {
                "enabled": self._guardrail_client is not None,
                "interventions": self._guardrail_interventions,
                "latency": latency_stats(self._guardrail_latencies),
            },
        }


@app.websocket
async def handle_websocket(websocket: WebSocket, context: Any) -> None:
    await websocket.accept()
    session_id = getattr(context, "session_id", None)
    await Conversation(websocket, session_id, CONFIG, OPEN_MODEL).run()


if __name__ == "__main__":
    app.run()
