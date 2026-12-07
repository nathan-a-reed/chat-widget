"""Cost per minute and latency by model, from conversation summaries.

Input: a file of summaries, either JSON lines (copied from the page) or the JSON output of
``aws logs filter-log-events ... --query 'events[].message'``. Prices are USD per million tokens
from the Amazon Bedrock pricing page; they are required because the spike measures them.

    uv run tools/report.py summaries.jsonl --input-speech <usd> --output-speech <usd> \\
        --input-text <usd> --output-text <usd> --runtime-cost <usd>
"""

import argparse
import json
from pathlib import Path
from typing import Any

from spike_agent.cost import TokenPrices, report_by_model


def load_summaries(path: Path) -> list[dict[str, Any]]:
    text = path.read_text()
    try:
        parsed = json.loads(text)
        items = parsed if isinstance(parsed, list) else [parsed]
    except json.JSONDecodeError:
        items = [line for line in text.splitlines() if line.strip()]
    summaries = []
    for item in items:
        record = json.loads(item) if isinstance(item, str) else item
        if isinstance(record, dict) and "tokens" in record:
            summaries.append(record)
    return summaries


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("summaries", type=Path)
    parser.add_argument("--input-speech", type=float, required=True)
    parser.add_argument("--output-speech", type=float, required=True)
    parser.add_argument("--input-text", type=float, required=True)
    parser.add_argument("--output-text", type=float, required=True)
    parser.add_argument(
        "--runtime-cost",
        type=float,
        default=0.0,
        help="AgentCore Runtime spend for the test period, from Cost Explorer (USD)",
    )
    args = parser.parse_args()

    prices = TokenPrices(args.input_speech, args.output_speech, args.input_text, args.output_text)
    reports = report_by_model(load_summaries(args.summaries), prices)
    total_minutes = sum(r.minutes for r in reports)
    runtime_per_minute = args.runtime_cost / total_minutes if total_minutes else 0.0

    print(
        "| Model | Conversations | Minutes | Tokens $/min | Text input share "
        "| Runtime $/min | Total $/min | Audible reply latency median / p90 (s) |"
    )
    print("|---|---|---|---|---|---|---|---|")
    for r in reports:
        print(
            f"| {r.model_id} | {r.conversations} | {r.minutes} | {r.token_cost_per_minute:.4f} "
            f"| {r.text_input_share:.0%} | {runtime_per_minute:.4f} "
            f"| {r.token_cost_per_minute + runtime_per_minute:.4f} "
            f"| {r.audible_latency_median_seconds} / {r.audible_latency_p90_seconds} |"
        )


if __name__ == "__main__":
    main()
