"""Cost per conversation minute from conversation summaries and token prices."""

import statistics
from collections import defaultdict
from dataclasses import dataclass
from typing import Any


@dataclass(frozen=True)
class TokenPrices:
    """USD per million tokens, from the Amazon Bedrock pricing page for the model."""

    input_speech: float
    output_speech: float
    input_text: float
    output_text: float

    def cost(self, tokens: dict[str, int]) -> float:
        return (
            tokens.get("inputSpeech", 0) * self.input_speech
            + tokens.get("outputSpeech", 0) * self.output_speech
            + tokens.get("inputText", 0) * self.input_text
            + tokens.get("outputText", 0) * self.output_text
        ) / 1_000_000


@dataclass(frozen=True)
class ModelReport:
    model_id: str
    conversations: int
    minutes: float
    token_cost: float
    token_cost_per_minute: float
    text_input_share: float
    audible_latency_median_seconds: float | None
    audible_latency_p90_seconds: float | None


def _percentile_90(values: list[float]) -> float | None:
    if not values:
        return None
    ordered = sorted(values)
    return ordered[max(0, -(-9 * len(ordered) // 10) - 1)]


def report_by_model(summaries: list[dict[str, Any]], prices: TokenPrices) -> list[ModelReport]:
    grouped: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for summary in summaries:
        if summary.get("tokens"):
            grouped[str(summary.get("modelId"))].append(summary)

    reports = []
    for model_id, items in sorted(grouped.items()):
        minutes = sum(float(item.get("durationSeconds", 0)) for item in items) / 60
        token_cost = sum(prices.cost(item["tokens"]) for item in items)
        text_cost = sum(
            item["tokens"].get("inputText", 0) * prices.input_text / 1_000_000 for item in items
        )
        # The go/no-go bar is what the visitor hears: end of speech to reply audio playing.
        latencies = [
            float(turn["audible"])
            for item in items
            for turn in item.get("clientLatency", [])
            if turn.get("audible") is not None
        ]
        reports.append(
            ModelReport(
                model_id=model_id,
                conversations=len(items),
                minutes=round(minutes, 2),
                token_cost=round(token_cost, 4),
                token_cost_per_minute=round(token_cost / minutes, 4) if minutes else 0.0,
                text_input_share=round(text_cost / token_cost, 3) if token_cost else 0.0,
                audible_latency_median_seconds=(
                    round(statistics.median(latencies), 3) if latencies else None
                ),
                audible_latency_p90_seconds=_percentile_90(latencies),
            )
        )
    return reports
