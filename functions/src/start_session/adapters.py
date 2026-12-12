"""AWS adapters for the Session API: the usage ledger, the kill switch and URL signing."""

from datetime import datetime
from decimal import Decimal
from typing import TYPE_CHECKING
from urllib.parse import quote, urlencode, urlsplit

import usage_ledger
from aws_lambda_powertools.utilities.parameters import SSMProvider
from botocore.auth import SigV4QueryAuth
from botocore.awsrequest import AWSRequest
from botocore.credentials import Credentials
from botocore.exceptions import ClientError

if TYPE_CHECKING:
    from mypy_boto3_dynamodb.client import DynamoDBClient

#: The endpoint AgentCore creates with every runtime.
RUNTIME_ENDPOINT = "DEFAULT"
SESSION_HEADER = "X-Amzn-Bedrock-AgentCore-Runtime-Session-Id"


class DynamoDbLedger:
    """Charges the global monthly counter and reserves the session record, the items described
    in ``usage_ledger``, which the agent then claims."""

    def __init__(self, client: "DynamoDBClient", table_name: str, monthly_cap: Decimal) -> None:
        self._client = client
        self._table = table_name
        self._monthly_cap = monthly_cap

    def reserve(self, session_id: str, amount: Decimal, now: datetime, voice: str | None) -> bool:
        counter = usage_ledger.counter_charge(self._table, amount, self._monthly_cap, now)
        if counter is None:
            return False
        session = usage_ledger.session_reservation(self._table, session_id, amount, now, voice)
        try:
            self._client.transact_write_items(TransactItems=[counter, session])
        except ClientError as error:
            reasons = error.response.get("CancellationReasons", [])
            counter_refused = bool(reasons) and reasons[0].get("Code") == "ConditionalCheckFailed"
            if counter_refused:
                return False
            raise
        return True


class ParameterKillSwitch:
    """The kill switch in Parameter Store. A failed read raises, so the widget does not start
    conversations while their cost cannot be checked."""

    #: Seconds a value is reused, so a burst of starts reads the parameter once.
    MAX_AGE = 10

    def __init__(self, provider: SSMProvider, name: str) -> None:
        self._provider = provider
        self._name = name

    def is_on(self) -> bool:
        value = self._provider.get(self._name, max_age=self.MAX_AGE)
        return isinstance(value, str) and value.strip().lower() == "on"


class RuntimeUrlSigner:
    """Signs WebSocket URLs for one AgentCore runtime with SigV4 query authentication, as
    `bedrock_agentcore.runtime.AgentCoreRuntimeClient.generate_presigned_url` does, without
    bundling that package."""

    def __init__(
        self,
        credentials: Credentials,
        region: str,
        runtime_arn: str,
        expires_seconds: int = 60,
    ) -> None:
        self._credentials = credentials
        self._region = region
        self._runtime_arn = runtime_arn
        self._expires = expires_seconds

    def presign(self, session_id: str) -> str:
        host = f"bedrock-agentcore.{self._region}.amazonaws.com"
        query = urlencode({"qualifier": RUNTIME_ENDPOINT, SESSION_HEADER: session_id})
        url = f"https://{host}/runtimes/{quote(self._runtime_arn, safe='')}/ws?{query}"
        request = AWSRequest(method="GET", url=url, headers={"host": urlsplit(url).hostname})
        SigV4QueryAuth(
            self._credentials.get_frozen_credentials(),
            "bedrock-agentcore",
            self._region,
            expires=self._expires,
        ).add_auth(request)
        signed = request.url
        if signed is None:
            raise RuntimeError("Signing produced no URL.")
        return "wss://" + signed.removeprefix("https://")
