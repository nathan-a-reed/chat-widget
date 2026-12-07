"""A Nova Sonic bidirectional stream: send JSON events in, read JSON events out."""

import asyncio
import json
from collections.abc import AsyncIterator
from typing import Any, Protocol

from aws_sdk_bedrock_runtime.aio import AsyncBedrockRuntimeClient, AsyncBedrockRuntimeConfig
from aws_sdk_bedrock_runtime.models import (
    BidirectionalInputPayloadPart,
    InvokeModelWithBidirectionalStreamInputChunk,
    InvokeModelWithBidirectionalStreamOperationInput,
    InvokeModelWithBidirectionalStreamOutputChunk,
)
from smithy_http.aio.crt import AWSCRTHTTPClient

from spike_agent.credentials import Boto3CredentialsResolver


class SonicStreamError(RuntimeError):
    """The model stream returned an error event instead of a payload chunk."""


async def create_client(region: str) -> AsyncBedrockRuntimeClient:
    # This SDK version builds its config only through resolve(), and only the CRT transport
    # supports the duplex stream Nova Sonic needs.
    config = await AsyncBedrockRuntimeConfig.resolve(
        region=region,
        aws_credentials_identity_resolver=Boto3CredentialsResolver(),
        transport=AWSCRTHTTPClient(),
    )
    return AsyncBedrockRuntimeClient(config=config)


class ModelStream(Protocol):
    async def send(self, event: dict[str, Any]) -> None: ...

    def events(self) -> AsyncIterator[dict[str, Any]]: ...

    async def close(self) -> None: ...


class SonicSession:
    def __init__(self, client: AsyncBedrockRuntimeClient, model_id: str) -> None:
        self._client = client
        self._model_id = model_id
        self._stream: Any = None
        self._send_lock = asyncio.Lock()
        self._closed = False

    async def open(self) -> None:
        self._stream = await self._client.invoke_model_with_bidirectional_stream(
            InvokeModelWithBidirectionalStreamOperationInput(model_id=self._model_id)
        )

    async def send(self, event: dict[str, Any]) -> None:
        if self._stream is None or self._closed:
            return
        chunk = InvokeModelWithBidirectionalStreamInputChunk(
            value=BidirectionalInputPayloadPart(bytes_=json.dumps(event).encode("utf-8"))
        )
        async with self._send_lock:
            await self._stream.input_stream.send(chunk)

    async def events(self) -> AsyncIterator[dict[str, Any]]:
        """Yield decoded output events until the stream ends."""
        if self._stream is None:
            raise RuntimeError("Stream is not open")
        _, output_stream = await self._stream.await_output()
        async for item in output_stream:
            if isinstance(item, InvokeModelWithBidirectionalStreamOutputChunk):
                payload = item.value.bytes_
                if payload:
                    decoded: dict[str, Any] = json.loads(payload.decode("utf-8"))
                    yield decoded
            else:
                raise SonicStreamError(type(item).__name__)

    async def close(self) -> None:
        if self._stream is None or self._closed:
            return
        self._closed = True
        async with self._send_lock:
            await self._stream.input_stream.close()


async def open_sonic(region: str, model_id: str) -> ModelStream:
    session = SonicSession(await create_client(region), model_id)
    await session.open()
    return session
