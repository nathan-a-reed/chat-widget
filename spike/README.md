# Browser voice spike (CHAT-6)

Throwaway code to answer the design's "To verify in the spike" questions before the MVP is built. A
browser page talks to a Python agent on Amazon Bedrock AgentCore Runtime over a presigned
WebSocket URL, and the agent talks to Amazon Nova Sonic speech-to-speech. Nothing here is
production code; the MVP is built from the design, not from this directory.

```
browser (web/) --presigned wss--> AgentCore Runtime (src/spike_agent) --> Nova Sonic
      ^                                                               \--> ApplyGuardrail
      | POST /presign
tools/serve.py (stands in for the Session API, runs on your workstation)
```

## Layout

| Path | Contents |
|---|---|
| `src/spike_agent/` | The agent: WebSocket handler, Nova Sonic stream, translation to page messages, usage and latency metrics. |
| `web/` | The test page: microphone capture at 16 kHz, playback at 24 kHz, latency table, transcript, summary. |
| `tools/serve.py` | Serves `web/` and mints presigned WebSocket URLs with your local credentials. |
| `tools/local_agent.py` | Runs the agent with a stand-in model that answers with a tone, for checking the page without AWS. |
| `tools/report.py` | Cost per minute and latency by model from conversation summaries. |
| `infra/` | CDK app: agent image, AgentCore runtime, IAM role, input guardrail. Stack `ChatWidget-Test-VoiceSpike` in us-east-1. |

## Prerequisites

- [uv](https://docs.astral.sh/uv/) (installs Python 3.13 from `.python-version`).
- Node.js 22.18 or later (the CDK app runs TypeScript directly).
- Docker that can build `linux/arm64` images. Apple silicon builds them natively; on x86 you need
  QEMU emulation (`docker run --privileged --rm tonistiigi/binfmt --install arm64`).
- An AWS profile for the test account, for example an Identity Center profile. The account must be
  CDK-bootstrapped in us-east-1.
- In the Bedrock console for us-east-1, confirm that Amazon Nova 2 Sonic
  (`amazon.nova-2-sonic-v1:0`) and Nova 2.5 Sonic (`amazon.nova-2-5-sonic`) can be invoked. If Nova
  2.5 is not offered in us-east-1, remove it from `modelIds` in `infra/bin/spike.ts`.

## Checks

```bash
uv sync
uv run ruff check && uv run ruff format --check
uv run mypy
uv run pytest
```

```bash
cd infra && npm ci && npm run typecheck && npm test && npm run synth
```

`npm run synth` builds the agent image and runs cdk-nag; it fails on any unacknowledged finding.

## Try the page without AWS

```bash
uv run tools/local_agent.py
```

```bash
uv run tools/serve.py --local
```

Open http://localhost:8000, press Start, say something and pause. The stand-in replies with a
one-second tone after 0.6 s of silence, so the latency table should show about 0.6 s.

## Deploy

```bash
cd infra && AWS_PROFILE=<profile> npx cdk deploy
```

The conversation cap defaults to 300 s. Set another value with `-c maxConversationSeconds=600`.
The stack outputs `RuntimeArn` and `GuardrailId`.

## Run a conversation

```bash
AWS_PROFILE=<profile> uv run tools/serve.py --runtime-arn <RuntimeArn>
```

Open http://localhost:8000, choose the model and audio mode, press Start and talk. Use headphones
for latency runs, so the reply is not picked up by the microphone and counted as an interruption.
When the conversation ends, press "Copy summary JSON" and append the line to a file such as
`summaries.jsonl`; page summaries include `clientLatency`, which the agent's logs do not.

The latency table has three columns per turn, each measured from the end of the user's speech
(the last voiced 40 ms frame):

- Received: the first reply audio reaches the page.
- Audible: the playback worklet starts playing that audio.
- Agent: the agent's own measure, from the last voiced frame it received to the first reply audio
  it got from the model.

### iOS Safari

The microphone needs a secure context, so serve HTTPS on the LAN with a certificate for your
workstation's address:

```bash
openssl req -x509 -newkey rsa:2048 -nodes -days 7 -keyout key.pem -out cert.pem -subj "/CN=<lan-ip>" -addext "subjectAltName=IP:<lan-ip>"
```

```bash
AWS_PROFILE=<profile> uv run tools/serve.py --runtime-arn <RuntimeArn> --cert cert.pem --key key.pem
```

Open `https://<lan-ip>:8000` on the phone and accept the certificate warning. Whether Safari allows
the microphone on a page with an accepted self-signed certificate has not been tested; if it does
not, install the certificate as a trusted profile on the phone.

## Logs

The agent logs one JSON line per conversation with the message `conversation_summary`. Transcript
text is never logged. Find the log group, then pull the summaries:

```bash
aws logs describe-log-groups --log-group-name-prefix /aws/bedrock-agentcore/runtimes/ --query 'logGroups[].logGroupName'
```

```bash
aws logs filter-log-events --log-group-name <group> --filter-pattern '{ $.message = "conversation_summary" }' --query 'events[].message' > summaries-from-logs.json
```

## Cost and latency report

Take the prices per million tokens for each Nova Sonic model from the Amazon Bedrock pricing page,
and the AgentCore Runtime cost for the test period from Cost Explorer (filter on the stack's
`Project: chat-widget` tag once cost allocation tags are active, or on the service).

```bash
uv run tools/report.py summaries.jsonl --input-speech <usd> --output-speech <usd> --input-text <usd> --output-text <usd> --runtime-cost <usd>
```

The report prints a markdown table per model: minutes, token cost per minute, the share of input
that was text (the system prompt), runtime cost per minute, and audible reply latency median and
p90. Paste it into the go/no-go section on the design page.

## What each design question needs

| Design question | How to answer it |
|---|---|
| Nova Sonic prices and real cost per minute, including the prompt | Pricing page plus `tools/report.py`. Repeat with the portfolio knowledge added as a `SYSTEM_PROMPT` environment variable on the runtime in `infra/lib/voice-spike-stack.ts`, to see its effect on text input. |
| Does Nova Sonic report usage during the stream | `usageEvents` in each summary: count and the interval between events. |
| Presigned URL expiry, session ID, session and idle limits | `serve.py --expires` with 1, 60 and 300; check that an expired URL is refused. The session ID is a query parameter (see `serve.py`). The runtime's idle timeout is 120 s and maximum lifetime 900 s in `infra/lib/voice-spike-stack.ts`. |
| Maximum connection length; does a 10-minute conversation fit | Deploy with `-c maxConversationSeconds=600`, talk past 8 minutes, and record `endReason` and `durationSeconds`. `max_duration` means the cap ended it; `model_error` or `model_stream_ended` means the model did. |
| Strands Agents for bidirectional audio | Not used: the agent calls Bedrock's bidirectional stream through `aws-sdk-bedrock-runtime`. Record why on the design page. |
| Guardrails on speech-to-speech | The agent calls `ApplyGuardrail` on each final user transcript. `guardrail` in the summary gives interventions and latency. Guardrail charges appear in Cost Explorer. |
| AgentCore support in CDK | Answered: `aws-cdk-lib` has the stable L1 `CfnRuntime` (see `infra/`). |
| iOS Safari capture and playback | Run a conversation from an iPhone as above, in both audio modes. |

## Clean up

```bash
cd infra && AWS_PROFILE=<profile> npx cdk destroy
```

The image asset stays in the CDK bootstrap repository; delete it there if you want it gone.
