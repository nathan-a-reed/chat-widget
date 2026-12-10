"""`POST /api/session`: the widget frame asks for a conversation and gets a single-use URL.

Request body: `{"siteKey": str, "agent": str, "hostOrigin": str, "voice"?: str}`, where
`voice` is a voice ID from `protocol/voices.json`.
Responses are JSON. Success is 200 with `{"url": str}`. Refusals carry `error`:

- 400 `bad_request`: the body is not a valid request, or names a voice that is not offered.
- 403 `site_not_allowed`: unknown site key, or an origin or agent the site does not allow.
- 429 `limit_reached`, with `limit` and `resetsAt`: a usage limit refused the first charge.
- 503 `service_paused`: the kill switch is on.
- 500 `internal`.
"""

import os
from functools import cache
from http import HTTPStatus
from typing import Any

import boto3
from aws_lambda_powertools import Logger
from aws_lambda_powertools.event_handler import APIGatewayHttpResolver, Response
from aws_lambda_powertools.utilities.parameters import SSMProvider
from aws_lambda_powertools.utilities.typing import LambdaContext
from botocore.config import Config
from pydantic import BaseModel, ConfigDict, Field, ValidationError

from start_session.adapters import DynamoDbLedger, ParameterKillSwitch, RuntimeUrlSigner
from start_session.config import load_config
from start_session.service import (
    LimitReached,
    ServicePaused,
    SessionStarter,
    SiteNotAllowed,
    StartRequest,
    VoiceNotAllowed,
)

logger = Logger(service="session-api")

CLIENT_CONFIG = Config(connect_timeout=2, read_timeout=3, retries={"mode": "standard"})
MAX_FIELD_LENGTH = 512


class SessionRequestBody(BaseModel):
    model_config = ConfigDict(extra="forbid")

    site_key: str = Field(alias="siteKey", min_length=1, max_length=MAX_FIELD_LENGTH)
    agent: str = Field(min_length=1, max_length=MAX_FIELD_LENGTH)
    host_origin: str = Field(alias="hostOrigin", min_length=1, max_length=MAX_FIELD_LENGTH)
    voice: str | None = Field(default=None, min_length=1, max_length=MAX_FIELD_LENGTH)


def _json(status: HTTPStatus, body: dict[str, Any]) -> Response[dict[str, Any]]:
    return Response(
        status_code=status,
        content_type="application/json",
        body=body,
        headers={"Cache-Control": "no-store"},
    )


def create_app(starter: SessionStarter) -> APIGatewayHttpResolver:
    app = APIGatewayHttpResolver()

    @app.post("/api/session")
    def start_session() -> Response[dict[str, Any]]:
        try:
            body = SessionRequestBody.model_validate_json(app.current_event.body or "")
        except ValidationError:
            logger.info("session_refused", extra={"reason": "bad_request"})
            return _json(HTTPStatus.BAD_REQUEST, {"error": "bad_request"})
        request = StartRequest(
            site_key=body.site_key,
            agent=body.agent,
            host_origin=body.host_origin,
            origin=app.current_event.headers.get("origin"),
            voice=body.voice,
        )
        try:
            session = starter.start(request)
        except SiteNotAllowed as refusal:
            logger.info(
                "session_refused", extra={"reason": "site_not_allowed", "check": refusal.reason}
            )
            return _json(HTTPStatus.FORBIDDEN, {"error": "site_not_allowed"})
        except VoiceNotAllowed:
            logger.info("session_refused", extra={"reason": "bad_request", "check": "voice"})
            return _json(HTTPStatus.BAD_REQUEST, {"error": "bad_request"})
        except ServicePaused:
            logger.info("session_refused", extra={"reason": "service_paused"})
            return _json(HTTPStatus.SERVICE_UNAVAILABLE, {"error": "service_paused"})
        except LimitReached as refusal:
            resets_at = refusal.resets_at.strftime("%Y-%m-%dT%H:%M:%SZ")
            logger.info(
                "session_refused", extra={"reason": "limit_reached", "limit": refusal.limit}
            )
            return _json(
                HTTPStatus.TOO_MANY_REQUESTS,
                {"error": "limit_reached", "limit": refusal.limit, "resetsAt": resets_at},
            )
        logger.info(
            "session_started", extra={"session_id": session.session_id, "agent": body.agent}
        )
        return _json(HTTPStatus.OK, {"url": session.url})

    def internal_error(error: Exception) -> Response[dict[str, Any]]:
        logger.exception("session_failed")
        return _json(HTTPStatus.INTERNAL_SERVER_ERROR, {"error": "internal"})

    # Registered without decorator syntax, which Powertools leaves untyped.
    app.exception_handler(Exception)(internal_error)

    return app


@cache
def _app() -> APIGatewayHttpResolver:
    config = load_config(os.environ)
    session = boto3.Session(region_name=config.region)
    credentials = session.get_credentials()
    if credentials is None:
        raise RuntimeError("No AWS credentials.")
    starter = SessionStarter(
        sites=config.sites,
        widget_origin=config.widget_origin,
        chunk_usd=config.chunk_usd,
        ledger=DynamoDbLedger(
            session.client("dynamodb", config=CLIENT_CONFIG),
            config.ledger_table,
            config.global_monthly_cap_usd,
        ),
        kill_switch=ParameterKillSwitch(
            SSMProvider(boto3_client=session.client("ssm", config=CLIENT_CONFIG)),
            config.kill_switch_parameter,
        ),
        signer=RuntimeUrlSigner(credentials, config.region, config.agent_runtime_arn),
        voices=config.voices,
    )
    return create_app(starter)


@logger.inject_lambda_context(correlation_id_path="requestContext.requestId")
def lambda_handler(event: dict[str, Any], context: LambdaContext) -> dict[str, Any]:
    return _app().resolve(event, context)
