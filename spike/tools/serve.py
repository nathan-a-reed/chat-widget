"""Serves the spike page and stands in for the Session API by minting presigned WebSocket URLs.

Runs on a workstation with credentials for the test account (for example an Identity Center
profile). The browser never sees those credentials, only a short-lived presigned URL.

    uv run tools/serve.py --runtime-arn <arn>                       # http://localhost:8000
    uv run tools/serve.py --runtime-arn <arn> --cert c.pem --key k.pem  # HTTPS on the LAN, for iOS
    uv run tools/serve.py --local       # page against tools/local_agent.py, no AWS needed
"""

import argparse
import json
import ssl
import uuid
from functools import partial
from http import HTTPStatus
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from bedrock_agentcore.runtime import AgentCoreRuntimeClient

WEB_ROOT = Path(__file__).resolve().parent.parent / "web"
LOCAL_AGENT_URL = "ws://127.0.0.1:8080/ws"


class SpikeHandler(SimpleHTTPRequestHandler):
    def __init__(
        self,
        *args: object,
        runtime_client: AgentCoreRuntimeClient | None,
        runtime_arn: str | None,
        expires: int,
        **kwargs: object,
    ) -> None:
        self._runtime_client = runtime_client
        self._runtime_arn = runtime_arn
        self._expires = expires
        super().__init__(*args, directory=str(WEB_ROOT), **kwargs)  # type: ignore[arg-type]

    def do_POST(self) -> None:
        if self.path != "/presign":
            self.send_error(HTTPStatus.NOT_FOUND)
            return
        # Runtime session IDs must be at least 33 characters; a UUID string is 36.
        session_id = str(uuid.uuid4())
        if self._runtime_client is None or self._runtime_arn is None:
            url = LOCAL_AGENT_URL
        else:
            url = self._runtime_client.generate_presigned_url(
                runtime_arn=self._runtime_arn,
                session_id=session_id,
                endpoint_name="DEFAULT",
                expires=self._expires,
            )
        body = json.dumps({"url": url, "sessionId": session_id}).encode()
        self.send_response(HTTPStatus.OK)
        self.send_header("Content-Type", "application/json")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def end_headers(self) -> None:
        self.send_header("Cache-Control", "no-store")
        super().end_headers()


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    target = parser.add_mutually_exclusive_group(required=True)
    target.add_argument("--runtime-arn", help="AgentCore runtime ARN from the stack output")
    target.add_argument("--local", action="store_true", help=f"use the agent at {LOCAL_AGENT_URL}")
    parser.add_argument("--region", default="us-east-1")
    parser.add_argument("--expires", type=int, default=60, help="URL lifetime in seconds (max 300)")
    parser.add_argument("--port", type=int, default=8000)
    parser.add_argument("--cert", help="TLS certificate; serves HTTPS on all interfaces")
    parser.add_argument("--key", help="TLS private key")
    args = parser.parse_args()

    handler = partial(
        SpikeHandler,
        runtime_client=None if args.local else AgentCoreRuntimeClient(region=args.region),
        runtime_arn=args.runtime_arn,
        expires=args.expires,
    )
    # Plain HTTP stays on localhost; browsers only allow the microphone on localhost or HTTPS.
    host = "0.0.0.0" if args.cert else "127.0.0.1"
    server = ThreadingHTTPServer((host, args.port), handler)
    scheme = "http"
    if args.cert:
        context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        context.load_cert_chain(args.cert, args.key)
        server.socket = context.wrap_socket(server.socket, server_side=True)
        scheme = "https"
    print(f"Serving {WEB_ROOT} at {scheme}://{host}:{args.port}/")
    server.serve_forever()


if __name__ == "__main__":
    main()
