import pytest

from spike_agent.config import load_config

MODELS = "amazon.nova-2-sonic-v1:0,amazon.nova-2-5-sonic"


def test_requested_model_is_used_only_when_allowed(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("ALLOWED_MODEL_IDS", MODELS)
    config = load_config()

    assert config.resolve_model_id("amazon.nova-2-5-sonic") == "amazon.nova-2-5-sonic"
    assert config.resolve_model_id("anthropic.some-other-model") == "amazon.nova-2-sonic-v1:0"
    assert config.resolve_model_id(None) == "amazon.nova-2-sonic-v1:0"


def test_default_model_must_be_allowed(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("ALLOWED_MODEL_IDS", "amazon.nova-2-sonic-v1:0")
    monkeypatch.setenv("DEFAULT_MODEL_ID", "amazon.nova-2-5-sonic")

    with pytest.raises(ValueError, match="DEFAULT_MODEL_ID"):
        load_config()


def test_conversation_limit_must_be_positive(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("MAX_CONVERSATION_SECONDS", "0")

    with pytest.raises(ValueError, match="MAX_CONVERSATION_SECONDS"):
        load_config()
