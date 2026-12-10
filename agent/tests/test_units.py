import json
from datetime import UTC, datetime
from decimal import Decimal
from typing import Any, cast

import pytest
from fakes import agent_audio, usage, user_says

from chat_agent.config import ConfigError, load_config
from chat_agent.ledger import DynamoDbLedger, Session, next_period_start, refund_amount
from chat_agent.meter import Meter, TokenCounts, TokenPrices
from chat_agent.translator import AgentAudio, Interrupted, OutputTranslator, Transcript, Usage

PRICES = TokenPrices(Decimal(3), Decimal(12), Decimal("0.06"), Decimal("0.24"))


class TestMeter:
    def test_charges_elapsed_time_until_a_usage_report_arrives(self) -> None:
        meter = Meter(PRICES, Decimal("0.05"), started_at=100.0)
        assert meter.used_usd(130.0) == Decimal("0.025")
        assert meter.source == "time"

    def test_charges_tokens_once_a_usage_report_arrives(self) -> None:
        meter = Meter(PRICES, Decimal("0.05"), started_at=100.0)
        meter.record_usage(TokenCounts(input_speech=1000, output_speech=1000, input_text=10_000))
        assert meter.used_usd(400.0) == Decimal("0.0156")
        assert meter.source == "tokens"


class TestTranslator:
    def test_marks_speculative_assistant_text_as_provisional(self) -> None:
        translator = OutputTranslator()
        fields = json.dumps({"generationStage": "SPECULATIVE"})
        translator.translate(
            {
                "event": {
                    "contentStart": {
                        "contentId": "a",
                        "role": "ASSISTANT",
                        "additionalModelFields": fields,
                    }
                }
            }
        )
        output = translator.translate(
            {"event": {"textOutput": {"contentId": "a", "content": "Hi"}}}
        )
        assert output == [Transcript("assistant", "Hi", final=False)]

    def test_reads_visitor_text_as_a_final_user_transcript(self) -> None:
        translator = OutputTranslator()
        outputs = [o for event in user_says(" Hello ") for o in translator.translate(event)]
        assert outputs == [Transcript("user", "Hello", final=True)]

    @pytest.mark.parametrize(
        "event",
        [
            {"event": {"contentEnd": {"contentId": "a", "stopReason": "INTERRUPTED"}}},
            {"event": {"textOutput": {"contentId": "a", "content": '{"interrupted": true}'}}},
        ],
    )
    def test_reports_barge_in(self, event: dict[str, Any]) -> None:
        assert OutputTranslator().translate(event) == [Interrupted()]

    def test_decodes_agent_audio_and_skips_invalid_base64(self) -> None:
        translator = OutputTranslator()
        assert translator.translate(agent_audio(b"\x01\x02")) == [AgentAudio(b"\x01\x02")]
        assert translator.translate({"event": {"audioOutput": {"content": "not base64!"}}}) == []

    def test_reads_usage_totals(self) -> None:
        output = OutputTranslator().translate(usage(input_speech=10, output_speech=20))
        assert output == [Usage(TokenCounts(input_speech=10, output_speech=20))]


class TestLedgerRules:
    session = Session("s", charged_usd=Decimal("0.15"), charge_period="2026-12")

    def test_refunds_the_unused_part_of_the_latest_chunk(self) -> None:
        assert refund_amount(self.session, Decimal("0.13"), Decimal("0.05")) == Decimal("0.02")

    def test_never_refunds_more_than_one_chunk(self) -> None:
        assert refund_amount(self.session, Decimal("0.01"), Decimal("0.05")) == Decimal("0.05")

    def test_refunds_nothing_when_usage_passed_the_charge(self) -> None:
        assert refund_amount(self.session, Decimal("0.2"), Decimal("0.05")) == Decimal(0)

    def test_monthly_limits_reset_at_the_start_of_next_month_in_utc(self) -> None:
        assert next_period_start(datetime(2026, 12, 31, 23, tzinfo=UTC)) == datetime(
            2027, 1, 1, tzinfo=UTC
        )

    @pytest.mark.parametrize(
        ("attributes", "voice_id"),
        [({}, None), ({"voiceId": {"S": "lupe"}}, "lupe")],
        ids=["default voice", "chosen voice"],
    )
    async def test_claims_a_session_with_its_chosen_voice(
        self, attributes: dict[str, Any], voice_id: str | None
    ) -> None:
        class Client:
            def update_item(self, **_: Any) -> dict[str, Any]:
                item = {"chargedUsd": {"N": "0.05"}, "chargePeriod": {"S": "2026-12"}}
                return {"Attributes": {**item, **attributes}}

        ledger = DynamoDbLedger(cast(Any, Client()), "ledger", monthly_cap=Decimal(25))
        session = await ledger.claim("session-1")
        assert session == Session("session-1", Decimal("0.05"), "2026-12", voice_id)

    async def test_refuses_a_charge_larger_than_the_cap_without_calling_dynamodb(self) -> None:
        ledger = DynamoDbLedger(cast(Any, None), "ledger", monthly_cap=Decimal("0.04"))
        now = datetime(2026, 12, 8, tzinfo=UTC)
        assert await ledger.charge(self.session, Decimal("0.05"), now) is None


REQUIRED_VARIABLES = {
    "LEDGER_TABLE": "ledger",
    "GLOBAL_MONTHLY_CAP_USD": "25",
    "USD_PER_MINUTE": "0.05",
    "TOKEN_PRICES_USD_PER_MILLION": json.dumps(
        {"inputSpeech": 3, "outputSpeech": 12, "inputText": 0.06, "outputText": 0.24}
    ),
    "KILL_SWITCH_PARAMETER": "kill-switch",
    "GUARDRAIL_ID": "guardrail",
}


class TestConfig:
    def test_reads_prices_as_exact_decimals(self) -> None:
        config = load_config(REQUIRED_VARIABLES)
        assert config.token_prices == PRICES
        assert config.chunk_usd == Decimal("0.05")

    @pytest.mark.parametrize("name", sorted(REQUIRED_VARIABLES))
    def test_requires_each_deployment_setting(self, name: str) -> None:
        variables = {key: value for key, value in REQUIRED_VARIABLES.items() if key != name}
        with pytest.raises(ConfigError, match=name):
            load_config(variables)

    def test_rejects_prices_with_a_missing_kind(self) -> None:
        variables = {**REQUIRED_VARIABLES, "TOKEN_PRICES_USD_PER_MILLION": '{"inputSpeech": 3}'}
        with pytest.raises(ConfigError, match="outputSpeech"):
            load_config(variables)

    def test_offers_the_default_voice_when_no_list_is_set(self) -> None:
        config = load_config({**REQUIRED_VARIABLES, "VOICE_ID": "tiffany"})
        assert config.voices == frozenset({"tiffany"})

    def test_reads_the_voices_a_visitor_may_choose(self) -> None:
        config = load_config({**REQUIRED_VARIABLES, "VOICES": '["lupe", "carlos"]'})
        assert config.voices == frozenset({"lupe", "carlos", "matthew"})

    @pytest.mark.parametrize("voices", ["lupe", '"lupe"', '[""]'])
    def test_rejects_an_invalid_voice_list(self, voices: str) -> None:
        with pytest.raises(ConfigError, match="VOICES"):
            load_config({**REQUIRED_VARIABLES, "VOICES": voices})
