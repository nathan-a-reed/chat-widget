"""The usage ledger's items in DynamoDB, and the requests that change them.

The Session API and the agent both write these items, so both build their requests here and
run them with their own client. Nothing here calls AWS.

Items, keyed by the table's ``pk`` and ``sk``:

- Session record ``session#<runtime session id>`` / ``session``. The Session API reserves it
  with ``status`` ``reserved`` after charging the first chunk, and sets ``chargedUsd`` (dollars
  charged to the counters for this session so far), ``chargePeriod`` (the ``YYYY-MM`` month of
  the latest charge), ``expiresAt``, and ``voiceId`` when the visitor chose a voice. The agent
  moves it to ``connected`` once, charges further chunks, and at the end sets ``ended`` and
  ``usedUsd``.
- Global monthly counter ``global#all`` / ``YYYY-MM``: ``spentUsd`` and ``expiresAt``.
"""

from datetime import UTC, datetime
from decimal import Decimal
from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from mypy_boto3_dynamodb.type_defs import (
        AttributeValueTypeDef,
        TransactWriteItemTypeDef,
        UpdateItemInputTypeDef,
    )

GLOBAL_COUNTER_KEY = "global#all"
SESSION_SORT_KEY = "session"
#: Counters and session records outlive their month by this much, for reviewing usage.
RETENTION_DAYS = 35

Key = dict[str, dict[str, str]]


def charge_period(now: datetime) -> str:
    """The calendar month, in UTC, that a charge at ``now`` counts toward."""
    return now.astimezone(UTC).strftime("%Y-%m")


def next_period_start(now: datetime) -> datetime:
    """When the month that ``now`` falls in ends, in UTC: when a monthly limit resets."""
    moment = now.astimezone(UTC)
    if moment.month == 12:
        return datetime(moment.year + 1, 1, 1, tzinfo=UTC)
    return datetime(moment.year, moment.month + 1, 1, tzinfo=UTC)


def expires_at(now: datetime) -> int:
    """The TTL, in epoch seconds, of items written for the month that ``now`` falls in."""
    return int(next_period_start(now).timestamp()) + RETENTION_DAYS * 86_400


def session_key(session_id: str) -> Key:
    return {"pk": {"S": f"session#{session_id}"}, "sk": {"S": SESSION_SORT_KEY}}


def counter_key(period: str) -> Key:
    return {"pk": {"S": GLOBAL_COUNTER_KEY}, "sk": {"S": period}}


def counter_charge(
    table: str, amount: Decimal, monthly_cap: Decimal, now: datetime
) -> "TransactWriteItemTypeDef | None":
    """Adds ``amount`` to the global monthly counter on condition that it stays within the cap;
    None if ``amount`` alone is more than the cap."""
    # DynamoDB conditions cannot add, so the counter must not exceed cap minus the charge.
    limit = monthly_cap - amount
    if limit < 0:
        return None
    return {
        "Update": {
            "TableName": table,
            "Key": counter_key(charge_period(now)),
            "UpdateExpression": (
                "ADD spentUsd :amount SET expiresAt = if_not_exists(expiresAt, :expires)"
            ),
            "ConditionExpression": "attribute_not_exists(spentUsd) OR spentUsd <= :limit",
            "ExpressionAttributeValues": {
                ":amount": {"N": str(amount)},
                ":expires": {"N": str(expires_at(now))},
                ":limit": {"N": str(limit)},
            },
        }
    }


def counter_refund(table: str, period: str, refund: Decimal) -> "TransactWriteItemTypeDef":
    """Takes ``refund`` back off the global counter of the month it was charged in."""
    return {
        "Update": {
            "TableName": table,
            "Key": counter_key(period),
            "UpdateExpression": "ADD spentUsd :refund",
            "ConditionExpression": "attribute_exists(spentUsd)",
            "ExpressionAttributeValues": {":refund": {"N": str(-refund)}},
        }
    }


def session_reservation(
    table: str, session_id: str, amount: Decimal, now: datetime, voice: str | None
) -> "TransactWriteItemTypeDef":
    """Creates the reserved session record, charged ``amount``, with the visitor's voice."""
    item: dict[str, AttributeValueTypeDef] = {
        "pk": {"S": f"session#{session_id}"},
        "sk": {"S": SESSION_SORT_KEY},
        "status": {"S": "reserved"},
        "chargedUsd": {"N": str(amount)},
        "chargePeriod": {"S": charge_period(now)},
        "expiresAt": {"N": str(expires_at(now))},
    }
    if voice is not None:
        item["voiceId"] = {"S": voice}
    return {
        "Put": {
            "TableName": table,
            "Item": item,
            "ConditionExpression": "attribute_not_exists(pk)",
        }
    }


def session_claim(table: str, session_id: str) -> "UpdateItemInputTypeDef":
    """Moves a reserved session to connected, returning the record; fails its condition if the
    session is not reserved, so a session URL works once."""
    return {
        "TableName": table,
        "Key": session_key(session_id),
        "UpdateExpression": "SET #status = :connected",
        "ConditionExpression": "#status = :reserved",
        "ExpressionAttributeNames": {"#status": "status"},
        "ExpressionAttributeValues": {
            ":connected": {"S": "connected"},
            ":reserved": {"S": "reserved"},
        },
        "ReturnValues": "ALL_NEW",
    }


def session_charge(
    table: str, session_id: str, amount: Decimal, now: datetime
) -> "TransactWriteItemTypeDef":
    """Records a further chunk on a connected session."""
    return {
        "Update": {
            "TableName": table,
            "Key": session_key(session_id),
            "UpdateExpression": "ADD chargedUsd :amount SET chargePeriod = :period",
            "ConditionExpression": "#status = :connected",
            "ExpressionAttributeNames": {"#status": "status"},
            "ExpressionAttributeValues": {
                ":amount": {"N": str(amount)},
                ":period": {"S": charge_period(now)},
                ":connected": {"S": "connected"},
            },
        }
    }


def session_settlement(
    table: str, session_id: str, used: Decimal, refund: Decimal
) -> "TransactWriteItemTypeDef":
    """Ends a connected session, recording what it used and taking ``refund`` off its charge."""
    return {
        "Update": {
            "TableName": table,
            "Key": session_key(session_id),
            "UpdateExpression": "SET #status = :ended, usedUsd = :used ADD chargedUsd :refund",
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
