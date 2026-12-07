"""Measurements the spike exists to collect: token usage, reply latency and stream behaviour."""

import itertools
import math
import statistics
import sys
from array import array
from dataclasses import dataclass, field
from typing import Any

# Speech at normal level sits well above this RMS (full scale = 1.0); room noise after the
# browser's noise suppression sits below it. Tuned by ear, which is enough for a latency probe.
VOICE_RMS_THRESHOLD = 0.02


def pcm16_rms(pcm: bytes) -> float:
    """Root mean square of little-endian 16-bit PCM, scaled so full scale is 1.0."""
    usable = len(pcm) - (len(pcm) % 2)
    if usable == 0:
        return 0.0
    samples = array("h")
    samples.frombytes(pcm[:usable])
    if sys.byteorder == "big":
        samples.byteswap()
    mean_square = sum(s * s for s in samples) / len(samples)
    return math.sqrt(mean_square) / 32768.0


class TurnLatencyTracker:
    """Time from the visitor's last voiced audio to the agent's first audio in reply.

    Measured where the agent sees the audio, so it excludes the browser-to-AgentCore network
    legs. The page measures the same interval end to end.
    """

    def __init__(self) -> None:
        self._last_voice_at: float | None = None
        self._awaiting_reply = False
        self.latencies_seconds: list[float] = []

    def on_user_audio(self, now: float, voiced: bool) -> None:
        if voiced:
            self._last_voice_at = now
            self._awaiting_reply = True

    def on_assistant_audio(self, now: float) -> float | None:
        if not self._awaiting_reply or self._last_voice_at is None:
            return None
        self._awaiting_reply = False
        latency = now - self._last_voice_at
        self.latencies_seconds.append(latency)
        return latency


@dataclass
class TokenCounts:
    input_speech: int = 0
    input_text: int = 0
    output_speech: int = 0
    output_text: int = 0

    @classmethod
    def from_usage_block(cls, block: dict[str, Any]) -> "TokenCounts":
        source_input = block.get("input", {})
        source_output = block.get("output", {})
        return cls(
            input_speech=int(source_input.get("speechTokens", 0)),
            input_text=int(source_input.get("textTokens", 0)),
            output_speech=int(source_output.get("speechTokens", 0)),
            output_text=int(source_output.get("textTokens", 0)),
        )

    def as_dict(self) -> dict[str, int]:
        return {
            "inputSpeech": self.input_speech,
            "inputText": self.input_text,
            "outputSpeech": self.output_speech,
            "outputText": self.output_text,
        }


@dataclass
class UsageTracker:
    """Collects Nova Sonic usageEvent totals and how often they arrive.

    The ledger design meters every 10 seconds, so the spike records whether usage events
    arrive during the stream and at what interval.
    """

    started_at: float
    totals: TokenCounts = field(default_factory=TokenCounts)
    event_offsets_seconds: list[float] = field(default_factory=list)

    def on_usage_event(self, usage_event: dict[str, Any], now: float) -> TokenCounts:
        self.event_offsets_seconds.append(now - self.started_at)
        total = usage_event.get("details", {}).get("total")
        if isinstance(total, dict):
            self.totals = TokenCounts.from_usage_block(total)
        return self.totals

    def interval_stats(self) -> dict[str, float | None]:
        offsets = self.event_offsets_seconds
        gaps = [later - earlier for earlier, later in itertools.pairwise(offsets)]
        return {
            "firstEventAfterSeconds": round(offsets[0], 3) if offsets else None,
            "medianGapSeconds": round(statistics.median(gaps), 3) if gaps else None,
            "maxGapSeconds": round(max(gaps), 3) if gaps else None,
        }


def latency_stats(latencies: list[float]) -> dict[str, float | int | None]:
    if not latencies:
        return {"count": 0, "medianSeconds": None, "p90Seconds": None, "maxSeconds": None}
    ordered = sorted(latencies)
    p90_index = max(0, math.ceil(0.9 * len(ordered)) - 1)
    return {
        "count": len(ordered),
        "medianSeconds": round(statistics.median(ordered), 3),
        "p90Seconds": round(ordered[p90_index], 3),
        "maxSeconds": round(ordered[-1], 3),
    }
