# Ladybird Web Store

An MV2 WebExtension for Ladybird that turns [addons.mozilla.org](https://addons.mozilla.org)
(AMO) into a store for Ladybird: an **Add to Ladybird** button on AMO add-on pages that
installs the Firefox add-on into Ladybird, a compatibility analyzer, and an opt-in
conversion layer for add-ons that use APIs Ladybird does not (yet) support.

The original Mozilla-signed package is always the default install. Converted packages are
unsigned and opt-in only.

## Installing this extension

**The `extension/` tree in this repo loads in Ladybird exactly as checked
in** — its manifest points at committed classic-script bundles
(`src/background/background.bundle.js`, `src/content/amo.bundle.js`,
`src/popup/popup.bundle.js`, generated from the ES-module sources by
`npm run sync-source`; a drift check in lint/tests fails if they go stale).
You can also build a distributable package (Node ≥ 22, no dependencies):

```sh
npm ci            # or: npm install --package-lock-only (zero runtime deps)
npm run build     # writes dist/ladybird-web-store.xpi and dist/extension/
```

- **Development (temporary):** `ladybird --load-extension extension` (source
  tree as-is) or `ladybird --load-extension dist/extension` (built copy).
- **Stock Ladybird (today):** open `about:extensions` (new tab, type the address),
  click **Install from file…**, and pick `dist/ladybird-web-store.xpi`. That file is
  unsigned, so you must first enable **“Allow unsigned extensions”** in Ladybird's
  Advanced settings.
- **Patched Ladybird** (with `browser.management.install` and related changes, which
  are being proposed to Ladybird upstream and are not in a release yet): the same XPI
  installs, and add-on installs become one click (below). The store detects these
  features at runtime and falls back to the stock path without them.

## Using it on AMO

1. Open any add-on page, e.g. uBlock Origin. The “Download Firefox and get the
   extension” button is replaced by **Add to Ladybird** (AMO's “Download file” link
   still works unchanged).
2. Under the button, a compatibility badge reports whether the add-on works in
   Ladybird, works partly (and which APIs are missing), or cannot run.
   Analysis runs automatically only for packages up to 15 MB
   (15,000,000 bytes, decimal MB, the unit shown under the button); larger ones
   show a **Check compatibility** button with the download size under it, so
   merely viewing a page never downloads a big package. While a check runs, a
   progress bar shows the download and then the analysis.
3. Click **Add to Ladybird**:
   - **Patched Ladybird:** we hand Ladybird the AMO file URL + its SHA-256
     (`management.install`); Ladybird's own install prompt opens and its signature
     policy decides. (Feature-detected; stock builds do not have this API.)
   - **Stock Ladybird:** we first fetch the file ourselves, check the final URL
     against the download-host allowlist, enforce the size cap while streaming,
     and verify the SHA-256 against AMO's record — then save those verified bytes
     to your Downloads folder (flat name like
     `ladybird-web-store-ublock-origin-1.78.0.xpi`) and an in-page
     panel walks you through: open a new tab → type `about:extensions` (there is a
     Copy button) → **Install from file…** → pick that file. Stock Ladybird blocks
     extensions from opening `about:extensions` programmatically, so this manual
     step is required today.
4. If the button says **Installed** or **Update to v…**, the extension matches what
   AMO currently offers for your Ladybird profile.
5. Search/home/collection cards also get a small **Add to Ladybird** button (signed
   installs only; use the add-on page for compatibility details and conversion).
6. The toolbar popup lists your installed extensions straight away and shows the
   last AMO check; it checks AMO again by itself when that result is over 30 minutes
   old or a new add-on appeared, and **Check for updates** checks now. **Update** (one
   add-on) or **Update all** installs AMO's Mozilla-signed newer version: on patched
   Ladybird each one opens Ladybird's “Update …?” prompt, and on stock Ladybird the
   verified file is saved to Downloads for **Install from file…**. Updates run one at
   a time in the background, so they finish even when the popup closes. Add-ons that
   AMO doesn't know (local or unsigned ones, like this store) are never updated.
   **Manage extensions** opens `about:extensions` in a new tab on patched Ladybird
   (patch 0002); stock Ladybird refuses that, so there it copies the address instead.

### Converted (unsigned) installs

When the analyzer finds gaps but the add-on can still load, and Ladybird reports that
“Allow unsigned extensions” is on (`about:settings` → Advanced), the badge offers
**Install converted (unsigned)**. Conversion removes Mozilla's signatures, injects a
compatibility shim (`lws-ladybird-compat.js`) ahead of the add-on's scripts, and
repackages the add-on. The package is **not** Mozilla-signed — the original signed
package is always preferred when it works. Some features will still not work; the
shim makes unsupported API calls fail softly instead of breaking the whole add-on.

On patched Ladybird (patch 0003) it is one click: the store saves the converted
package to Downloads (a copy stays there) and hands that download to
`management.install({downloadId})`, which opens Ladybird's unsigned install prompt
(tick “I trust this extension”, then Add). The button is hidden while unsigned
installs are off. Stock Ladybird cannot report the setting, so it never shows the
button; the steps below remain for a converted `.xpi` you made another way.

To install a **packed** converted `.xpi` by hand:

1. Open `about:settings` in a new tab and go to **Advanced**.
2. Enable **“Allow unsigned extensions”** there (without this, Ladybird refuses
   to even consider an unsigned packed package).
3. Open `about:extensions`, click **Install from file…**, and pick the converted
   `.xpi`. Ladybird's own install prompt then confirms the unsigned package.

(An *unpacked* converted directory loaded with `--load-extension` for
development does not need that switch — Ladybird loads unpacked extensions with
a warning — but that is not the packed install path above.)

## Limits

- **Themes, dictionaries and language packs are not supported** — Ladybird has no
  install path for them, and the button says so.
- **Android-only add-ons** (no Firefox compatibility on AMO) are not installable.
- **MV3 add-ons whose background is only `background.service_worker` cannot run** in
  Ladybird (no service workers) and are reported as unsupported rather than converted.
- Stock Ladybird cannot start an install programmatically; patched Ladybird (with
  `browser.management.install`) can. The extension feature-detects this at click time.
- Compatibility verdicts come from the research probe of Ladybird 2026.51.1
  (`docs/research/ladybird-api-support.json`) plus a static scan; individual APIs
  were classified by source/probe presence, not each invoked at runtime.
- **The analyzer is a static lower bound, not a proof a “works” add-on
  runs.** It scans literal `browser.*` / `chrome.*` member accesses, so
  dynamically computed, destructured, or aliased API access (e.g.
  `const {identity} = browser`, `browser[pick()]`) can evade it, and
  APIs the probe found present may still misbehave at runtime;
  >15 MB packages are only analyzed on explicit click. The scan set
  is every `.js`/`.mjs`/`.cjs` file (case-insensitively) plus every
  script the manifest or an extension HTML page references, whatever
  its extension. Inline `<script>` bodies in extension HTML are
  scanned too, but Ladybird's default CSP blocks them at runtime
  (unless a manifest CSP allows them), so treat an inline-script
  finding as a compatibility warning, not proof that code runs. The
  per-file scan covers up to 100 MB decimal of cumulative JS (per-file
  streaming; Bitwarden ≈19 MB of JS measured, ~5× headroom, so
  realistic packages such as Bitwarden (~30 MB) scan fully). If that
  cap is ever hit, a script file is not valid UTF-8, or a referenced
  script is missing from the package, the badge says **“Partial —
  not fully analyzed”** instead of “Compatible”: the verdict is downgraded
  to partial and the unscanned remainder is named, even though the
  signed install button remains available.

## Development

```sh
npm test        # node --test (offline; includes a headless-Ladybird fixture test if ladybird is on PATH)
npm run lint    # syntax + banned-pattern + manifest/dist checks (builds release)
npm run build   # dist/extension/ + dist/ladybird-web-store.xpi
npm run e2e     # headless click-through against live AMO: signed install (verified
                # by SHA-256 on disk, then deleted), converted-package click-through
                # on uBlock Origin (validates the converted zip, then deletes it),
                # popup exercise, theme not-supported state, a crafted converted
                # add-on proving the shim's chrome.runtime.lastError is observable
                # in real Ladybird, and (stock) the real uBlock XPI converted and
                # loaded unpacked to prove its background starts
npm run e2e -- --patched <path-to-patched-ladybird-binary>
                # same page against a browser with browser.management.install:
                # asserts the patched path is reached (or its mapped rejection)
```

Layout: `extension/src/lib/` is pure logic shared unchanged by Node tests and the
browser (AMO URL/API parsing, ZIP read/write, analyzer, converter, message
validation); `extension/src/background/` owns network, downloads and installs;
`extension/src/content/` only touches the AMO page; `extension/src/compat/` is the
shim injected into converted packages. `scripts/build.mjs` bundles the ES-module
sources into classic MV2 scripts (zero dependencies); `--e2e` builds the only flavor
containing the e2e reporter, into `dist/e2e/`.

See `NOTES.md` for design decisions, verification evidence and known gaps.

## License

BSD-2-Clause, see `LICENSE`.
