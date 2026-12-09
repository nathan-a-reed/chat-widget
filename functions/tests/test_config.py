import json
from decimal import Decimal

import pytest

from start_session.config import ConfigError, load_config

SITES = [
    {
        "name": "example",
        "siteKey": "pk_test_example",
        "allowedOrigins": ["https://www.example.com"],
        "agents": ["guide"],
    }
]
VARIABLES = {
    "AWS_REGION": "us-east-1",
    "LEDGER_TABLE": "Ledger",
    "GLOBAL_MONTHLY_CAP_USD": "3",
    "CHUNK_USD": "0.05",
    "KILL_SWITCH_PARAMETER": "kill-switch",
    "AGENT_RUNTIME_ARN": "arn:aws:bedrock-agentcore:us-east-1:111122223333:runtime/agent",
    "WIDGET_ORIGIN": "https://chat.example.com",
    "SITES": json.dumps(SITES),
}


def test_reads_every_setting() -> None:
    config = load_config(VARIABLES)

    assert config.chunk_usd == Decimal("0.05")
    assert config.sites[0].allowed_origins == frozenset({"https://www.example.com"})


@pytest.mark.parametrize("name", sorted(VARIABLES))
def test_requires_each_setting(name: str) -> None:
    with pytest.raises(ConfigError, match=name):
        load_config({key: value for key, value in VARIABLES.items() if key != name})


def test_rejects_a_repeated_site_key() -> None:
    with pytest.raises(ConfigError, match="repeated"):
        load_config({**VARIABLES, "SITES": json.dumps(SITES * 2)})


def test_rejects_a_site_without_origins() -> None:
    with pytest.raises(ConfigError, match="SITES"):
        load_config({**VARIABLES, "SITES": json.dumps([{**SITES[0], "allowedOrigins": []}])})


@pytest.mark.parametrize("value", ["0", "-1", "abc", "NaN"])
def test_rejects_a_cap_that_is_not_a_positive_number(value: str) -> None:
    with pytest.raises(ConfigError, match="GLOBAL_MONTHLY_CAP_USD"):
        load_config({**VARIABLES, "GLOBAL_MONTHLY_CAP_USD": value})
