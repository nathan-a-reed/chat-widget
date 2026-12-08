"""What a conversation has cost so far, in US dollars."""

from dataclasses import dataclass
from decimal import Decimal
from typing import Any

MILLION = Decimal(1_000_000)
SECONDS_PER_MINUTE = Decimal(60)


@dataclass(frozen=True)
class TokenPrices:
    """US dollars per million tokens."""

    input_speech: Decimal
    output_speech: Decimal
    input_text: Decimal
    output_text: Decimal


@dataclass(frozen=True)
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

    def cost(self, prices: TokenPrices) -> Decimal:
        return (
            self.input_speech * prices.input_speech
            + self.output_speech * prices.output_speech
            + self.input_text * prices.input_text
            + self.output_text * prices.output_text
        ) / MILLION

    def as_dict(self) -> dict[str, int]:
        return {
            "inputSpeech": self.input_speech,
            "inputText": self.input_text,
            "outputSpeech": self.output_speech,
            "outputText": self.output_text,
        }


class Meter:
    """Costs a conversation from Nova Sonic's token totals.

    Until the first usage report arrives, the cost is the elapsed time at a fixed rate per
    minute, so a stream that reports usage late, or never, is still charged.
    """

    def __init__(self, prices: TokenPrices, usd_per_minute: Decimal, started_at: float) -> None:
        self._prices = prices
        self._usd_per_minute = usd_per_minute
        self._started_at = started_at
        self.totals: TokenCounts | None = None

    def record_usage(self, totals: TokenCounts) -> None:
        self.totals = totals

    @property
    def source(self) -> str:
        return "time" if self.totals is None else "tokens"

    def used_usd(self, now: float) -> Decimal:
        if self.totals is not None:
            return self.totals.cost(self._prices)
        elapsed = Decimal(str(max(0.0, now - self._started_at)))
        return elapsed / SECONDS_PER_MINUTE * self._usd_per_minute
