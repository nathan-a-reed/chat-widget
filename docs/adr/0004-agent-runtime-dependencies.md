# 0004: Run the agent with bedrock-agentcore and the Bedrock Runtime Smithy SDK

## Status

Accepted

## Context

The agent runs on Amazon Bedrock AgentCore Runtime. It accepts the widget's WebSocket and holds a bidirectional stream to Amazon Nova Sonic for the length of the conversation. It also charges the usage ledger in DynamoDB, reads the kill switch from Parameter Store, and checks visitor transcripts with Bedrock Guardrails.

`boto3` is approved in `docs/standards/python.md` and covers DynamoDB, Parameter Store, and `ApplyGuardrail`. It cannot call `InvokeModelWithBidirectionalStream`, the only API Nova Sonic offers for speech-to-speech. AgentCore Runtime expects the container to serve `/ping` and `/invocations`, plus `/ws` for WebSocket sessions, on port 8080.

Neither need is met by an approved package, so `docs/standards/engineering.md` requires this record.

## Decision

- **[aws-sdk-bedrock-runtime](https://github.com/awslabs/aws-sdk-python)** 0.13.1, Apache-2.0, with the `awscrt` extra. This is the AWS SDK for Python built on Smithy, which supports bidirectional event streams. `model_stream.py` is the only module that imports it, behind the `ModelStream` protocol, and it reuses boto3's credential chain through a small resolver.
- **[bedrock-agentcore](https://github.com/aws/bedrock-agentcore-sdk-python)** 1.30.0, Apache-2.0. Its `BedrockAgentCoreApp` serves the routes and health check AgentCore Runtime expects and passes the runtime session ID to the handler. Only `main.py` imports it.
- **boto3** is pinned in the agent, as `python.md` advises, for the DynamoDB, SSM, and Bedrock Runtime clients.
- Versions are pinned exactly, because the Smithy SDK is pre-1.0 and its minor releases can break the API. Dependabot proposes updates.

## Alternatives

- **Strands Agents bidirectional streaming:** wraps the same Smithy SDK and adds an agent framework with tools and its own conversation loop, none of which the agent uses. It would add more packages and an extra layer between the agent and the event stream it has to meter and translate.
- **Our own event-stream client over HTTP/2 with SigV4 signing:** no new SDK, but it means maintaining the event-stream framing, signing, and HTTP/2 handling that the SDK provides and AWS tests.
- **Our own Starlette or ASGI app instead of bedrock-agentcore:** possible, since the runtime contract is three routes, but `bedrock-agentcore` tracks that contract as AWS changes it, and brings the same web stack we would otherwise add directly.

## Consequences

- Runtime packages in the lockfile rise from 5 to 40. The larger additions are `boto3`/`botocore` (about 34 MB installed), `pydantic` (approved), `starlette`, `uvicorn`, `websockets`, `aiohttp`, `awscrt`, five `smithy-*` packages, and `aws-sdk-signers`.
- `awscrt` and `pydantic-core` are compiled extensions. Both publish `manylinux` `aarch64` wheels, which the `arm64` agent image installs.
- `aws-sdk-bedrock-runtime` and the `smithy-*` packages are marked experimental by AWS. If an update breaks the API, the change is limited to `model_stream.py`, and the conversation tests run against a fake stream at that boundary.
- `bedrock-agentcore` also brings code the agent does not use, such as memory, identity, and tool clients. They are not imported.
- Maintenance: AWS publishes all three. Each had a release in November or December 2026.
- Security history, from the GitHub Advisory Database on 2026-12-08:
  - **bedrock-agentcore:** GHSA-6rfw-mq36-jm8h (fixed in 1.6.1) and GHSA-j6g5-3hh3-pgw8 (fixed in 1.18.1), both argument injection in `install_packages()`. The pinned 1.30.0 is not affected, and the agent does not call that function.
  - **starlette:** ten advisories, the latest fixed in 1.3.1. None affects the pinned 1.10.0.
  - **uvicorn** and **websockets:** two advisories each, all fixed before 2022 and not affecting the pinned versions.
  - **aws-sdk-bedrock-runtime**, **awscrt**, and the **smithy-** packages: keyword searches found no advisories. `aws-sdk-signers` and the smaller transitive packages were not checked.
  - Searches were by keyword, so an advisory filed under another name could be missed.
- The approved list in `engineering-standards` should add `aws-sdk-bedrock-runtime` and `bedrock-agentcore` to `python.md` if another repository builds on AgentCore or Nova Sonic.
