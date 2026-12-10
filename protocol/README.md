# Conversation protocol

The WebSocket messages between the widget frame and the voice agent. [`conversation.schema.json`](conversation.schema.json) is the contract: `$defs/clientMessage` for messages from the widget, `$defs/serverMessage` for messages from the agent. [`examples.json`](examples.json) holds valid and invalid examples that both the widget and agent test suites check against the schema.

Every message is a JSON text frame. Binary frames are not used; a binary frame is treated as a bad request.

## Conversation

```
widget                                   agent
  | -- start {protocolVersion: 1} ------> |
  | <------------- ready {maxDurationSeconds}
  | -- audio (16 kHz) ------------------> |   repeated while the microphone is on
  | <------- transcript {role: user} ---- |
  | <-- transcript {role: assistant} ---- |   provisional (final: false), then final
  | <------------------ audio (24 kHz) -- |
  | <------------------- interrupted ---- |   the visitor spoke over the agent
  | <------------------ limit_reached --- |   a usage limit refused the next charge
  | -- end -----------------------------> |   the visitor ended the conversation
  | <------------------- end {reason} --- |
  |                                close 1000
```

- The widget sends `start` first. Anything else first is a bad request.
- `ready` means the agent is listening. The widget sends audio only after `ready`.
- Transcripts with `final: false` are provisional and are replaced by the next transcript for the same role.
- On `interrupted`, the widget discards agent audio it has not played yet.
- After `limit_reached`, the agent finishes its current reply and then sends `end` with reason `limit_reached`.
- `end` reasons: `visitor_ended`, `idle` (silence for the agent's idle time), `max_duration`, `limit_reached`, `service_paused` (the kill switch was turned on).

## Audio

| Direction | Format | Per message |
|---|---|---|
| Widget to agent | 16-bit little-endian PCM, mono, 16 kHz, base64 | At most 5464 base64 characters (4096 bytes, 128 ms) |
| Agent to widget | 16-bit little-endian PCM, mono, 24 kHz, base64 | At most 65536 base64 characters (49152 bytes, about 1 s) |

## Errors and close codes

The agent sends `error` and then closes the socket. `message` is a sentence the widget may show; it never contains internal details.

| Error code | Meaning | Close code |
|---|---|---|
| `bad_request` | The widget sent a message the schema does not allow, or sent it at the wrong time | 1008 |
| `session_unavailable` | The session URL was already used, or the session is not reserved | 1008 |
| `model_unavailable` | The speech model could not be reached | 1011 |
| `content_blocked` | The content filter stopped the conversation because of what the visitor said | 1008 |
| `internal` | Anything else | 1011 |

A conversation that ends normally closes with 1000 after `end`.

## Changing the protocol

- Adding an optional field or a new message the other side may ignore is compatible: update the schema, the examples, and both sides in one pull request.
- Anything else is a new protocol version: `start.protocolVersion` lets the agent refuse a widget it does not understand.
- The widget's types in `widget/src/protocol/messages.ts` and the agent's builders in `agent/src/chat_agent/protocol.py` are written by hand. The contract tests catch a builder that drifts from the schema, but a type that drifts compiles; review them with every schema change.

## Mock agent

`widget/mock-agent/` speaks this protocol with no AWS access. It answers each turn with a fixed transcript and a tone, or with a recorded WAV file (16-bit PCM, mono, 24 kHz):

```bash
cd widget && npm run mock-agent -- --port 8081 --reply-audio path/to/reply.wav
```

Connect to `ws://127.0.0.1:8081/ws`. Add `?scenario=<name>` to choose behavior:

| Scenario | Behavior |
|---|---|
| `reply` (default) | Replies after each pause of 0.6 s following speech; reports interruptions; ends after 60 s of silence |
| `limit_reached` | Replies once, then sends `limit_reached` for `visitor_window` and ends |
| `model_unavailable` | Answers `start` with the `model_unavailable` error |
| `session_unavailable` | Answers `start` with the `session_unavailable` error |

Tests start it in-process with `startMockAgent` from `widget/mock-agent/server.ts`.

## Voices

[`voices.json`](voices.json) lists the voices a visitor may choose, grouped by language, and the default. The widget's voice picker reads it at build time, and the infra app passes its voice IDs to the Session API and the agent. The frame sends the choice as `voice` in `POST /api/session`, which refuses a voice not in the list and saves it on the session record; the agent speaks with it from `promptStart`. Adding a voice means adding it here and deploying. Synthesis fails for a voice whose language the guardrail does not filter: its Classic tier covers English, French and Spanish (`filteredLanguages` in `infra/lib/constructs/voice-agent-runtime.ts`).
