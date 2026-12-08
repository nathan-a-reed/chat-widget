"""Messages on the WebSocket between the widget and the agent.

The contract is ``protocol/conversation.schema.json`` at the repository root; this module
validates what the widget sends and builds what the agent sends. The schema is read from the
repository layout, so a container image must keep ``protocol/`` beside ``agent/``.
"""

import base64
import json
from datetime import UTC, datetime
from functools import cache
from pathlib import Path
from typing import Any, Literal, TypedDict, cast

from jsonschema import Draft202012Validator
from referencing import Registry, Resource

SCHEMA_PATH = Path(__file__).resolve().parents[3] / "protocol" / "conversation.schema.json"
PROTOCOL_VERSION = 1

Role = Literal["user", "assistant"]
Limit = Literal[
    "conversation",
    "visitor_window",
    "visitor_month",
    "network_window",
    "site_month",
    "global_day",
    "global_month",
]
ErrorCode = Literal[
    "bad_request", "session_unavailable", "model_unavailable", "content_blocked", "internal"
]
EndReason = Literal["visitor_ended", "idle", "max_duration", "limit_reached", "service_paused"]


class StartMessage(TypedDict):
    type: Literal["start"]
    protocolVersion: int


class ClientAudioMessage(TypedDict):
    type: Literal["audio"]
    data: str


class ClientEndMessage(TypedDict):
    type: Literal["end"]


ClientMessage = StartMessage | ClientAudioMessage | ClientEndMessage
ServerMessage = dict[str, Any]


class ProtocolError(ValueError):
    """The widget sent something that is not a valid client message."""


@cache
def _schema() -> dict[str, Any]:
    return cast(dict[str, Any], json.loads(SCHEMA_PATH.read_text()))


@cache
def _validator(definition: str) -> Draft202012Validator:
    schema = _schema()
    registry: Registry[Any] = Registry().with_resource(
        schema["$id"], Resource.from_contents(schema)
    )
    return Draft202012Validator({"$ref": f"{schema['$id']}#/$defs/{definition}"}, registry=registry)


def parse_client_message(raw: str) -> ClientMessage:
    """Parses one text frame from the widget, raising ProtocolError if it breaks the schema."""
    try:
        message = json.loads(raw)
    except json.JSONDecodeError as error:
        raise ProtocolError("Message is not JSON") from error
    if not _validator("clientMessage").is_valid(message):
        raise ProtocolError("Message does not match the client message schema")
    return cast(ClientMessage, message)


def is_valid_server_message(message: object) -> bool:
    return _validator("serverMessage").is_valid(message)


def ready(max_duration_seconds: int) -> ServerMessage:
    return {"type": "ready", "maxDurationSeconds": max_duration_seconds}


def audio(pcm: bytes) -> ServerMessage:
    """Agent speech as 16-bit little-endian PCM, mono, 24 kHz."""
    return {"type": "audio", "data": base64.b64encode(pcm).decode("ascii")}


def transcript(role: Role, text: str, *, final: bool) -> ServerMessage:
    return {"type": "transcript", "role": role, "text": text, "final": final}


def interrupted() -> ServerMessage:
    return {"type": "interrupted"}


def limit_reached(limit: Limit, resets_at: datetime | None) -> ServerMessage:
    return {
        "type": "limit_reached",
        "limit": limit,
        "resetsAt": None if resets_at is None else _utc_timestamp(resets_at),
    }


def error(code: ErrorCode, message: str) -> ServerMessage:
    return {"type": "error", "code": code, "message": message}


def end(reason: EndReason) -> ServerMessage:
    return {"type": "end", "reason": reason}


def _utc_timestamp(moment: datetime) -> str:
    if moment.tzinfo is None:
        raise ValueError("resets_at must be timezone-aware")
    return moment.astimezone(UTC).isoformat(timespec="seconds").replace("+00:00", "Z")
