"""The agent's side of the usage ledger in DynamoDB: it claims the session record the Session
API reserved, charges further chunks, and settles at the end. The items are described in
``usage_ledger``.
"""

import asyncio
from dataclasses import dataclass, replace
from datetime import datetime
from decimal import Decimal
from typing import TYPE_CHECKING, Protocol

import usage_ledger
from botocore.exceptions import ClientError

if TYPE_CHECKING:
    from mypy_boto3_dynamodb.client import DynamoDBClient
    from mypy_boto3_dynamodb.type_defs import TransactWriteItemTypeDef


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


def refund_amount(session: Session, used: Decimal, chunk: Decimal) -> Decimal:
    """The unused part of the latest chunk. Earlier chunks are never refunded, so a wrong
    usage figure overcounts rather than undercounts."""
    return min(max(Decimal(0), session.charged_usd - used), chunk)


class DynamoDbLedger:
    def __init__(self, client: "DynamoDBClient", table_name: str, monthly_cap: Decimal) -> None:
        self._client = client
        self._table = table_name
        self._monthly_cap = monthly_cap

    async def claim(self, session_id: str) -> Session | None:
        try:
            response = await asyncio.to_thread(
                self._client.update_item, **usage_ledger.session_claim(self._table, session_id)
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
        counter = usage_ledger.counter_charge(self._table, amount, self._monthly_cap, now)
        if counter is None:
            return None
        items: list[TransactWriteItemTypeDef] = [
            counter,
            usage_ledger.session_charge(self._table, session.session_id, amount, now),
        ]
        try:
            await asyncio.to_thread(self._client.transact_write_items, TransactItems=items)
        except ClientError as error:
            if error.response["Error"]["Code"] == "TransactionCanceledException":
                return None
            raise
        return replace(
            session,
            charged_usd=session.charged_usd + amount,
            charge_period=usage_ledger.charge_period(now),
        )

    async def settle(self, session: Session, used: Decimal, refund: Decimal) -> None:
        items: list[TransactWriteItemTypeDef] = [
            usage_ledger.session_settlement(self._table, session.session_id, used, refund)
        ]
        if refund > 0:
            items.append(usage_ledger.counter_refund(self._table, session.charge_period, refund))
        await asyncio.to_thread(self._client.transact_write_items, TransactItems=items)
