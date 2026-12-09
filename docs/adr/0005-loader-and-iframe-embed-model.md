# 0005: Embed the widget with a loader script and an iframe

## Status

Accepted

## Context

The widget runs on pages it does not control: the portfolio site first, other sites later ([design](https://nathan-a-reed.atlassian.net/wiki/spaces/ENG/pages/4751362)). A host page adds it with one tag:

```html
<script async src="https://chat.nathanreed.dev/v1/loader.js" data-site-key="pk_live_portfolio" data-agent="portfolio-guide"></script>
```

The widget asks for the microphone, holds a session URL that grants a conversation charged to the widget's budget, and must look and work the same whatever the host page's framework, styles, and Content Security Policy. Host pages are not trusted: a script on one must not be able to read the session URL or the conversation.

`docs/standards/security.md` requires `frame-ancestors 'none'` on every page. A widget embedded in other sites' pages cannot follow that rule.

## Decision

The host page loads a small loader script. The loader opens an iframe on the widget's own origin, and the conversation runs entirely inside that iframe.

**Loader** (`widget/src/loader/`):

- Plain TypeScript with no runtime dependencies, built as one classic script, under 5 KB gzipped. `npm run check:size` enforces the budget in CI; the loader was 2,868 bytes when this record was written.
- Draws only the launcher button and the panel that holds the frame, in a closed shadow root, so host page scripts and styles cannot reach in. It styles them with a constructed stylesheet, because a host page's CSP may forbid `<style>` elements.
- Creates the iframe on the first click, so a page whose visitors never open the widget loads nothing more.
- Passes the host page's origin, the site key, and the agent to the frame as query parameters on the frame's URL, and gives the iframe `allow="microphone"`.

**Loader and frame messages** (`widget/src/embed/embed-messages.ts`):

- Messages carry visibility and size only: the frame reports `ready`, `resize`, and `close`; the loader reports `opened` and `closed`. Nothing from the conversation crosses to the host page.
- Each side accepts a message only from the other's window and origin, and posts only to the other's origin. The loader waits for `ready` before posting, because until then the frame's window is still `about:blank`.
- Closing the panel ends the conversation, so the microphone is never live behind a hidden panel.

**Frame** (`widget/src/frame/`, [ADR 0002](0002-widget-frame-with-react-and-vite.md)):

- Runs the conversation UI, audio, and every call to the backend. It calls the Session API at `/api/session` on its own origin, so session URLs never leave the frame and need no CORS.
- Talks only to the host origin named in its URL. A page that names an origin other than its own only stops its own messages from arriving.

**Who may frame it:** responses for the frame send a `frame-ancestors` that lists the allowed origins of the site key in the frame's URL, taken from the site registry (`infra/lib/sites.ts`), instead of `'none'`. An unknown site key gets `'none'`. Every other response keeps `frame-ancestors 'none'`. This is the widget's override of `docs/standards/security.md`, listed in `CLAUDE.md`.

## Alternatives

- **Web Component with Shadow DOM in the host page:** lighter, with no second document to load. But the component shares the host page's JavaScript context, so a host page script could read session URLs and the conversation, and every host page's CSP would have to allow the widget's API and WebSocket hosts.
- **Astro island inside the portfolio site:** fastest to build, but it works only on the portfolio site, and reuse on other sites is a goal.

## Consequences

- The widget gets full CSS and JavaScript isolation, and its CSP is its own, not the host page's.
- Opening the widget costs one extra document load, and the loader and frame need the message contract above, kept in step on both sides.
- A host page has to allow the widget: `script-src` and `frame-src` for the widget origin, and a `Permissions-Policy` that delegates the microphone to it. The portfolio site makes these changes before launch.
- Adding a site means adding a site registry entry and deploying; the Session API's origin check and the frame's `frame-ancestors` come from the same entry.
- `frame-ancestors` and the origin checks stop other sites from embedding the widget in a browser. They do not stop scripts outside a browser, which can send any `Origin`; the bot check and the usage limits handle those.
