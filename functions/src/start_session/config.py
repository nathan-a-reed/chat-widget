"""Configuration from environment variables, validated at cold start."""

from collections.abc import Mapping
from dataclasses import dataclass
from decimal import Decimal, InvalidOperation
from typing import Annotated

from pydantic import BaseModel, ConfigDict, Field, TypeAdapter, ValidationError


class ConfigError(Exception):
    pass


class Site(BaseModel):
    """A site that may embed the widget, from the site registry in `infra/lib/sites.ts`."""

    model_config = ConfigDict(frozen=True, populate_by_name=True)

    name: str = Field(min_length=1)
    site_key: str = Field(alias="siteKey", min_length=1)
    allowed_origins: frozenset[str] = Field(alias="allowedOrigins", min_length=1)
    agents: frozenset[str] = Field(min_length=1)


class _Sites(BaseModel):
    sites: tuple[Site, ...]


@dataclass(frozen=True)
class SessionApiConfig:
    region: str
    ledger_table: str
    global_monthly_cap_usd: Decimal
    chunk_usd: Decimal
    kill_switch_parameter: str
    agent_runtime_arn: str
    #: The widget's own origin: the frame calls the Session API from it.
    widget_origin: str
    sites: tuple[Site, ...]
    #: Voice IDs a visitor may choose, from `protocol/voices.json`.
    voices: frozenset[str]


def _required(variables: Mapping[str, str], name: str) -> str:
    value = variables.get(name, "").strip()
    if not value:
        raise ConfigError(f"{name} is required.")
    return value


def _dollars(variables: Mapping[str, str], name: str) -> Decimal:
    raw = _required(variables, name)
    try:
        value = Decimal(raw)
    except InvalidOperation as error:
        raise ConfigError(f"{name} must be a number.") from error
    if not value.is_finite() or value <= 0:
        raise ConfigError(f"{name} must be a positive number.")
    return value


def _sites(variables: Mapping[str, str]) -> tuple[Site, ...]:
    try:
        sites = _Sites.model_validate_json(f'{{"sites": {_required(variables, "SITES")}}}').sites
    except ValidationError as error:
        raise ConfigError(f"SITES is not a valid site list: {error}") from error
    keys = [site.site_key for site in sites]
    if len(set(keys)) != len(keys):
        raise ConfigError("SITES has a repeated site key.")
    return sites


def _voices(variables: Mapping[str, str]) -> frozenset[str]:
    try:
        voices = TypeAdapter(list[Annotated[str, Field(min_length=1)]]).validate_json(
            _required(variables, "VOICES")
        )
    except ValidationError as error:
        raise ConfigError(f"VOICES is not a list of voice IDs: {error}") from error
    if not voices:
        raise ConfigError("VOICES must list at least one voice.")
    return frozenset(voices)


def load_config(variables: Mapping[str, str]) -> SessionApiConfig:
    return SessionApiConfig(
        region=_required(variables, "AWS_REGION"),
        ledger_table=_required(variables, "LEDGER_TABLE"),
        global_monthly_cap_usd=_dollars(variables, "GLOBAL_MONTHLY_CAP_USD"),
        chunk_usd=_dollars(variables, "CHUNK_USD"),
        kill_switch_parameter=_required(variables, "KILL_SWITCH_PARAMETER"),
        agent_runtime_arn=_required(variables, "AGENT_RUNTIME_ARN"),
        widget_origin=_required(variables, "WIDGET_ORIGIN"),
        sites=_sites(variables),
        voices=_voices(variables),
    )
