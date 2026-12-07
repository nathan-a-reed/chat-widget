"""Runs the spike agent locally with a stand-in model, to check the page without AWS.

The stand-in waits for speech followed by a pause, then answers with a one-second tone, a
transcript line and a usage event. Pair it with ``serve.py --local``.

    uv run tools/local_agent.py
"""

import asyncio
import base64
import math
import struct
from collections.abc import AsyncIterator
from typing import Any

from spike_agent import main
from spike_agent.metrics import VOICE_RMS_THRESHOLD, pcm16_rms

PAUSE_SECONDS = 0.6
TONE_RATE = 24_000


def tone_chunks(seconds: float = 1.0, frequency: float = 440.0) -> list[str]:
    samples = [
        int(8000 * math.sin(2 * math.pi * frequency * n / TONE_RATE))
        for n in range(int(TONE_RATE * seconds))
    ]
    chunk = TONE_RATE // 10
    return [
        base64.b64encode(struct.pack(f"<{len(part)}h", *part)).decode()
        for part in (samples[i : i + chunk] for i in range(0, len(samples), chunk))
    ]


class ToneModel:
    def __init__(self) -> None:
        self._queue: asyncio.Queue[dict[str, Any] | None] = asyncio.Queue()
        self._heard_voice = False
        self._silence_task: asyncio.Task[None] | None = None
        self._turns = 0

    async def send(self, event: dict[str, Any]) -> None:
        body = event["event"]
        if "sessionEnd" in body:
            await self._queue.put(None)
            return
        audio = body.get("audioInput")
        if audio is None:
            return
        if pcm16_rms(base64.b64decode(audio["content"])) >= VOICE_RMS_THRESHOLD:
            self._heard_voice = True
            if self._silence_task:
                self._silence_task.cancel()
            self._silence_task = asyncio.create_task(self._reply_after_pause())

    async def _reply_after_pause(self) -> None:
        await asyncio.sleep(PAUSE_SECONDS)
        self._turns += 1
        await self._queue.put(
            {
                "event": {
                    "textOutput": {"role": "USER", "content": f"(local test turn {self._turns})"}
                }
            }
        )
        for chunk in tone_chunks():
            await self._queue.put({"event": {"audioOutput": {"content": chunk}}})
        total = {
            "input": {"speechTokens": 25 * self._turns},
            "output": {"speechTokens": 40 * self._turns},
        }
        await self._queue.put({"event": {"usageEvent": {"details": {"total": total}}}})

    async def events(self) -> AsyncIterator[dict[str, Any]]:
        while (event := await self._queue.get()) is not None:
            yield event

    async def close(self) -> None:
        await self._queue.put(None)


async def open_tone_model(region: str, model_id: str) -> ToneModel:
    return ToneModel()


if __name__ == "__main__":
    main.OPEN_MODEL = open_tone_model
    main.app.run(port=8080)
