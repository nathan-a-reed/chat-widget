"""Agent settings, read from environment variables at startup."""

import json
from collections.abc import Mapping
from dataclasses import dataclass
from decimal import Decimal, InvalidOperation

from chat_agent.meter import TokenPrices

# Replaced by the prompt and knowledge build from portfolio-site in CHAT-17.
DEFAULT_SYSTEM_PROMPT = (
    "You are Nathan's assistant, a voice agent on Nathan Reed's portfolio site. "
    "You are not Nathan; never claim to be him. Keep answers short and conversational. "
    "If you do not know something about Nathan, say so."
)


@dataclass(frozen=True)
class AgentConfig:
    region: str
    model_id: str
    voice_id: str
    system_prompt: str
    max_duration_seconds: int
    idle_seconds: int
    ledger_table: str
    global_monthly_cap_usd: Decimal
    usd_per_minute: Decimal
    """Charged per minute until the first usage report, and the size of each charge."""
    token_prices: TokenPrices
    kill_switch_parameter: str
    guardrail_id: str
    guardrail_version: str

    @property
    def chunk_usd(self) -> Decimal:
        """One minute of conversation, charged ahead of use."""
        return self.usd_per_minute


class ConfigError(ValueError):
    pass


def _required(variables: Mapping[str, str], name: str) -> str:
    value = variables.get(name, "").strip()
    if not value:
        raise ConfigError(f"{name} is required")
    return value


def _positive_int(variables: Mapping[str, str], name: str, default: int) -> int:
    raw = variables.get(name, "").strip()
    if not raw:
        return default
    try:
        value = int(raw)
    except ValueError as error:
        raise ConfigError(f"{name} must be a whole number") from error
    if value <= 0:
        raise ConfigError(f"{name} must be positive")
    return value


def _dollars(raw: str, name: str) -> Decimal:
    try:
        value = Decimal(raw)
    except InvalidOperation as error:
        raise ConfigError(f"{name} must be a number") from error
    if not value.is_finite() or value < 0:
        raise ConfigError(f"{name} must be a non-negative number")
    return value


def _token_prices(raw: str) -> TokenPrices:
    """JSON with US dollars per million tokens for each of the four token kinds."""
    name = "TOKEN_PRICES_USD_PER_MILLION"
    try:
        parsed = json.loads(raw)
    except json.JSONDecodeError as error:
        raise ConfigError(f"{name} must be JSON") from error
    if not isinstance(parsed, dict):
        raise ConfigError(f"{name} must be a JSON object")
    keys = ("inputSpeech", "outputSpeech", "inputText", "outputText")
    missing = [key for key in keys if key not in parsed]
    if missing:
        raise ConfigError(f"{name} is missing {', '.join(missing)}")
    values = [_dollars(str(parsed[key]), f"{name}.{key}") for key in keys]
    return TokenPrices(*values)


def load_config(variables: Mapping[str, str]) -> AgentConfig:
    return AgentConfig(
        region=variables.get("AWS_REGION", "us-east-1"),
        model_id=variables.get("MODEL_ID", "amazon.nova-2-sonic-v1:0"),
        voice_id=variables.get("VOICE_ID", "matthew"),
        system_prompt=variables.get("SYSTEM_PROMPT") or DEFAULT_SYSTEM_PROMPT,
        max_duration_seconds=_positive_int(variables, "MAX_DURATION_SECONDS", 600),
        idle_seconds=_positive_int(variables, "IDLE_SECONDS", 60),
        ledger_table=_required(variables, "LEDGER_TABLE"),
        global_monthly_cap_usd=_dollars(
            _required(variables, "GLOBAL_MONTHLY_CAP_USD"), "GLOBAL_MONTHLY_CAP_USD"
        ),
        usd_per_minute=_dollars(_required(variables, "USD_PER_MINUTE"), "USD_PER_MINUTE"),
        token_prices=_token_prices(_required(variables, "TOKEN_PRICES_USD_PER_MILLION")),
        kill_switch_parameter=_required(variables, "KILL_SWITCH_PARAMETER"),
        guardrail_id=_required(variables, "GUARDRAIL_ID"),
        guardrail_version=variables.get("GUARDRAIL_VERSION", "DRAFT"),
    )
