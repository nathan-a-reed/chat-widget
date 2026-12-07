# 0002: Build the widget frame with React and Vite

## Status

Accepted

## Context

The widget is a small loader script that opens an iframe on the widget's own origin; the conversation UI runs in that iframe ([design](https://nathan-a-reed.atlassian.net/wiki/spaces/ENG/pages/4751362)). The UI has several conversation states, live captions, and microphone and playback controls, and it will gain a text chat mode later.

`docs/standards/frontend.md` approves React and Vite for the React applications it names. This repository is not among them, so the dependency policy in `docs/standards/engineering.md` asks for a record.

## Decision

- The frame app uses React, React DOM, and Vite, with TypeScript in strict mode and CSS Modules, following the React rules in `docs/standards/frontend.md`.
- Vite compiles JSX itself; no Vite React plugin is added.
- The loader stays plain TypeScript with no runtime dependencies, so the script every host page loads stays under its 5 KB target.

## Alternatives

- **No framework:** the smallest bundle, but the conversation states, captions, and later text chat would need hand-written rendering and state handling, which is the code React already provides and the other applications already use.
- **Preact:** a smaller React-compatible runtime, but it is not on the approved list and would make the widget the only application on it.
- **Astro:** approved, but built for static content; the frame is an interactive application.

## Consequences

- The scaffolded frame is 68 KB compressed, almost all of it React and React DOM, inside the 150 KB first-load budget in `docs/standards/frontend.md`. The loader is unaffected.
- Components, testing, and accessibility rules match the other React applications, and components can move to the shared design system package when it exists.
- The approved list in `engineering-standards` should name `chat-widget` for `react`, `react-dom`, and `vite`.
