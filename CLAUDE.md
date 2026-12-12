# CLAUDE.md: Chat widget / chat-widget

## Project

An embeddable voice chat widget: one script tag on a site opens a conversation with a voice agent on Amazon Bedrock AgentCore Runtime. The first agent guides visitors of `nathanreed.dev`.

| | |
|---|---|
| Jira project | `CHAT`: https://nathan-a-reed.atlassian.net/browse/CHAT |
| Confluence space | `ENG` (Engineering): https://nathan-a-reed.atlassian.net/wiki/spaces/ENG |
| Default branch | `main` |
| Related repos | `aws-foundation` (accounts, deployment roles, DNS), `engineering-standards` (source of `docs/standards/`), `portfolio-site` (first host site, design tokens) |

## Standards

@CONTRIBUTING.md
@docs/standards/agent-workflow.md
@docs/standards/engineering.md
@docs/standards/security.md
@docs/standards/aws.md
@docs/standards/python.md
@docs/standards/frontend.md

## Jira workflow

| Status | Transition to reach it |
|---|---|
| To Do | To Do |
| In Progress | In Progress |
| Done | Done |

The project has no In Review status; tickets stay In Progress until their final pull request merges.

Issue types: Epic, Story, Task, Bug, Subtask

## Tech stack

- Widget: React 19 and Vite 8 with TypeScript in strict mode ([ADR 0002](docs/adr/0002-widget-frame-with-react-and-vite.md)); Node.js 24
- Agent: Python 3.13 container on AgentCore Runtime, managed with uv; Nova Sonic through `aws-sdk-bedrock-runtime`, served by `bedrock-agentcore` ([ADR 0004](docs/adr/0004-agent-runtime-dependencies.md))
- Infrastructure: AWS CDK in TypeScript, strict mode, with cdk-nag
- Quality: ESLint (`typescript-eslint` strict type-checked, `jsx-a11y` strict), Prettier, Ruff, mypy strict
- Testing: Vitest, pytest, CDK assertions
- CI/CD: GitHub Actions. CI on pull requests; `Deploy test` on push to `main` through OIDC, then `scripts/smoke-test.sh`. Prod deploys arrive with CHAT-19.

## Commands

Each project installs and runs on its own. Format, lint, type check, and tests must pass before every commit.

| Command | Does |
|---|---|
| `cd widget && npm ci` | Install the widget |
| `cd widget && npm run dev` | Dev server; the frame is at `http://localhost:5173/frame.html` and talks to the mock agent (`?scenario=<name>` picks a scenario); `http://127.0.0.1:5173/demo.html` is a cross-origin host page with the loader |
| `cd widget && npm run format:check && npm run lint && npm run typecheck` | Prettier, ESLint, TypeScript |
| `cd widget && npm test` | Vitest |
| `cd widget && npm run build` | Production build into `widget/dist/`: the frame, and `loader.js` from a second Vite config (`vite.loader.config.ts`) |
| `cd widget && npm run check:size` | Fails if `dist/loader.js` is over 5 KB gzipped; run after the build |
| `cd widget && npm run mock-agent` | Mock agent on `ws://127.0.0.1:8081/ws`; see `protocol/README.md` for options and scenarios |
| `cd agent && uv sync --locked` | Install the agent and its development tools |
| `cd agent && uv run ruff format --check && uv run ruff check && uv run mypy` | Format, lint, type check |
| `cd agent && uv run pytest` | Agent tests |
| `cd functions && uv sync --locked` | Install the Lambda functions and their development tools |
| `cd functions && uv run ruff format --check && uv run ruff check && uv run mypy && uv run pytest` | Format, lint, type check, and test the functions |
| `cd ledger && uv sync --locked` | Install the shared ledger package and its development tools |
| `cd ledger && uv run ruff format --check && uv run ruff check && uv run mypy && uv run pytest` | Format, lint, type check, and test the ledger package |
| `cd infra && npm ci` | Install the CDK app |
| `cd infra && npm run format:check && npm run lint && npm run typecheck` | Prettier, ESLint, TypeScript |
| `cd infra && npm test` | CDK assertion tests and cdk-nag |
| `cd infra && npm run synth` | `cdk synth` of every stage; needs `TEST_ACCOUNT_ID` or `PROD_ACCOUNT_ID`, `ALARM_EMAIL`, a built `widget/dist` (or `WIDGET_DIRECTORY`), and uv to bundle the functions |
| `scripts/smoke-test.sh <widget origin> <site key> <site origin> [noindex]` | Post-deploy checks of a deployed widget; starts no conversation |

## Architecture

The design lives on the Confluence page [Chat widget design](https://nathan-a-reed.atlassian.net/wiki/spaces/ENG/pages/4751362). Update it when a decision changes.

```
widget/             Loader script and conversation frame (React, Vite)
widget/src/loader/  Loader script for host pages: launcher button and the frame's iframe
widget/src/embed/   postMessage contract between the loader and the frame
widget/src/frame/   Frame entry, layout, and its side of the host connection
widget/src/features/conversation/  Conversation states, session, audio worklets, UI
widget/src/styles/  Design tokens and base styles copied from portfolio-site
widget/src/i18n/    Every string the frame and the loader show, by locale
widget/mock-agent/  Local agent that speaks the protocol, for development and tests
agent/              AgentCore Runtime container (Python)
functions/          Session API Lambda (Python): start_session handler, service, adapters
ledger/             Usage ledger items and requests (Python), shared by functions/ and agent/
agent/src/chat_agent/  main (app and adapters), conversation (session lifecycle), translator, model_stream, meter, ledger, controls, config
protocol/           JSON Schema for the WebSocket messages, shared examples, protocol notes
infra/              CDK app: bin/app.ts, lib/config.ts, lib/stages, lib/stacks, lib/constructs, test
docs/adr/           Architecture decision records
```

Still to come, in the stories that need them: `config/` (agent definitions, prompts) and `tools/` (transcript CLI).

Rules:

- Shared AWS resources come from `aws-foundation` through the SSM contract in `docs/standards/aws.md`. Do not create or change them here.
- Two stacks per environment: `ChatWidget-<Stage>-Data` (stateful, retained and termination-protected in prod) and `ChatWidget-<Stage>-App` (stateless).
- The agent is a container, not a Lambda function, so it is its own Python project rather than part of `functions/`.
- Tokens and session URLs never leave the frame; the loader only opens it and passes size and open state over `postMessage`.
- `protocol/conversation.schema.json` is the contract between widget and agent ([ADR 0003](docs/adr/0003-protocol-schema-validation.md)). Change the schema, `protocol/examples.json`, `widget/src/protocol/messages.ts`, and `agent/src/chat_agent/protocol.py` together.
- The browser validates messages only with code generated at build time by `widget/protocol-validators.ts`; never compile schemas at runtime in the frame, since the CSP forbids `unsafe-eval`.
- The agent reads the schema from `protocol/` beside `agent/`, so its container image must keep that layout. `agent/Dockerfile` builds from the repository root, and the root `.dockerignore` lists the only files it copies.
- Sites that may use the widget are listed per environment in `infra/lib/sites.ts` and passed to the Session API as `SITES` and to the frame's CloudFront Function (`infra/lib/functions/frame-response.js`) as its `frame-ancestors` lookup. Keys are `pk_test_<site>` and `pk_live_<site>`.
- The widget is served under `/v1/`: `widgetPathPrefix` in `infra/lib/constructs/widget-hosting.ts` and `base` in `widget/vite.config.ts` must match. The frame's CSP is set by its CloudFront Function, not a response headers policy; a new host the frame connects to goes in `framePolicy` there.
- Lambda functions are bundled by `infra/lib/constructs/python-function-code.ts` with uv, not Docker or the alpha Python construct. A uv project a function depends on by path, such as `ledger/`, must be passed to it as a local package, or bundling fails. Tests skip bundling.
- The Session API (`POST /api/session`) is called by the frame from the widget's own origin, so it checks the `Origin` header against the widget origin and the body's `hostOrigin` against the site's allowed origins. `functions/src/start_session/handler.py` documents the request and responses; `widget/src/frame/session-url.ts` is the other side. Change them together.
- The Session API and the agent build every ledger request with the `usage_ledger` package in `ledger/`, a path dependency of both, and run it with their own DynamoDB client. A change to the ledger's items goes there, not into either adapter.
- `conversation.py` depends only on protocols (`ModelStream`, `Ledger`, `KillSwitch`, `ContentFilter`, `Clock`); AWS clients are built in `main.py`. Tests replace them with the fakes in `agent/tests/fakes.py`.
- AgentCore uses L1 constructs (`CfnRuntime`) wrapped in `VoiceAgentRuntime`, not the alpha module. The image builds from the repository root with `agent/Dockerfile`; a file the image needs must also be listed in the root `.dockerignore`, which CDK applies when it copies the build context. The image includes `ledger/` for the shared package.
- The kill switch is a Parameter Store parameter in the app stack; any value other than `on` leaves the widget running.
- The agent claims the session record the Session API reserves (`session#<runtime session id>`, status `reserved`), charges the ledger in chunks ahead of use, and refunds the unused part when the conversation ends. The kill switch and the guardrail fail open; a failed ledger charge ends the conversation.
- `ConversationSession` creates the conversation's audio synchronously in the Start click, before any `await`, because iOS only starts audio created during a user gesture. Keep it that way.
- Audio worklets are separate files loaded by URL: the build never inlines them as `data:` URLs, which the CSP blocks.
- `widget/src/styles/tokens/` and `base/` are unchanged copies from `portfolio-site`; change them there and copy again until CHAT-27 extracts a shared package.
- UI strings live in `widget/src/i18n/messages.ts` (frame) and `loader-messages.ts` (loader), never inline in components.
- The loader runs on other people's pages: plain TypeScript with no runtime dependencies, built as one classic script, under 5 KB gzipped (`npm run check:size` in CI). It draws into a closed shadow root and styles it with a constructed stylesheet, since host CSPs may forbid inline styles.
- The loader and frame exchange only the messages in `widget/src/embed/embed-messages.ts`, each side checking the other's origin and window. The frame learns the host origin from its `host` query parameter; the per-site `frame-ancestors` from the site registry is what stops other sites from framing it ([ADR 0005](docs/adr/0005-loader-and-iframe-embed-model.md)).
- The mock agent is in `widget/` rather than `tools/` because it is TypeScript that reuses the widget's protocol code and only the widget's tests use it.

## Conventions

- Commit scopes: `widget`, `agent`, `functions`, `ledger`, `protocol`, `infra`, `ci`, `docs`
- Follow these examples: `infra/lib/config.ts` for typed configuration, `infra/test/chat-widget-app.test.ts` for stack assertions, `widget/mock-agent/server.test.ts` for tests against the mock agent, `widget/src/features/conversation/Conversation.test.tsx` for component tests
- Avoid: `fromLookup` methods, hardcoded physical names, alpha CDK modules, logging transcript text

## Testing

- Location and naming: `widget/src/**/*.test.ts(x)`, `widget/mock-agent/*.test.ts`, `agent/tests/**/test_*.py`, `functions/tests/test_*.py` (events in `functions/tests/fixtures/events/`), `ledger/tests/test_*.py`, `infra/test/**/*.test.ts`
- Contract: both sides run every example in `protocol/examples.json` through their validator; widget tests that need an agent start `startMockAgent` in-process on port 0
- Widget tests run in Node; component tests opt into jsdom with `// @vitest-environment jsdom` and use the `ws` client, since jsdom's WebSocket fails under Vitest. `FakeAudio` stands in for the browser audio
- Requirements: as defined in `docs/standards/engineering.md` and `docs/standards/frontend.md`
- External services: no test calls AWS or Nova Sonic; the agent is tested through fakes at the model stream boundary
- Known flaky tests: None.

## Configuration and secrets

- `widget/.env.example` documents local variables: `VITE_AGENT_URL`, the agent `npm run dev` talks to. Copy it to `widget/.env.local`. Never commit `.env` files.
- Synthesis reads `TEST_ACCOUNT_ID`, `PROD_ACCOUNT_ID` and `ALARM_EMAIL`. CI uses example values; deploys read `ALARM_EMAIL` from a GitHub environment secret.
- The agent reads its configuration from environment variables set by the app stack (`infra/lib/constructs/voice-agent-runtime.ts`); `agent/src/chat_agent/config.py` lists them and their defaults. None are secrets. Caps, the model, and prices are in `infra/lib/config.ts`; the prices are placeholders until CHAT-18.

## Pull requests

- Required CI checks: `PR hygiene / PR hygiene`, `CI / Widget`, `CI / Agent`, `CI / Functions`, `CI / Ledger`, `CI / Infrastructure`
- Merge strategy: squash merge

## Confluence page map

When asked for a Confluence update, these are the pages to change:

| Change | Page |
|---|---|
| Architecture, limits, or any design decision | Chat widget design: https://nathan-a-reed.atlassian.net/wiki/spaces/ENG/pages/4751362 |

## Restrictions and known issues

- Do not edit `docs/standards/` here. Change `engineering-standards`, then sync.
- `eslint-plugin-jsx-a11y` declares ESLint 9 as its peer; an npm `overrides` entry in `widget/package.json` lets it install with ESLint 10. Remove the override once `jsx-a11y` supports ESLint 10.

## Overrides of standards

- `docs/standards/security.md` says every CSP sets `frame-ancestors 'none'`. The widget frame must be embedded in host pages, so its responses list the allowed origins of the site key in the frame's URL, from `infra/lib/sites.ts`, and `'none'` for an unknown key. Every other response keeps `'none'` ([ADR 0005](docs/adr/0005-loader-and-iframe-embed-model.md)).
