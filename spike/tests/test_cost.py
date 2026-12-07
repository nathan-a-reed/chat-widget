import pytest

from spike_agent.cost import TokenPrices, report_by_model

PRICES = TokenPrices(input_speech=3.0, output_speech=12.0, input_text=0.5, output_text=2.0)


def summary(model: str, seconds: float, **tokens: int) -> dict[str, object]:
    return {
        "modelId": model,
        "durationSeconds": seconds,
        "tokens": {"inputSpeech": 0, "outputSpeech": 0, "inputText": 0, "outputText": 0, **tokens},
        "clientLatency": [{"audible": 1.0}, {"audible": 2.0}],
    }


def test_token_cost_is_priced_per_million_tokens() -> None:
    assert PRICES.cost({"inputSpeech": 1_000_000, "outputText": 500_000}) == pytest.approx(4.0)


def test_report_gives_cost_per_minute_for_each_model() -> None:
    reports = report_by_model(
        [
            summary("nova-2", 60, inputSpeech=1_000_000),
            summary("nova-2", 120, outputSpeech=1_000_000),
            summary("nova-2-5", 60, inputText=2_000_000),
        ],
        PRICES,
    )

    assert [r.model_id for r in reports] == ["nova-2", "nova-2-5"]
    assert reports[0].minutes == 3.0
    assert reports[0].token_cost_per_minute == pytest.approx(5.0)
    assert reports[1].text_input_share == 1.0
    assert reports[0].audible_latency_median_seconds == 1.5


def test_summaries_without_tokens_are_skipped() -> None:
    assert report_by_model([{"modelId": "nova-2", "tokens": None}], PRICES) == []
