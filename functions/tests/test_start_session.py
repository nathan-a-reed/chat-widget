import json
from decimal import Decimal
from pathlib import Path
from typing import Any

import pytest
from aws_lambda_powertools.utilities.typing import LambdaContext

from start_session.handler import create_app
from tests.fakes import Services

EVENTS = Path(__file__).parent / "fixtures" / "events"


def event(*, body: dict[str, Any] | str | None = None, origin: str | None = None) -> dict[str, Any]:
    sample: dict[str, Any] = json.loads((EVENTS / "start_session.json").read_text())
    if body is not None:
        sample["body"] = body if isinstance(body, str) else json.dumps(body)
    if origin is not None:
        sample["headers"]["origin"] = origin
    return sample


def call(services: Services, request: dict[str, Any]) -> tuple[int, dict[str, Any]]:
    response = create_app(services.starter()).resolve(request, LambdaContext())
    return response["statusCode"], json.loads(response["body"])


VALID_BODY = {
    "siteKey": "pk_test_example",
    "agent": "guide",
    "hostOrigin": "https://www.example.com",
}


def test_returns_a_signed_url_for_a_reserved_session() -> None:
    services = Services()

    status, body = call(services, event())

    assert status == 200
    assert body == {
        "url": "wss://agent.example.com/ws?session=session-0000000000000000000000000001"
    }
    assert services.ledger.reserved == {"session-0000000000000000000000000001": Decimal("0.05")}


def test_saves_the_chosen_voice_on_the_reserved_session() -> None:
    services = Services()

    status, _ = call(services, event(body={**VALID_BODY, "voice": "lupe"}))

    assert status == 200
    assert services.ledger.voices == {"session-0000000000000000000000000001": "lupe"}


def test_leaves_the_voice_to_the_agent_when_none_is_chosen() -> None:
    services = Services()

    call(services, event(body=VALID_BODY))

    assert services.ledger.voices == {"session-0000000000000000000000000001": None}


def test_refuses_a_voice_that_is_not_offered_without_charging() -> None:
    services = Services()

    status, response = call(services, event(body={**VALID_BODY, "voice": "someone"}))

    assert (status, response) == (400, {"error": "bad_request"})
    assert services.ledger.reserved == {}


def test_does_not_let_the_response_be_cached() -> None:
    response = create_app(Services().starter()).resolve(event(), LambdaContext())

    assert response["headers"]["Cache-Control"] == "no-store"


@pytest.mark.parametrize(
    ("body", "origin"),
    [
        ({**VALID_BODY, "siteKey": "pk_test_other"}, None),
        ({**VALID_BODY, "hostOrigin": "https://evil.example.net"}, None),
        ({**VALID_BODY, "agent": "other"}, None),
        (None, "https://evil.example.net"),
    ],
    ids=["unknown site key", "host origin", "agent", "request origin"],
)
def test_refuses_a_site_that_is_not_allowed_without_charging(
    body: dict[str, Any] | None, origin: str | None
) -> None:
    services = Services()

    status, response = call(services, event(body=body, origin=origin))

    assert (status, response) == (403, {"error": "site_not_allowed"})
    assert services.ledger.spent == 0


def test_refuses_a_request_without_an_origin_header() -> None:
    request = event()
    del request["headers"]["origin"]

    status, response = call(Services(), request)

    assert (status, response) == (403, {"error": "site_not_allowed"})


@pytest.mark.parametrize(
    "body",
    [
        "not json",
        json.dumps({**VALID_BODY, "extra": 1}),
        json.dumps({"siteKey": "pk_test_example"}),
    ],
    ids=["not json", "unknown field", "missing fields"],
)
def test_rejects_an_invalid_body(body: str) -> None:
    status, response = call(Services(), event(body=body))

    assert (status, response) == (400, {"error": "bad_request"})


def test_refuses_while_the_kill_switch_is_on_without_charging() -> None:
    services = Services()
    services.kill_switch.on = True

    status, response = call(services, event())

    assert (status, response) == (503, {"error": "service_paused"})
    assert services.ledger.spent == 0


def test_reports_the_global_cap_and_when_it_resets() -> None:
    services = Services()
    services.ledger.spent = Decimal("2.98")

    status, response = call(services, event())

    assert status == 429
    assert response == {
        "error": "limit_reached",
        "limit": "global_month",
        "resetsAt": "2027-01-01T00:00:00Z",
    }
    assert services.ledger.spent == Decimal("2.98")


def test_hides_internal_errors() -> None:
    services = Services()

    def fail(session_id: str) -> str:
        raise RuntimeError("arn:aws:example")

    services.signer.presign = fail  # type: ignore[method-assign]

    status, response = call(services, event())

    assert (status, response) == (500, {"error": "internal"})
    assert services.ledger.spent == 0
