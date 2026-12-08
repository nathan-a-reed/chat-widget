"""AgentCore Runtime entry point: AgentCore sends each WebSocket connection to ``/ws``."""

import json
import logging
import os
import sys
from functools import cache
from typing import Any

import boto3
from bedrock_agentcore.runtime import BedrockAgentCoreApp
from starlette.websockets import WebSocket, WebSocketDisconnect

from chat_agent.config import AgentConfig, load_config
from chat_agent.controls import BedrockGuardrail, ParameterKillSwitch
from chat_agent.conversation import Conversation, Services, SystemClock
from chat_agent.ledger import DynamoDbLedger
from chat_agent.model_stream import ModelStream, open_sonic
from chat_agent.protocol import ServerMessage


class JsonFormatter(logging.Formatter):
    """One JSON object per line. Fields come from ``extra={"fields": {...}}``."""

    def format(self, record: logging.LogRecord) -> str:
        entry: dict[str, Any] = {
            "level": record.levelname,
            "logger": record.name,
            "message": record.getMessage(),
        }
        fields = getattr(record, "fields", None)
        if isinstance(fields, dict):
            entry.update(fields)
        if record.exc_info and record.exc_info[0] is not None:
            # The type only: exception messages can carry request details.
            entry["error"] = record.exc_info[0].__name__
        return json.dumps(entry)


class StarletteSocket:
    def __init__(self, websocket: WebSocket) -> None:
        self._ws = websocket

    async def receive(self) -> str | bytes | None:
        message = await self._ws.receive()
        if message["type"] == "websocket.disconnect":
            return None
        text = message.get("text")
        if text is not None:
            return str(text)
        return bytes(message.get("bytes") or b"")

    async def send(self, message: ServerMessage) -> None:
        try:
            await self._ws.send_json(message)
        except (WebSocketDisconnect, RuntimeError):
            return

    async def close(self, code: int) -> None:
        try:
            await self._ws.close(code=code)
        except RuntimeError:
            return


@cache
def _config() -> AgentConfig:
    return load_config(os.environ)


@cache
def _services() -> Services:
    config = _config()

    async def open_model() -> ModelStream:
        return await open_sonic(config.region, config.model_id)

    return Services(
        open_model=open_model,
        ledger=DynamoDbLedger(
            boto3.client("dynamodb", region_name=config.region),
            config.ledger_table,
            config.global_monthly_cap_usd,
        ),
        kill_switch=ParameterKillSwitch(
            boto3.client("ssm", region_name=config.region), config.kill_switch_parameter
        ),
        content_filter=BedrockGuardrail(
            boto3.client("bedrock-runtime", region_name=config.region),
            config.guardrail_id,
            config.guardrail_version,
        ),
        clock=SystemClock(),
    )


app = BedrockAgentCoreApp()


@app.websocket
async def handle_websocket(websocket: WebSocket, context: Any) -> None:
    await websocket.accept()
    session_id = getattr(context, "session_id", None)
    await Conversation(StarletteSocket(websocket), session_id, _config(), _services()).run()


if __name__ == "__main__":
    handler = logging.StreamHandler(sys.stdout)
    handler.setFormatter(JsonFormatter())
    logging.basicConfig(level=logging.INFO, handlers=[handler], force=True)
    app.run()
