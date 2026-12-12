# chat-widget

An embeddable voice chat widget. One script tag on a site opens a conversation with a voice agent; the first agent guides visitors of `nathanreed.dev`.

**Status:** in development. The conversation frame runs locally against a mock agent. Nothing is deployed yet; there is no live link. The design is on the Confluence page [Chat widget design](https://nathan-a-reed.atlassian.net/wiki/spaces/ENG/pages/4751362), and work is tracked in Jira project `CHAT`.

## Standards

Work in this repository follows [CONTRIBUTING.md](CONTRIBUTING.md) and the shared standards in [`docs/standards/`](docs/standards), synced from [engineering-standards](https://github.com/nathan-a-reed/engineering-standards). Shared AWS accounts, deployment roles, and DNS come from [aws-foundation](https://github.com/nathan-a-reed/aws-foundation).

## Architecture

A loader script on the host page opens an iframe on `chat.nathanreed.dev`. The frame asks the Session API for a session, which checks a bot token and charges the usage ledger before returning a short-lived presigned WebSocket URL. The frame then streams audio straight to the agent on Amazon Bedrock AgentCore Runtime, which talks to Amazon Nova Sonic.

```mermaid
flowchart LR
  host["Host page<br/>loader.js"] --> frame["Widget frame<br/>React"]
  frame -- "session request" --> api["Session API<br/>API Gateway + Lambda"]
  api -- "charge budget" --> ledger["Usage ledger<br/>DynamoDB"]
  frame -- "presigned WebSocket" --> agent["Voice agent<br/>AgentCore Runtime"]
  agent <--> sonic["Amazon Nova Sonic"]
  agent -- "meter usage" --> ledger
  agent --> transcripts["Transcripts<br/>DynamoDB, KMS"]
```

| Stack | Contains |
|---|---|
| `ChatWidget-<Stage>-Data` | Ledger and transcript tables, KMS key, config bucket. Retained and termination-protected in prod. |
| `ChatWidget-<Stage>-App` | Widget hosting, Session API, agent runtime, dashboard and alarms, kill switch |

The app stack holds the agent runtime with its image, role and guardrail, the kill switch parameter, and the Session API: an API Gateway HTTP API with a throttled stage in front of the `start_session` Lambda function. It also holds widget hosting: a private bucket behind CloudFront on `chat.nathanreed.dev` (`chat.test.nathanreed.dev` in test), which serves the widget under `/v1/` and routes `/api/*` to the Session API. Host pages load `/v1/loader.js`. A CloudFront Function sets the frame's Content-Security-Policy, with a `frame-ancestors` for the site key in the frame's URL. The dashboard and alarms arrive with their story.

Sites that may embed the widget are listed per environment in `infra/lib/sites.ts`; adding a site means adding an entry there. Site keys name the environment and the site: `pk_test_<site>` in test, `pk_live_<site>` in prod.

```
widget/             Loader script and conversation frame (React, Vite)
widget/mock-agent/  Local agent that speaks the protocol
agent/              AgentCore Runtime container (Python)
functions/          Session API Lambda (Python)
ledger/             Usage ledger items, shared by the Session API and the agent (Python)
protocol/           WebSocket message schema and shared examples
infra/              CDK app
docs/adr/           Architecture decision records
docs/standards/     Synced from engineering-standards
```

## Key decisions

- **Decisions are recorded as ADRs** in [`docs/adr/`](docs/adr), starting with [0001](docs/adr/0001-record-architecture-decisions.md). The design page lists the records the MVP still needs.
- **Host pages embed the widget with a loader script that opens an iframe on the widget's origin** ([ADR 0005](docs/adr/0005-loader-and-iframe-embed-model.md)), so the conversation and session URLs stay out of the host page. The frame's `frame-ancestors` lists each site's allowed origins.
- **The widget frame uses React and Vite** ([ADR 0002](docs/adr/0002-widget-frame-with-react-and-vite.md)); the loader stays plain TypeScript.
- **One JSON Schema is the contract between widget and agent** ([ADR 0003](docs/adr/0003-protocol-schema-validation.md)): Ajv validators compiled at build time in the browser, jsonschema in the agent, and shared examples that both test suites check. See [`protocol/README.md`](protocol/README.md).
- **The agent streams to Nova Sonic with the Bedrock Runtime Smithy SDK and serves AgentCore Runtime through `bedrock-agentcore`** ([ADR 0004](docs/adr/0004-agent-runtime-dependencies.md)). It charges the usage ledger ahead of use, checks the kill switch, and checks visitor transcripts with a guardrail.

## Local development

Prerequisites: Node.js 24 (`.nvmrc`), [uv](https://docs.astral.sh/uv/) (installs Python 3.13 from `agent/.python-version`).

```bash
cd widget && npm ci && npm run dev
```

```bash
cd widget && npm run mock-agent
```

The frame is served at `http://localhost:5173/frame.html` and, in development, talks to the mock agent on `ws://127.0.0.1:8081/ws`, which needs no AWS access. Add `?scenario=<name>` to the frame's URL to try another scenario, such as `frame.html?scenario=limit_reached`; [`protocol/README.md`](protocol/README.md) lists them. To use another agent URL, copy `widget/.env.example` to `widget/.env.local` and change `VITE_AGENT_URL`. Outside development the frame asks the Session API at `/api/session` on its own origin for each conversation.

To try the loader, open `http://127.0.0.1:5173/demo.html`: a stand-in host page that loads the loader from `localhost`, so the page and the frame have different origins, as on a real site. A site embeds the built `dist/loader.js`:

```html
<script async src="https://chat.nathanreed.dev/v1/loader.js"
        data-site-key="pk_live_example" data-agent="portfolio-guide"></script>
```

```bash
cd agent && uv sync --locked
```

```bash
cd functions && uv sync --locked
```

```bash
cd ledger && uv sync --locked
```

The agent needs AWS: Nova Sonic, the ledger table, the kill-switch parameter, and the guardrail, named by the environment variables in `agent/src/chat_agent/config.py`. Its tests use fakes instead. The image builds from the repository root, because it includes the protocol schema and the shared ledger package:

```bash
docker build --platform linux/arm64 -f agent/Dockerfile .
```

```bash
cd infra && npm ci
```

## Testing

Each project runs its checks on its own; CI runs the same commands on every pull request as `CI / Widget`, `CI / Agent`, `CI / Functions`, `CI / Ledger`, and `CI / Infrastructure`.

```bash
cd widget && npm run format:check && npm run lint && npm run typecheck && npm test && npm run build && npm run check:size
```

```bash
cd agent && uv run ruff format --check && uv run ruff check && uv run mypy && uv run pytest
```

```bash
cd functions && uv run ruff format --check && uv run ruff check && uv run mypy && uv run pytest
```

```bash
cd ledger && uv run ruff format --check && uv run ruff check && uv run mypy && uv run pytest
```

```bash
cd infra && npm run format:check && npm run lint && npm run typecheck && npm test
```

```bash
cd infra && TEST_ACCOUNT_ID=444455556666 PROD_ACCOUNT_ID=777788889999 ALARM_EMAIL=alarms@example.com npm run synth
```

Synthesis needs an account ID per environment and an address for alarms; the example values above are enough to check templates and cdk-nag. It packages the widget build, so run `npm run build` in `widget/` first, or set `WIDGET_DIRECTORY` to another build. It also bundles the Lambda functions with uv, which installs their `arm64` wheels without Docker, so uv must be on the PATH. `npm test` skips bundling and uses a small fixture in place of the widget build.

## Deployment

`Deploy test` (`.github/workflows/deploy-test.yml`) deploys both stacks to test on every merge to `main`, through the deployment role from `aws-foundation` over OIDC. It runs on an arm64 runner, so the agent image builds natively for AgentCore Runtime. It needs the variables `AWS_ACCOUNT_ID` and `AWS_DEPLOY_ROLE_ARN` and the secret `ALARM_EMAIL` in the `test` GitHub environment; the address is a secret only so that Actions logs mask it. Alarms go to an SNS topic the app stack owns, with `ALARM_EMAIL` subscribed; AWS emails that address once to confirm the subscription, and nothing is delivered until it is confirmed.

After the deploy, `scripts/smoke-test.sh` checks the loader, the frame's `frame-ancestors` for a known and an unknown site key, `X-Robots-Tag`, and that the Session API refuses a foreign origin. It starts no conversation, so it spends nothing:

```bash
scripts/smoke-test.sh https://chat.test.nathanreed.dev pk_test_portfolio https://test.nathanreed.dev noindex
```

Prod deploys by manual dispatch from `main` arrive with CHAT-19.

## Expected cost

Nothing is deployed, so the scaffold costs nothing. The design caps billed spend at $30 a month, enforced by the usage ledger and a kill switch.

## License

MIT; see [LICENSE](LICENSE).
