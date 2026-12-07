"""Credentials for the Smithy-based Bedrock client, taken from boto3's provider chain.

The experimental aws_sdk_bedrock_runtime client's default chain covers environment variables
and profiles, but not the instance metadata endpoint that supplies the runtime role's
credentials inside AgentCore. boto3's chain covers it and refreshes before expiry, so this
resolver hands boto3's current credentials to the Smithy client.
"""

import asyncio
from typing import Any

import boto3
from smithy_aws_core.identity.components import AWSCredentialsIdentity, AWSIdentityProperties


class Boto3CredentialsResolver:
    def __init__(self, session: boto3.Session | None = None) -> None:
        credentials = (session or boto3.Session()).get_credentials()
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
