"""A Nova Sonic bidirectional stream: send JSON events in, read JSON events out."""

import asyncio
import json
from collections.abc import AsyncIterator
from typing import Any, Protocol

import boto3
from aws_sdk_bedrock_runtime.aio import AsyncBedrockRuntimeClient, AsyncBedrockRuntimeConfig
from aws_sdk_bedrock_runtime.models import (
    BidirectionalInputPayloadPart,
    InvokeModelWithBidirectionalStreamInputChunk,
    InvokeModelWithBidirectionalStreamOperationInput,
    InvokeModelWithBidirectionalStreamOutputChunk,
)
from smithy_aws_core.identity.components import AWSCredentialsIdentity, AWSIdentityProperties
from smithy_http.aio.crt import AWSCRTHTTPClient


class ModelStream(Protocol):
    async def send(self, event: dict[str, Any]) -> None: ...

    def events(self) -> AsyncIterator[dict[str, Any]]: ...

    async def close(self) -> None: ...


class ModelStreamError(RuntimeError):
    """The model stream returned an error event instead of a payload chunk."""


class Boto3CredentialsResolver:
    """Hands boto3's credentials to the Smithy-based Bedrock client.

    The Smithy client's default chain does not read the endpoint that supplies the runtime
    role's credentials inside AgentCore. boto3's chain does, and refreshes them before expiry.
    """

    def __init__(self) -> None:
        credentials = boto3.Session().get_credentials()
        if credentials is None:
            raise RuntimeError("No AWS credentials found in the boto3 provider chain")
        self._credentials: Any = credentials

    async def get_identity(self, *, properties: AWSIdentityProperties) -> AWSCredentialsIdentity:
        # A refresh makes a blocking HTTP call, so it runs off the event loop.
        frozen = await asyncio.to_thread(self._credentials.get_frozen_credentials)
        return AWSCredentialsIdentity(
            access_key_id=frozen.access_key,
            secret_access_key=frozen.secret_key,
            session_token=frozen.token,
        )

    async def invalidate(self) -> None:
        return None


class SonicStream:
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
        if self._stream is None:
            raise RuntimeError("Stream is not open")
        _, output_stream = await self._stream.await_output()
        async for item in output_stream:
            if not isinstance(item, InvokeModelWithBidirectionalStreamOutputChunk):
                raise ModelStreamError(type(item).__name__)
            payload = item.value.bytes_
            if payload:
                decoded: dict[str, Any] = json.loads(payload.decode("utf-8"))
                yield decoded

    async def close(self) -> None:
        if self._stream is None or self._closed:
            return
        self._closed = True
        async with self._send_lock:
            await self._stream.input_stream.close()


async def open_sonic(region: str, model_id: str) -> ModelStream:
    # Only the CRT transport supports the duplex stream Nova Sonic needs.
    config = await AsyncBedrockRuntimeConfig.resolve(
        region=region,
        aws_credentials_identity_resolver=Boto3CredentialsResolver(),
        transport=AWSCRTHTTPClient(),
    )
    stream = SonicStream(AsyncBedrockRuntimeClient(config=config), model_id)
    await stream.open()
    return stream
