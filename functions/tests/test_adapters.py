from datetime import UTC, datetime
from decimal import Decimal
from typing import Any
from urllib.parse import parse_qs, urlsplit

import boto3
import pytest
from bedrock_agentcore.runtime import AgentCoreRuntimeClient
from botocore.credentials import Credentials
from botocore.exceptions import ClientError
from botocore.stub import Stubber

from start_session.adapters import DynamoDbLedger, ParameterKillSwitch, RuntimeUrlSigner

NOW = datetime(2026, 12, 15, 12, 0, tzinfo=UTC)
RUNTIME_ARN = "arn:aws:bedrock-agentcore:us-east-1:111122223333:runtime/ChatWidget_Agent-abc123"
SESSION_ID = "session-0000000000000000000000000001"
# 2027-01-01 plus 35 days.
EXPIRES_AT = "1801785600"


def dynamodb() -> Any:
    return boto3.client(
        "dynamodb",
        region_name="us-east-1",
        aws_access_key_id="example",
        aws_secret_access_key="example",
    )


class TestDynamoDbLedger:
    @pytest.mark.parametrize(
        ("voice", "voice_attribute"),
        [(None, {}), ("lupe", {"voiceId": {"S": "lupe"}})],
        ids=["default voice", "chosen voice"],
    )
    def test_charges_the_counter_and_reserves_the_session_in_one_transaction(
        self, voice: str | None, voice_attribute: dict[str, dict[str, str]]
    ) -> None:
        client = dynamodb()
        ledger = DynamoDbLedger(client, "Ledger", Decimal(3))
        with Stubber(client) as stubber:
            stubber.add_response(
                "transact_write_items",
                {},
                {
                    "TransactItems": [
                        {
                            "Update": {
                                "TableName": "Ledger",
                                "Key": {"pk": {"S": "global#all"}, "sk": {"S": "2026-12"}},
                                "UpdateExpression": (
                                    "ADD spentUsd :amount SET expiresAt = "
                                    "if_not_exists(expiresAt, :expires)"
                                ),
                                "ConditionExpression": (
                                    "attribute_not_exists(spentUsd) OR spentUsd <= :limit"
                                ),
                                "ExpressionAttributeValues": {
                                    ":amount": {"N": "0.05"},
                                    ":expires": {"N": EXPIRES_AT},
                                    ":limit": {"N": "2.95"},
                                },
                            }
                        },
                        {
                            "Put": {
                                "TableName": "Ledger",
                                "Item": {
                                    "pk": {"S": f"session#{SESSION_ID}"},
                                    "sk": {"S": "session"},
                                    "status": {"S": "reserved"},
                                    "chargedUsd": {"N": "0.05"},
                                    "chargePeriod": {"S": "2026-12"},
                                    "expiresAt": {"N": EXPIRES_AT},
                                    **voice_attribute,
                                },
                                "ConditionExpression": "attribute_not_exists(pk)",
                            }
                        },
                    ]
                },
            )

            assert ledger.reserve(SESSION_ID, Decimal("0.05"), NOW, voice) is True

    def test_returns_false_when_the_cap_refuses_the_charge(self) -> None:
        client = dynamodb()
        with Stubber(client) as stubber:
            stubber.add_client_error(
                "transact_write_items",
                service_error_code="TransactionCanceledException",
                response_meta={},
                modeled_fields={
                    "CancellationReasons": [{"Code": "ConditionalCheckFailed"}, {"Code": "None"}]
                },
            )

            assert (
                DynamoDbLedger(client, "Ledger", Decimal(3)).reserve(
                    SESSION_ID, Decimal("0.05"), NOW, None
                )
                is False
            )

    def test_raises_when_the_session_record_cannot_be_written(self) -> None:
        client = dynamodb()
        with Stubber(client) as stubber:
            stubber.add_client_error(
                "transact_write_items",
                service_error_code="TransactionCanceledException",
                modeled_fields={
                    "CancellationReasons": [{"Code": "None"}, {"Code": "ConditionalCheckFailed"}]
                },
            )

            with pytest.raises(ClientError):
                DynamoDbLedger(client, "Ledger", Decimal(3)).reserve(
                    SESSION_ID, Decimal("0.05"), NOW, None
                )

    def test_refuses_a_chunk_larger_than_the_cap_without_calling_dynamodb(self) -> None:
        client = dynamodb()
        with Stubber(client):
            assert (
                DynamoDbLedger(client, "Ledger", Decimal("0.01")).reserve(
                    SESSION_ID, Decimal("0.05"), NOW, None
                )
                is False
            )


class FakeProvider:
    def __init__(self, value: str) -> None:
        self.value = value

    def get(self, name: str, max_age: int) -> str:
        return self.value


class TestParameterKillSwitch:
    @pytest.mark.parametrize(("value", "on"), [("on", True), (" ON\n", True), ("off", False)])
    def test_is_on_only_when_the_value_is_on(self, value: str, on: bool) -> None:
        switch = ParameterKillSwitch(FakeProvider(value), "kill-switch")  # type: ignore[arg-type]

        assert switch.is_on() is on


class TestRuntimeUrlSigner:
    def test_signs_the_same_url_as_the_agentcore_sdk(self) -> None:
        credentials = Credentials("AKIDEXAMPLE", "secret-example")
        session = boto3.Session(
            aws_access_key_id="AKIDEXAMPLE",
            aws_secret_access_key="secret-example",
            region_name="us-east-1",
        )
        expected = AgentCoreRuntimeClient(session=session).generate_presigned_url(
            runtime_arn=RUNTIME_ARN, session_id=SESSION_ID, endpoint_name="DEFAULT", expires=60
        )

        actual = RuntimeUrlSigner(credentials, "us-east-1", RUNTIME_ARN).presign(SESSION_ID)

        def without_time(url: str) -> tuple[str, str, str, dict[str, list[str]]]:
            parts = urlsplit(url)
            query = parse_qs(parts.query)
            for varying in ("X-Amz-Date", "X-Amz-Signature"):
                query.pop(varying)
            # The credential scope's date segment changes with the clock: key/date/region/service.
            key, _, region, service, terminator = query.pop("X-Amz-Credential")[0].split("/")
            query["scope"] = [key, region, service, terminator]
            return parts.scheme, parts.netloc, parts.path, query

        assert without_time(actual) == without_time(expected)
        assert parse_qs(urlsplit(actual).query)["X-Amz-Expires"] == ["60"]
