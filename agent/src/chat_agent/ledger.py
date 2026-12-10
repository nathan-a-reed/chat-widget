"""The usage ledger in DynamoDB: session records and the global monthly counter.

Items, keyed by the table's ``pk`` and ``sk``:

- Session record ``session#<runtime session id>`` / ``session``. The Session API (CHAT-21)
  creates it with ``status`` ``reserved`` after charging the first chunk, and sets
  ``chargedUsd`` (dollars charged to the counters for this session so far), ``chargePeriod``
  (the ``YYYY-MM`` month of the latest charge), ``expiresAt``, and ``voiceId`` when the
  visitor chose a voice. The agent moves it to
  ``connected`` once, charges further chunks, and at the end sets ``ended`` and ``usedUsd``.
- Global monthly counter ``global#all`` / ``YYYY-MM``: ``spentUsd`` and ``expiresAt``.
"""

import asyncio
from dataclasses import dataclass, replace
from datetime import UTC, datetime
from decimal import Decimal
from typing import TYPE_CHECKING, Protocol

from botocore.exceptions import ClientError

if TYPE_CHECKING:
    from mypy_boto3_dynamodb.client import DynamoDBClient
    from mypy_boto3_dynamodb.type_defs import TransactWriteItemTypeDef

GLOBAL_COUNTER_KEY = "global#all"
SESSION_SORT_KEY = "session"
COUNTER_RETENTION_DAYS = 35


@dataclass(frozen=True)
class Session:
    session_id: str
    charged_usd: Decimal
    charge_period: str
    #: The voice the visitor chose, or None for the default.
    voice_id: str | None = None


class Ledger(Protocol):
    async def claim(self, session_id: str) -> Session | None:
        """Moves a reserved session to connected; None if it is not reserved."""
        ...

    async def charge(self, session: Session, amount: Decimal, now: datetime) -> Session | None:
        """Charges the global monthly counter; None if that would pass the cap."""
        ...

    async def settle(self, session: Session, used: Decimal, refund: Decimal) -> None:
        """Refunds the unused amount and marks the session ended."""
        ...


def charge_period(now: datetime) -> str:
    return now.astimezone(UTC).strftime("%Y-%m")


def next_period_start(now: datetime) -> datetime:
    moment = now.astimezone(UTC)
    if moment.month == 12:
        return datetime(moment.year + 1, 1, 1, tzinfo=UTC)
    return datetime(moment.year, moment.month + 1, 1, tzinfo=UTC)


def refund_amount(session: Session, used: Decimal, chunk: Decimal) -> Decimal:
    """The unused part of the latest chunk. Earlier chunks are never refunded, so a wrong
    usage figure overcounts rather than undercounts."""
    return min(max(Decimal(0), session.charged_usd - used), chunk)


def _session_key(session_id: str) -> dict[str, dict[str, str]]:
    return {"pk": {"S": f"session#{session_id}"}, "sk": {"S": SESSION_SORT_KEY}}


def _counter_key(period: str) -> dict[str, dict[str, str]]:
    return {"pk": {"S": GLOBAL_COUNTER_KEY}, "sk": {"S": period}}


class DynamoDbLedger:
    def __init__(self, client: "DynamoDBClient", table_name: str, monthly_cap: Decimal) -> None:
        self._client = client
        self._table = table_name
        self._monthly_cap = monthly_cap

    async def claim(self, session_id: str) -> Session | None:
        try:
            response = await asyncio.to_thread(
                self._client.update_item,
                TableName=self._table,
                Key=_session_key(session_id),
                UpdateExpression="SET #status = :connected",
                ConditionExpression="#status = :reserved",
                ExpressionAttributeNames={"#status": "status"},
                ExpressionAttributeValues={
                    ":connected": {"S": "connected"},
                    ":reserved": {"S": "reserved"},
                },
                ReturnValues="ALL_NEW",
            )
        except ClientError as error:
            if error.response["Error"]["Code"] == "ConditionalCheckFailedException":
                return None
            raise
        item = response["Attributes"]
        return Session(
            session_id=session_id,
            charged_usd=Decimal(item["chargedUsd"]["N"]),
            charge_period=item["chargePeriod"]["S"],
            voice_id=item["voiceId"]["S"] if "voiceId" in item else None,
        )

    async def charge(self, session: Session, amount: Decimal, now: datetime) -> Session | None:
        # DynamoDB conditions cannot add, so the counter must not exceed cap minus the charge.
        limit = self._monthly_cap - amount
        if limit < 0:
            return None
        period = charge_period(now)
        expires_at = int(next_period_start(now).timestamp()) + COUNTER_RETENTION_DAYS * 86_400
        items: list[TransactWriteItemTypeDef] = [
            {
                "Update": {
                    "TableName": self._table,
                    "Key": _counter_key(period),
                    "UpdateExpression": (
                        "ADD spentUsd :amount SET expiresAt = if_not_exists(expiresAt, :expires)"
                    ),
                    "ConditionExpression": "attribute_not_exists(spentUsd) OR spentUsd <= :limit",
                    "ExpressionAttributeValues": {
                        ":amount": {"N": str(amount)},
                        ":expires": {"N": str(expires_at)},
                        ":limit": {"N": str(limit)},
                    },
                }
            },
            {
                "Update": {
                    "TableName": self._table,
                    "Key": _session_key(session.session_id),
                    "UpdateExpression": "ADD chargedUsd :amount SET chargePeriod = :period",
                    "ConditionExpression": "#status = :connected",
                    "ExpressionAttributeNames": {"#status": "status"},
                    "ExpressionAttributeValues": {
                        ":amount": {"N": str(amount)},
                        ":period": {"S": period},
                        ":connected": {"S": "connected"},
                    },
                }
            },
        ]
        try:
            await asyncio.to_thread(self._client.transact_write_items, TransactItems=items)
        except ClientError as error:
            if error.response["Error"]["Code"] == "TransactionCanceledException":
                return None
            raise
        return replace(session, charged_usd=session.charged_usd + amount, charge_period=period)

    async def settle(self, session: Session, used: Decimal, refund: Decimal) -> None:
        items: list[TransactWriteItemTypeDef] = [
            {
                "Update": {
                    "TableName": self._table,
                    "Key": _session_key(session.session_id),
                    "UpdateExpression": (
                        "SET #status = :ended, usedUsd = :used ADD chargedUsd :refund"
                    ),
                    "ConditionExpression": "#status = :connected",
                    "ExpressionAttributeNames": {"#status": "status"},
                    "ExpressionAttributeValues": {
                        ":ended": {"S": "ended"},
                        ":used": {"N": str(used)},
                        ":refund": {"N": str(-refund)},
                        ":connected": {"S": "connected"},
                    },
                }
            }
        ]
        if refund > 0:
            items.append(
                {
                    "Update": {
                        "TableName": self._table,
                        "Key": _counter_key(session.charge_period),
                        "UpdateExpression": "ADD spentUsd :refund",
                        "ConditionExpression": "attribute_exists(spentUsd)",
                        "ExpressionAttributeValues": {":refund": {"N": str(-refund)}},
                    }
                }
            )
        await asyncio.to_thread(self._client.transact_write_items, TransactItems=items)
