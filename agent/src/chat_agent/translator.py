"""Turns Nova Sonic output events into what the conversation acts on."""

import base64
import binascii
import json
from dataclasses import dataclass
from typing import Any

from chat_agent.meter import TokenCounts
from chat_agent.protocol import Role

MAX_TRANSCRIPT_CHARACTERS = 4000
INTERRUPTION_STOP_REASONS = {"INTERRUPTED", "INTERRUPTION"}


@dataclass(frozen=True)
class AgentAudio:
    """Agent speech: 16-bit little-endian PCM, mono, 24 kHz."""

    pcm: bytes


@dataclass(frozen=True)
class Transcript:
    role: Role
    text: str
    final: bool


@dataclass(frozen=True)
class Interrupted:
    pass


@dataclass(frozen=True)
class Usage:
    """Token totals for the whole conversation so far."""

    totals: TokenCounts


ModelOutput = AgentAudio | Transcript | Interrupted | Usage


@dataclass(frozen=True)
class _Content:
    role: Role
    speculative: bool


def _is_speculative(content_start: dict[str, Any]) -> bool:
    """Nova Sonic marks provisional assistant text with generationStage SPECULATIVE."""
    fields = content_start.get("additionalModelFields")
    if isinstance(fields, str):
        try:
            fields = json.loads(fields)
        except json.JSONDecodeError:
            return False
    return isinstance(fields, dict) and fields.get("generationStage") == "SPECULATIVE"


def _is_interruption_text(text: str) -> bool:
    """Nova Sonic can also signal barge-in as the text payload {"interrupted": true}."""
    stripped = text.strip()
    if not stripped.startswith("{"):
        return False
    try:
        parsed = json.loads(stripped)
    except json.JSONDecodeError:
        return False
    return isinstance(parsed, dict) and parsed.get("interrupted") is True


class OutputTranslator:
    def __init__(self) -> None:
        self._contents: dict[str, _Content] = {}

    def translate(self, event: dict[str, Any]) -> list[ModelOutput]:
        body = event.get("event")
        if not isinstance(body, dict) or not body:
            return []
        name, data = next(iter(body.items()))
        if not isinstance(data, dict):
            return []

        if name == "contentStart":
            content_id = data.get("contentId")
            if isinstance(content_id, str):
                role: Role = "user" if str(data.get("role", "")).upper() == "USER" else "assistant"
                self._contents[content_id] = _Content(role, _is_speculative(data))
            return []

        if name == "audioOutput":
            content = data.get("content")
            if not isinstance(content, str):
                return []
            try:
                return [AgentAudio(base64.b64decode(content, validate=True))]
            except binascii.Error:
                return []

        if name == "textOutput":
            return self._text_output(data)

        if name == "contentEnd":
            self._contents.pop(str(data.get("contentId")), None)
            if str(data.get("stopReason", "")).upper() in INTERRUPTION_STOP_REASONS:
                return [Interrupted()]
            return []

        if name == "usageEvent":
            total = data.get("details", {}).get("total")
            return [Usage(TokenCounts.from_usage_block(total))] if isinstance(total, dict) else []

        return []

    def _text_output(self, data: dict[str, Any]) -> list[ModelOutput]:
        text = data.get("content")
        if not isinstance(text, str):
            return []
        if _is_interruption_text(text):
            return [Interrupted()]
        text = text.strip()[:MAX_TRANSCRIPT_CHARACTERS]
        if not text:
            return []
        content = self._contents.get(str(data.get("contentId")))
        role: Role = content.role if content else "assistant"
        speculative = content.speculative if content else False
        return [Transcript(role, text, final=not speculative)]
