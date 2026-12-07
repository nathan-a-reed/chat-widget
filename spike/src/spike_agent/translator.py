"""Turns Nova Sonic output events into the spike's messages for the browser."""

import json
from dataclasses import dataclass
from typing import Any

Message = dict[str, Any]

INTERRUPTION_STOP_REASONS = {"INTERRUPTED", "INTERRUPTION"}


@dataclass
class _ContentInfo:
    role: str
    stage: str | None


def _generation_stage(content_start: dict[str, Any]) -> str | None:
    fields = content_start.get("additionalModelFields")
    if isinstance(fields, str):
        try:
            fields = json.loads(fields)
        except json.JSONDecodeError:
            return None
    if isinstance(fields, dict):
        stage = fields.get("generationStage")
        return stage if isinstance(stage, str) else None
    return None


def _is_interruption_text(text: str) -> bool:
    """Nova Sonic has also signalled barge-in as a text payload of {"interrupted": true}."""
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
        self._contents: dict[str, _ContentInfo] = {}

    def translate(self, event: dict[str, Any]) -> list[Message]:
        body = event.get("event", {})
        if not isinstance(body, dict) or not body:
            return []
        name, data = next(iter(body.items()))
        if not isinstance(data, dict):
            return []

        if name == "contentStart":
            content_id = data.get("contentId")
            if isinstance(content_id, str):
                self._contents[content_id] = _ContentInfo(
                    role=str(data.get("role", "")).lower(), stage=_generation_stage(data)
                )
            return []

        if name == "audioOutput":
            content = data.get("content")
            return [{"type": "audio", "data": content}] if isinstance(content, str) else []

        if name == "textOutput":
            text = data.get("content")
            if not isinstance(text, str):
                return []
            if _is_interruption_text(text):
                return [{"type": "interrupted"}]
            info = self._contents.get(str(data.get("contentId")))
            role = str(data.get("role") or (info.role if info else "")).lower()
            return [
                {
                    "type": "transcript",
                    "role": "user" if role == "user" else "assistant",
                    "stage": info.stage if info else None,
                    "text": text,
                }
            ]

        if name == "contentEnd":
            self._contents.pop(str(data.get("contentId")), None)
            if str(data.get("stopReason", "")).upper() in INTERRUPTION_STOP_REASONS:
                return [{"type": "interrupted"}]
            return []

        return []
