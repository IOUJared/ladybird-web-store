# Ladybird Web Store — plan

Goal (user's words, paraphrased): a "Chromium Web Store"-style add-on for **Ladybird** so the user can open
**addons.mozilla.org (AMO)** in Ladybird and install Firefox add-ons **from that same site**, with a conversion
layer for Firefox (MV2) add-ons.

## Facts established by the lead (2026-12-20)

- Installed browser: `ladybird-bin` 2026.51.1 (`/usr/bin/ladybird`). UA:
  `Mozilla/5.0 (X11; Linux x86_64) Ladybird/2026.51.1 AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36`.
- Ladybird **already implements a WebExtension runtime** (Firefox-style, `browser.*`, MV2 and MV3 paths), verifies
  **Mozilla AMO signatures** on packed `.xpi` files, has `about:extensions` with "Install from file", and an
  "Allow unsigned extensions" switch in Advanced settings. Source: upstream `Libraries/LibWebView/Rust/src/web_extensions/`
  (sparse clone at `/tmp/opencode/lb-src`, commit 3ea088a7, 2026-12-21).
- What Ladybird **lacks**: any way for a web page or extension to start an install. Installs only start from the
  Qt "Install from file" dialog / `about:extensions` (`installFromFile` → `Application::choose_extension_to_install`)
  and `--load-extension` at browser start (temporary, ignored if a browser is already running).
- `ladybird --headless=text --temporary-profile --load-extension <dir> <url>` works: content scripts run and the page
  text is printed to stdout. This is our end-to-end test harness.
- AMO in Ladybird renders "Download Firefox and get the extension" plus a "Download file" link instead of
  "Add to Firefox"; console logs "No addon manager". AMO API v5
  `GET https://addons.mozilla.org/api/v5/addons/addon/<slug|guid|id>/` returns `guid`, `type`,
  `current_version.file.{url,hash("sha256:..."),size}`; the file URL is
  `https://addons.mozilla.org/firefox/downloads/file/<id>/<name>.xpi`, served 200 as `application/x-xpinstall`.

## Architecture

Two deliverables in this repo:

1. **`extension/` — the Ladybird Web Store add-on** (MV2 WebExtension; works on stock Ladybird today).
   - Content script on `https://addons.mozilla.org/*`: replaces the "Download Firefox…" CTA with an
     **Add to Ladybird** button on add-on detail pages (and, if feasible, on listing cards), copes with AMO's
     React SPA navigation, and hides "you need Firefox" nags. Never spoofs the UA.
   - Background script: resolves the add-on through the AMO API, refuses non-`extension` types it cannot support
     (themes, dictionaries, language packs) with a clear reason, downloads the XPI, checks the sha256 against the API,
     reads `manifest.json` from the zip, and runs the **compatibility analyzer** (conversion layer, below).
   - Install strategy, feature-detected:
     1. `browser.management.install({url, hash})` exists (Ladybird with our patch) → one click, native Ladybird
        install prompt, signature checks intact.
     2. Stock Ladybird → save the signed XPI with `downloads.download` and walk the user through
        `about:extensions` → **Install from file** (open it if the runtime allows), as few clicks as possible.
   - Popup: installed extensions (`management.getAll`) with AMO update checks, links to AMO and `about:extensions`.
2. **Upstream Ladybird patch** (kept locally in `ladybird-patch/`, proposed to Ladybird separately) adding `browser.management.install({url, hash})` (Firefox API
   shape, extended to signed extensions, not only themes) that downloads the package, checks the hash, and calls the
   existing `Application::begin_extension_install` so the native prompt and signature policy decide.

### Conversion layer (`extension/src/lib/`)

- `analyze(manifest, fileList, sources)` → report: manifest version, permissions/APIs used vs the
  Ladybird support table (`docs/research/ladybird-api-support.json`), manifest keys Ladybird ignores or rejects,
  Firefox-only features (themes, `experiment_apis`, `protocol_handlers`, …), verdict `works | partial | unsupported`.
- `convert(xpiBytes)` (opt-in, shown only when the analyzer finds gaps): unsigned repackage that removes
  `META-INF/` signatures, injects `ladybird-compat.js` (stubs for missing APIs so `browser.x.y` calls fail softly,
  `chrome` alias) first in background scripts, content scripts and extension HTML pages, and drops manifest keys
  Ladybird rejects. Installing it needs "Allow unsigned extensions"; the UI must say so plainly. Default is always the
  original signed package.

### Security rules

- Background accepts only typed messages from its own content script/popup; validates slugs/GUIDs; builds API URLs
  from a fixed base; only downloads from `https://addons.mozilla.org/` or `https://addons.cdn.mozilla.net/` after
  redirects; verifies sha256; caps download size (e.g. 200 MB); no `eval`, no `innerHTML` with remote data.
- Nothing is installed without the user's click and the browser's own prompt.

## Layout and tooling

```
extension/manifest.json, extension/src/{background,content,lib,popup}/…, extension/icons/
test/          node --test unit tests (zero runtime deps; Node 26)
test/fixtures/ AMO HTML/API fixtures captured by research
scripts/build.mjs   → dist/ladybird-web-store.xpi (+ unpacked dist/extension/)
scripts/e2e.mjs     → headless Ladybird smoke test against fixtures and live AMO
```

npm with a committed lockfile; prefer zero dependencies (Node's built-in zlib/test runner).

## Phases

1. Research wave (parallel): R1 Ladybird API support table, R2 AMO DOM/API + fixtures, R3 Ladybird runtime probe.
   P1 (long-running, parallel): Ladybird patch + build.
2. Gauntlet on `extension/` (4 builders + judge + attacker, Muse Ember 1.1 xhigh), lead verifies each winner.
3. Integrate winner into repo root, wire patch-detection, final verification, docs.
