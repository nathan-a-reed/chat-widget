"""Agent configuration, read from environment variables at startup."""

import os
from dataclasses import dataclass

DEFAULT_SYSTEM_PROMPT = (
    "You are Nathan's assistant, a voice agent on Nathan Reed's portfolio site. "
    "You are not Nathan; never claim to be him. "
    "This is a test of the voice pipeline, so keep answers to one or two short sentences. "
    "If you do not know something about Nathan, say so."
)


@dataclass(frozen=True)
class AgentConfig:
    region: str
    allowed_model_ids: tuple[str, ...]
    default_model_id: str
    default_voice_id: str
    system_prompt: str
    max_conversation_seconds: int
    start_timeout_seconds: float
    guardrail_id: str | None
    guardrail_version: str

    def resolve_model_id(self, requested: str | None) -> str:
        """Return the requested model if it is allowed, otherwise the default."""
        if requested and requested in self.allowed_model_ids:
            return requested
        return self.default_model_id


def _int_env(name: str, default: int) -> int:
    value = os.environ.get(name)
    if value is None or value == "":
        return default
    parsed = int(value)
    if parsed <= 0:
        raise ValueError(f"{name} must be positive, got {parsed}")
    return parsed


def load_config() -> AgentConfig:
    allowed = tuple(
        model.strip()
        for model in os.environ.get("ALLOWED_MODEL_IDS", "amazon.nova-2-sonic-v1:0").split(",")
        if model.strip()
    )
    default_model = os.environ.get("DEFAULT_MODEL_ID", allowed[0])
    if default_model not in allowed:
        raise ValueError(f"DEFAULT_MODEL_ID {default_model} is not in ALLOWED_MODEL_IDS")
    return AgentConfig(
        region=os.environ.get("AWS_REGION", "us-east-1"),
        allowed_model_ids=allowed,
        default_model_id=default_model,
        default_voice_id=os.environ.get("DEFAULT_VOICE_ID", "matthew"),
        system_prompt=os.environ.get("SYSTEM_PROMPT", DEFAULT_SYSTEM_PROMPT),
        max_conversation_seconds=_int_env("MAX_CONVERSATION_SECONDS", 300),
        start_timeout_seconds=float(_int_env("START_TIMEOUT_SECONDS", 10)),
        guardrail_id=os.environ.get("GUARDRAIL_ID") or None,
        guardrail_version=os.environ.get("GUARDRAIL_VERSION", "DRAFT"),
    )
