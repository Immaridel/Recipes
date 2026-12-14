# Install-Detection Proposal

**Status:** proposal, not implemented. Written 2026-12-14.
**Problem:** the Shopping List page shows "Click here to install Tampermonkey" to
users who already have Tampermonkey (and the grocery script) installed, because a
plain web page has no way to detect them.

## Why detection fails today

The page can only observe its own origin:

- Browsers expose **no API** for "is extension X installed". Extension code runs
  in a sandbox; pages cannot see it, probe it, or ask for it.
- The only signal we have is the **userscript beacon**: when the script runs on
  the recipe site it writes `recipes-sl-beacon.v1` into localStorage. No beacon
  → we assume something is missing. But "no beacon" covers three very different
  situations: extension missing, script missing, script installed but not yet
  started (it runs at `document-idle`, so there is a race on every page load).
- `window.navigator` tricks (probing `chrome-extension://` URLs, custom
  protocols, `permissions.query`) are blocked or unreliable across browsers.

Current mitigations already shipped (v1.1.17): 3-second grace period before the
button can appear, beacon version check, and a two-state button (extension vs
script). The grace period removes the flash for fully set-up users; it cannot
tell "extension installed, script not" from "nothing installed".

## Options

### A. Status quo (shipped, zero cost)

Grace period + beacon + honest two-state copy. Accept that some correctly-configured
users briefly see the button, and that one button serves two causes.

### B. Companion browser extension (recommended)

Replace Tampermonkey with a small MV3 extension, "Recipe Site Companion":

- **Recipe-site content script** writes the beacon at `document_start` (no race —
  the beacon exists before the page renders its first install check) and keeps the
  Grocery List sync.
- **Store-site content scripts** (18 hosts) do the cart matching natively — no
  Tampermonkey layer at all.
- Install detection becomes exact: beacon present at current version → everything
  works, button hidden. No beacon after grace → one button → Chrome Web Store
  listing (one click, no Tampermonkey step).
- Cost: one-time $5 Chrome Web Store developer registration + store review
  (days, not weeks); Firefox/Edge ports are cheap afterwards. Maintenance: one
  codebase instead of the userscript + Tampermonkey dependency.
- Hosting: **unchanged** — the site stays a static S3 bundle. The extension is
  distributed by the browser stores, not by us.

### C. Backend handshake (server-assisted detection)

A tiny API the extension calls ("I am installed, version N") so the page can
query presence server-side. Useful only if we later need cross-device state
(shared lists, sync). Requires a server (Lambda/API Gateway in front of S3, or
move off static hosting entirely) and still requires option B's extension.
Not worth it for detection alone.

### D. PWA / service worker

Rejected: service workers cannot see extensions either, and PWAs do not help
detection or the Tampermonkey flow.

## Recommendation

Ship **B** when convenient; **A** is acceptable in the meantime. B removes the
Tampermonkey dependency entirely, makes the beacon race impossible, and reduces
the install story to "one button, one store page" — which is what the
non-technical audience needs.
