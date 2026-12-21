# Build spec — Ladybird Web Store extension (gauntlet builders read this)

Read `docs/PLAN.md`, `AGENTS.md` and every file in `docs/research/` first. Research files are facts measured on the
installed Ladybird 2026.51.1 and live AMO; where they conflict with this spec, the research wins and you say so in
your NOTES.md.

## Research-driven corrections (lead, after R1–R3 — these override the text below)

- `downloads.download` **rejects subdirectories** ("Directories are not supported"): save flat, e.g.
  `ladybird-web-store-<slug>-<version>.xpi`.
- `tabs.create`/`windows.create`/`tabs.update` to `about:extensions` are **blocked**: the stock path cannot open it.
  Show an in-page step-by-step panel ("Open a new tab, type about:extensions, click Install from file, pick
  <filename> in Downloads") with a copy button for `about:extensions` (try `navigator.clipboard.writeText` from the
  content script on the user's click; fall back to selecting the text).
- `browser.management.install` is `undefined` on stock 2026.51.1 → stock path is the default today; keep the
  patched path behind the feature test.
- Content scripts are isolated worlds; their `console.log` is invisible headless. Background `console.*` reaches
  stderr. Register background listeners synchronously at top level.
- `--headless=text` dumps text and exits at page load, before async work finishes. For e2e use
  `--headless=screenshot --screenshot-delay 15 --screenshot-path <tmp>.png` (keeps the browser alive) and have the
  content script report its rendered state to the background, which logs `LWS-E2E <json>` — **only** in an e2e build
  flavor (`node scripts/build.mjs --e2e` → `dist/e2e/`, a constant flipped at build time); the release build must not
  contain the reporter. The shared helper is `scripts/lib/ladybird-headless.mjs` (extend it with a mode option in
  your copy if needed).
- AMO detail CTA hooks: `.GetFirefoxButton-button` and `.InstallButtonWrapper-download-link`
  (`/firefox/downloads/file/<id>/<name>.xpi`) inside `.Addon[data-site-identifier]` under `#react-view`; no `<main>`.
  Listing cards have no install button (anchor `a.SearchResult-link`). `.GetFirefoxBanner` only on listing pages.
  Routing is `pushState`/`popstate` — watch `#react-view` with a MutationObserver plus URL change checks.
- API: `name`/`summary` are locale objects even with `?lang=` — pick page locale, then `en-US`, then first value.
  Types: `extension | statictheme | dictionary | language`. Gate Android-only on missing `compatibility.firefox`.
  File URL is a direct 200 from `addons.mozilla.org` (still allow `addons.cdn.mozilla.net` after redirect).
- Ladybird ignores unknown manifest keys and never rejects on permissions (R1): the converter's job is the compat
  shim + META-INF strip + rejected-key fixes listed in `ladybird-api-support.md`, not mass key stripping. MV3
  `background.service_worker`-only add-ons are **unsupported** (load fails) — report that, don't convert.
- `curl` to AMO HTML hits a Fastly challenge; fixtures in `test/fixtures/amo/` are the source of truth for DOM tests.

## What to deliver (inside your sandbox, as a complete repo tree)

```
package.json          scripts: test, lint, build, e2e; "type": "module"; engines node >= 22; no runtime deps
package-lock.json     (npm install --package-lock-only if you add no deps)
extension/manifest.json
extension/src/background/…   install orchestration, AMO client use, message router
extension/src/content/amo.js  (+ amo.css) the AMO page integration
extension/src/lib/…          pure logic: amo-url, amo-api, zip (read+write), sha256 helper wrapper, analyzer, converter, versions
extension/src/compat/ladybird-compat.js   the shim injected by the converter
extension/src/popup/…        popup.html/js/css
extension/icons/…            original SVG/PNG icon (your own simple design; no Firefox/Mozilla/Ladybird logos)
extension/_locales/en/messages.json  (if you use i18n)
scripts/build.mjs     → dist/extension/ (unpacked) and dist/ladybird-web-store.xpi (valid zip, manifest at root)
scripts/e2e.mjs       → headless Ladybird checks (use scripts/lib/ladybird-headless.mjs from the repo; copy it in)
scripts/lint.mjs      → zero-dep lint: `node --check` every .js/.mjs, manifest JSON schema sanity, no `innerHTML`/
                        `eval`/`new Function` in extension/src, every file referenced by manifest/HTML exists
test/*.test.mjs       node --test; reuse test/fixtures/ from the repo (copy them in)
README.md             user-facing: what it does, install (stock vs patched Ladybird), using it on AMO, limits
NOTES.md              for the judge: design choices, what you verified and how (commands + results), known gaps
```

Start from the current repo contents (`~/code/ladybird_web_store`, plus `best/` of the run when it exists)
and copy what you reuse into your sandbox. Never write outside your sandbox.

## Functional requirements

1. **AMO integration (content script, `https://addons.mozilla.org/*`, `run_at: document_idle`)**
   - On an add-on detail page, replace/augment the "Download Firefox and get the extension" CTA with a prominent
     **Add to Ladybird** button in AMO's visual language (own CSS, namespaced class prefix `lws-`). Keep AMO's
     "Download file" link working.
   - Button states: idle → "Checking…" → "Add to Ladybird" / "Installed" (match by GUID via the background's
     `management.getAll`) / "Update to vX" / "Not supported: <reason>" (themes, dictionaries, language packs,
     Android-only, disabled) → "Downloading…" → "Installing…"/"Saved — finish in about:extensions" → error with retry.
   - Compatibility badge/expander under the button from the analyzer: verdict (`works | partial | unsupported`),
     list of unsupported APIs/permissions, and — only when gaps exist — an opt-in **Install converted (unsigned)**
     action with a plain warning that it needs "Allow unsigned extensions" and loses Mozilla's signature.
   - Hide or reword AMO's "you need Firefox" nags only where research shows stable hooks; never break the page.
   - Survive AMO's client-side navigation (re-render on route change, no duplicate buttons, no leaks).
   - Listing cards (search/home/collections): add a small "Add to Ladybird" affordance if research shows feasible
     hooks; otherwise skip and say why in NOTES.md.
2. **Background**
   - Message router with an explicit allowlist of message types and validated payloads (slug/GUID/ID formats).
     Reject messages not from this extension's own content script / pages.
   - AMO client: fixed base `https://addons.mozilla.org/api/v5/`, `lang` param from the page locale, timeouts,
     error mapping (404 → "This add-on no longer exists", network → retryable).
   - Download: only `https:` on hosts allowed by research (addons.mozilla.org, addons.cdn.mozilla.net — confirm),
     after redirects; size cap; sha256 verify against API `file.hash` before analysis or conversion.
   - Install strategy (feature-detect at call time):
     a. `typeof browser.management?.install === "function"` → `management.install({url, hash})` with the API's file URL.
     b. else stock: `downloads.download` the signed XPI (or a `blob:` of the converted one) into a
        `Ladybird Web Store/` subfolder, then open `about:extensions` if research shows `tabs.create` may, and show
        clear next-step instructions (in-page panel + notification if supported) naming the saved file.
   - Installed-state + update detection: `management.getAll()` → compare versions with AMO (`versions.js`, Firefox
     version-string semantics, tested).
3. **Conversion layer (`extension/src/lib/`)**
   - `zip.js`: read central directory, inflate (`DecompressionStream("deflate-raw")` in browser, `node:zlib`
     adapter in tests — inject the inflater; lib stays pure), write stored or deflated zips; reject zip-slip paths,
     encrypted entries, ZIP64 you don't support (fail loudly), and cap total uncompressed size (zip bombs).
   - `analyzer.js`: input manifest + file list + JS sources → report using `docs/research/ladybird-api-support.json`
     (bundle a copy as `extension/src/lib/ladybird-api-support.js` generated by build or checked in, test that it
     matches the JSON). Static scan for `browser.X.Y` / `chrome.X.Y` usages. Deterministic output.
   - `converter.js`: per PLAN.md — strip `META-INF/`, inject the compat shim first in background scripts, content
     scripts, and extension HTML pages, keep the gecko id, drop keys Ladybird rejects, produce a valid zip that
     round-trips through `zip.js` and through `unzip -t`.
   - `ladybird-compat.js`: for each unsupported member of a supported namespace (and unsupported namespaces), define
     stubs that reject with `Error("<api> is not supported in Ladybird yet")`/no-op events; never overwrite members
     that exist; alias `chrome` ↔ `browser` only if missing.
4. **Popup**: installed extensions list with version, AMO link when the GUID resolves, "Update available" with a
   button that opens the AMO page, link to `about:extensions` and `https://addons.mozilla.org/firefox/`.

## Quality bar

- `npm test`, `npm run lint`, `npm run build` all pass from a clean sandbox; paste the output tail in NOTES.md.
- Tests that matter: AMO URL parsing (locales, android app, trailing segments, encoded slugs), API mapping with
  fixture JSON, zip read/write incl. malicious zips, analyzer on a real AMO XPI manifest (tests must stay offline: check
  small crafted XPIs and copied real manifests into `test/fixtures/`), converter round-trip, versions,
  message validation negative cases, content script DOM logic against `test/fixtures/amo/*.html` (a tiny DOM is
  acceptable via `node:test` + a hand-rolled minimal DOM only if cheap; otherwise test pure functions and rely on e2e).
- `npm run e2e` (headless Ladybird, may need network): load `dist/extension/` and open the live uBlock Origin AMO
  page; pass if "Add to Ladybird" appears in the page text and no `lws` errors are logged. Also a theme page shows
  the not-supported state. Record results in NOTES.md (if AMO is unreachable, say so).
- No dependencies unless a concrete need is written in NOTES.md; never `innerHTML` with remote data; all remote
  strings via `textContent`.
