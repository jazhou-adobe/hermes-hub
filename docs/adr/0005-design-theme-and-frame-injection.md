---
status: accepted
---

# Designs theme by `prefers-color-scheme`, set through the iframe's `color-scheme`; v1 injects only a storage shim, and only into stored Contents

The viewer's Light/Dark toggle reaches a design by setting `color-scheme: light` or `dark` on its `<iframe>`. The design follows `prefers-color-scheme`, and nothing sets `[data-theme]` or `.dark` on its page. The Hub injects nothing into a design, with one exception: an in-memory `localStorage`/`sessionStorage` shim. It is a byte insert at the start of `<head>` in HTML files served from stored Contents (`/r/<token>/`). Dev-server pages get nothing, so v1 has no HTMLRewriter step. Popups are allowed and escape the sandbox (`allow-popups allow-popups-to-escape-sandbox`, never `allow-top-navigation`). Hermes Hub.app opens them in the default browser.

Measured in Chrome 158 and WebKit 26.5: the iframe's `color-scheme` drives `prefers-color-scheme` inside an opaque sandboxed frame and inside a cross-origin `allow-same-origin` frame, in both directions. A live change fires the media query's `change` event. An explicit value is required, because WebKit reads `normal` as light, so the viewer resolves "System" itself. Storage throws `SecurityError` only in the opaque frame, and a script inserted first in `<head>` still runs under a design's own `<meta>` CSP.

Decided in [How should the Command Center Design Review viewer look and behave?](https://github.com/jazhou-adobe/hermes-hub/issues/54). Evidence: the probes on branch `prototype/design-review-viewer`.

## Considered Options

- **Also inject a theme bridge** that mirrors `prefers-color-scheme` onto `[data-theme]` and `.dark`. Rejected:
  - it overwrites a design's own theme toggle;
  - on dev servers it would bring HTMLRewriter back for one convenience.
- **#53's provisional rule, "honour both `prefers-color-scheme` and `[data-theme]`".** Replaced. Without a bridge, nothing ever sets `[data-theme]`, so the second half asked Agents to support a switch the viewer cannot reach.
- **Inject nothing at all.** Rejected: a stored design that touches `localStorage` would throw and could render blank. Theme persistence is the common case.
- **Inject the shim everywhere.** Rejected: storage already works on the preview port, and doing so would keep HTMLRewriter and its Bun stall in v1.
- **Block popups, or let them open still sandboxed.** Rejected. Blocked links fail silently. A sandboxed popup opens external sites in an opaque origin, which breaks their storage and sign-in. A `/r/` page opened in a new window keeps its CSP sandbox header anyway.

## Consequences

- **The Hub Skill rule is:** *"Theme with `prefers-color-scheme`: the viewer's Light/Dark toggle drives it. Nothing sets `[data-theme]` or `.dark` on your page. Storage is memory-only and resets on every load."* A design themed only by a class ignores the toggle.
- **Pins stay deferred.** When pins return, the overlay brings back injection into dev servers (HTMLRewriter). The shim insert point, at the start of `<head>`, is where the overlay would go.
- **Bun's HTMLRewriter stall** on streamed Next HTML is no longer a v1 risk.
- **The viewer always writes an explicit `color-scheme`** on every design frame, including Board tiles.
- **Popups:** the CSP `sandbox` header on `/r/*` gains `allow-popups allow-popups-to-escape-sandbox`, as do the iframe attributes of both frame kinds. Hermes Hub.app needs a UI delegate that opens new windows in the default browser.
- **Still untested** on a physical iPad and in Hermes Hub.app's WKWebView: the browser-test strategy should cover the theme and popups there.
