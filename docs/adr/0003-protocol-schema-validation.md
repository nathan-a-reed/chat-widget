# 0003: Validate protocol messages with Ajv and jsonschema

## Status

Accepted

## Context

The widget and the agent exchange JSON messages over a WebSocket. The design keeps their contract in one JSON Schema, `protocol/conversation.schema.json`, and tests both sides against it. Each side also receives input it must not trust: the agent receives messages from any browser that holds a session URL, and the widget receives messages that drive what it plays and shows. `docs/standards/engineering.md` asks for input to be validated at boundaries with schemas.

No JSON Schema validator is on the approved lists in `docs/standards/python.md` or `docs/standards/frontend.md`.

The widget frame's Content Security Policy does not allow `unsafe-eval`, so a validator that compiles schemas into functions at runtime cannot run in the browser.

## Decision

- **Widget:** [Ajv](https://ajv.js.org) 8, MIT. A Vite plugin (`widget/protocol-validators.ts`) uses Ajv's standalone mode to compile the schema into plain validator functions at build time. The browser bundle contains only that generated code and Ajv's small runtime helpers, about 6 KB compressed together with the message codec. The mock agent, which runs in Node, compiles the schema with Ajv at runtime.
- **Agent:** [jsonschema](https://python-jsonschema.readthedocs.io) 4, MIT, validates each message from the widget against the same schema file. `types-jsonschema` is added as a development dependency for mypy.
- **Mock agent:** [ws](https://github.com/websockets/ws) 8, MIT, as a widget development dependency. Node has a WebSocket client but no server, and `ws` has no dependencies of its own.
- The schema file stays the single source. Types on each side are written by hand and checked by contract tests that run the shared examples in `protocol/examples.json` through both validators.

## Alternatives

- **Hand-written validation on each side:** no dependencies, but two copies of every rule that can drift from the schema and from each other, which is what the schema exists to prevent.
- **Zod in the widget and Pydantic in the agent:** Pydantic is approved, but both would restate the schema in code, giving three definitions instead of one. Generating them from the schema adds a code generator instead.
- **fastjsonschema in the agent:** no dependencies, but it supports drafts only up to 7, not the 2020-12 draft the schema uses.
- **Ajv's runtime compiler in the browser:** simpler, but it needs `unsafe-eval` in the CSP.

## Consequences

- One schema change updates validation on both sides; the examples catch a builder or parser that disagrees with it.
- `jsonschema` brings four transitive packages: `attrs`, `jsonschema-specifications`, `referencing`, and `rpds-py`. `rpds-py` is a compiled extension, so the agent image must install an `arm64` wheel; it publishes them.
- `ajv` brings four small transitive packages at build time (`fast-deep-equal`, `fast-uri`, `json-schema-traverse`, `require-from-string`); only Ajv's runtime helpers reach the browser bundle.
- The Vite plugin works around one gap in Ajv's ESM standalone output, which still loads its string-length helper with `require()`; the plugin replaces that call with an import.
- Security history, from the GitHub Advisory Database on 2026-12-07:
  - **ajv:** GHSA-v88g-cgmw-v5xw (prototype pollution, fixed in 6.12.3) and GHSA-2g4f-4pwh-qvx6 (ReDoS with the `$data` option, fixed in 8.18.0). The pinned 8.20.0 is not affected, and the widget does not use `$data`.
  - **ws:** the most recent advisory found is GHSA-37g9-w4hg-h9qr (memory exhaustion through automatic pong responses, fixed in 8.23.0), and the pinned 8.23.1 is not affected. Older advisories were not all reviewed. `ws` runs only in local development and tests.
  - **jsonschema:** no advisory for the package was found by a keyword search.
- All three are maintained, with releases in 2026, and Dependabot keeps them current.
- The approved lists in `engineering-standards` should add `ajv` (and `ws` as a development tool) to `frontend.md` and `jsonschema` to `python.md` if another repository needs them.
