"""The kill switch and the content filter, behind interfaces the conversation can fake."""

import asyncio
from typing import TYPE_CHECKING, Protocol

if TYPE_CHECKING:
    from mypy_boto3_bedrock_runtime.client import BedrockRuntimeClient
    from mypy_boto3_ssm.client import SSMClient


class KillSwitch(Protocol):
    async def is_on(self) -> bool: ...


class ContentFilter(Protocol):
    async def blocks(self, text: str) -> bool:
        """Whether the visitor's words should end the conversation."""
        ...


class ParameterKillSwitch:
    """A Parameter Store string: ``on`` pauses the widget for everyone; anything else is off."""

    def __init__(self, client: "SSMClient", parameter_name: str) -> None:
        self._client = client
        self._name = parameter_name

    async def is_on(self) -> bool:
        response = await asyncio.to_thread(self._client.get_parameter, Name=self._name)
        return response["Parameter"].get("Value", "").strip().lower() == "on"


class BedrockGuardrail:
    """Amazon Bedrock Guardrails applied to each final visitor transcript.

    Nova Sonic has already heard the audio when the transcript arrives, so the guardrail
    cannot block the request; an intervention ends the conversation instead.
    """

    def __init__(self, client: "BedrockRuntimeClient", guardrail_id: str, version: str) -> None:
        self._client = client
        self._guardrail_id = guardrail_id
        self._version = version

    async def blocks(self, text: str) -> bool:
        response = await asyncio.to_thread(
            self._client.apply_guardrail,
            guardrailIdentifier=self._guardrail_id,
            guardrailVersion=self._version,
            source="INPUT",
            content=[{"text": {"text": text}}],
        )
        return response["action"] == "GUARDRAIL_INTERVENED"
