# NOTES — builder-2, round 5 (divergent angle, surgical round)

Start: round-4 winner (builder-2, 96/100) copied from
`.gauntlet/runs/lws/best/` into
`.gauntlet/runs/lws/rounds/round-5/builder-2`. No restructuring:
committed bundles + drift guard kept, all 127 inherited tests kept
green (one cap assertion updated to the new cap, see below), 9 new
tests in `test/r5-regressions.test.mjs` (136 total).

Divergent angle this round: instead of merely raising the old
5 MB number inside the same "accumulate every source, then scan"
shape, the scan is now a **per-file streaming session**
(`createScanSession` in `extension/src/lib/analyzer.js`):
`analyzeXpi` feeds JS files one at a time in sorted-name order,
each file is decoded/stripped/scanned and dropped, and only the
API-name set is retained. A second deliberate divergence: a
`scan-incomplete` gap makes the verdict `partial` ("not fully
analyzed") and is shown in the badge, but **by itself it does not
authorize the unsigned conversion** (`reportNeedsConversion` and
the content-script mirror both exclude kind `scan-incomplete`, as
they already did `ignored-key`). An unscanned remainder is a
reason for honesty, not for stripping Mozilla's signature; real
API/permission/fixable gaps found alongside it still authorize
conversion for those gaps. This fails informatively: a cap hit
names the unscanned file(s) instead of guessing a verdict.

## Lead round-5 must-fix (extra-r5.md) -> fix

- **R4-F1 (MATERIAL, round-4 attacker): `analyzeXpi` silently
  stopped scanning after 5 MB cumulative JS.**
  `extension/src/lib/converter.js` (old ~345): the
  `if (total > 5_000_000) break;` loop and the accumulated
  `sources` dict are gone. `analyzeXpi(bytes, {inflate,
  maxScanChars, maxScanFiles})` now runs a scan session in
  sorted-name order (zip entry order can no longer hide an API
  behind a big pad file); non-UTF-8 JS is recorded via
  `markUnscanned`, not skipped silently.
  `extension/src/lib/analyzer.js`: the hard cap is now
  `MAX_SCAN_MB_DECIMAL = 100` / `MAX_SCAN_CHARS = 100_000_000`
  (100 MB decimal, same unit discipline as the 15 MB gate) with
  `MAX_SOURCE_FILES = 10_000` (the ZIP entry cap). One file is
  decoded+stripped at a time, so peak scan memory is one file,
  not every source; a ~30 MB package such as Bitwarden scans
  fully. (Honest bound: `readZip` still materializes the whole
  inflated package — its own 500 MiB/200 MiB caps and the
  download cap bound that, unchanged and out of scope here.)
  Any cap hit produces gap kind `scan-incomplete` with detail
  "Static scan incomplete — not fully analyzed: …; N JS file(s)
  scanned, M not scanned (e.g. z.js)", sets `scanComplete:
  false`, and — because it is an actionable gap — forces verdict
  `partial`, never `works`. The direct `analyzeAddon({sources})`
  path uses the same session (keeps pre-cap findings instead of
  discarding them when `scanApiUsage` throws; the throwing
  one-shot API is kept for direct callers, with overridable caps
  for tests). `extension/src/background/background.js` forwards
  `scanComplete` in the analyze response; `extension/src/content/amo.js`
  renders "Partial — not fully analyzed:" (no convert button)
  when scan-incomplete is the only gap, and
  "(scan incomplete)" in the headline when real gaps coexist.
  Independent probe (this sandbox, node, attacker's shape):
  both zip orders -> `partial scanComplete=true
  apisUsed=["identity.getRedirectURL"]`; forced 40-char cap ->
  `capped partial scanComplete=false
  [{"kind":"scan-incomplete","detail":"Static scan incomplete —
  not fully analyzed: cumulative JS exceeds the 40-char scan cap
  (29 chars scanned before the cap); 1 JS file(s) scanned, 1 not
  scanned (e.g. z.js)"}]`. Regression tests
  (`test/r5-regressions.test.mjs`): attacker repro in both entry
  orders (deterministic, identical gaps), the >5 MB clean
  counterpart still `works` fully scanned, cap-hit via
  `analyzeXpi` and via `analyzeAddon` (partial +
  scan-incomplete + named file + no conversion authorized),
  scan-incomplete + real gap still authorizes conversion,
  non-UTF-8 JS explicit. `test/analyzer.test.mjs` cap test
  updated: literal `MAX_SCAN_*` values asserted, forced small
  cap throws loudly, 5,000,001 chars now scans (inside cap).
- **Judge item 1 (round-4 judge.md) — lead decision applied:**
  shipping rests on lead GUI evidence (`docs/verification/`)
  plus headless proofs; no GUI clicks scripted this round.
  Patched-binary e2e not re-run this round (stock e2e below).
- **Judge item 2 — lastError restore assertion:** already in
  best/ (getter-only fake unit tests in `test/compat.test.mjs`
  incl. descriptor-identity restore, and the live crafted leg
  asserting `QA_POSTCALL_LASTERROR=undefined`). Untouched;
  re-proven by this round's stock e2e (shim-lasterror leg below).
- **Judge item 3 — one named decimal threshold constant:**
  `AUTO_ANALYZE_MAX_MB_DECIMAL = 15` in
  `extension/src/lib/amo-url.js`, with
  `AUTO_ANALYZE_MAX_BYTES = AUTO_ANALYZE_MAX_MB_DECIMAL *
  1_000_000` derived from it. `test/r5-regressions.test.mjs`
  asserts both literals (15 and 15,000,000) and the derivation;
  the round-4 boundary/label tests still pass unchanged.
- **Judge item 4 — source manifest ≡ release manifest:**
  `scripts/lint.mjs` now also asserts
  `extension/manifest.json` is byte-identical to
  `dist/extension/manifest.json` (build copies it verbatim) and
  parsed-identical incl. permissions, naming both lists on
  failure. Evidence: `cmp extension/manifest.json
  dist/extension/manifest.json` -> identical, and lint green.
- **Judge item 5 — e2e cleanup logs the actual filename:**
  already true in best/ (`scripts/e2e.mjs` logs
  `deleted own saved file <absolute ownSavedPath>`); re-verified
  live this round — the uniquified names
  `…-converted (3).xpi` and `… (4).xpi` are logged with
  `requestedFilename` alongside, both files confirmed absent
  afterwards, and nothing else in the shared `~/Downloads` was
  touched (parallel builders were running concurrently; this
  run used `LWS_E2E_DIR=/tmp/opencode/lws-e2e-r5b2`).
- **Judge item 6 — README "Limits":** `README.md` "Limits" now
  states the analyzer is a static lower bound (literal
  `browser.*`/`chrome.*` only; destructured/aliased/computed
  access and inline HTML `<script>` can evade it; probe-present
  APIs may still misbehave), the 100 MB decimal streaming cap,
  and the "Partial — not fully analyzed" downgrade. A test
  guards the section and the badge strings.

## What a judge would still criticize (honest gaps)

- The scan cap can still be hit in theory (100 MB decimal of JS,
  or >10,000 JS files, or non-UTF-8 JS): the verdict then says
  partial/not-fully-analyzed, but no analysis exists for that
  remainder — by design, and now disclosed. No benchmark of a
  near-cap scan was run; the live full scan of uBlock Origin in
  e2e (converted click-through completing) is the only
  large-package timing evidence.
- `convertXpi`'s internal returned `report` is still
  manifest-only (`sources: {}` — inherited, unchanged): the
  shipped conversion gate in the background always re-runs the
  full `analyzeXpi` first, but a direct lib caller reading only
  `convertXpi`'s report would see no API gaps. Surgical round;
  not restructured.
- `.mjs` files and inline HTML scripts remain unscanned
  (inherited scope, now disclosed in README "Limits").
- Bundles remain a duplicated representation guarded by the
  drift gate (lead decision, unchanged); the scan-incomplete
  content rule is replicated in `amo.js` because the analyzer
  is not bundled into the content script (comment says so).
- UNVERIFIED this round: patched-Ladybird GUI accept and packed
  converted GUI install (lead evidence only, per decision
  above); Bitwarden-size full scan asserted by cap arithmetic
  + tests, not by scanning the real 28.7 MB Bitwarden XPI here.

## Verification (real tails, this sandbox, 2026-12-20)

`npm test` tail:

```
ℹ tests 136
ℹ suites 0
ℹ pass 136
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 2935.466023
```

`npm run lint` tail:

```
npm notice run ladybird-web-store@0.1.0 lint
npm notice run node scripts/lint.mjs
lint: ok (46 files syntax-checked, dist verified)
```

`npm run build` tail:

```
npm notice run ladybird-web-store@0.1.0 build
npm notice run node scripts/build.mjs
built release: dist/extension (12 files), dist/ladybird-web-store.xpi (63922 bytes)
```

`npm run e2e` tail (stock `/usr/bin/ladybird` 2026.51.1,
`--temporary-profile` via the harness, live AMO):

```
e2e ublock-detail-converted: timedOut=false code=0
e2e ublock-detail-converted: reporter=[{"slug":"ublock-origin","state":"installable","buttonText":"Add to Ladybird"},{"kind":"popup","status":"No other extensions are installed.","count":0},{"kind":"converted-install","filename":"ladybird-web-store-ublock-origin-1.78.0-converted (3).xpi","requestedFilename":"ladybird-web-store-ublock-origin-1.78.0-converted.xpi","size":4431962,"hash":null,"hashMatch":false,"completion":"complete","warnings":[]}]
e2e ublock-detail-converted: lwsErrors=0 screenshot=/tmp/opencode/lws-e2e-r5b2/ublock-detail-converted.png
e2e ublock-detail-converted: converted line={"kind":"converted-install","filename":"ladybird-web-store-ublock-origin-1.78.0-converted (3).xpi","requestedFilename":"ladybird-web-store-ublock-origin-1.78.0-converted.xpi","size":4431962,"hash":null,"hashMatch":false,"completion":"complete","warnings":[]}
e2e ublock-detail-converted: converted manifest gecko=uBlock0@raymondhill.net background=undefined
e2e ublock-detail-converted: deleted own saved file ~/Downloads/ladybird-web-store-ublock-origin-1.78.0-converted (3).xpi
e2e ublock-detail: timedOut=false code=0
e2e ublock-detail: reporter=[{"slug":"ublock-origin","state":"installable","buttonText":"Add to Ladybird"},{"kind":"stock-install","filename":"ladybird-web-store-ublock-origin-1.78.0 (4).xpi","requestedFilename":"ladybird-web-store-ublock-origin-1.78.0.xpi","size":4637675,"hash":"47351e2b1a14e7843153a2b8a7dc16d58b9152348abbf81562b631c818d06c2d","hashMatch":true,"completion":"complete"},{"kind":"popup","status":"No other extensions are installed.","count":0}]
e2e ublock-detail: lwsErrors=0 screenshot=/tmp/opencode/lws-e2e-r5b2/ublock-detail.png
e2e ublock-detail: popup status="No other extensions are installed." count=0
e2e ublock-detail: install line={"kind":"stock-install","filename":"ladybird-web-store-ublock-origin-1.78.0 (4).xpi","requestedFilename":"ladybird-web-store-ublock-origin-1.78.0.xpi","size":4637675,"hash":"47351e2b1a14e7843153a2b8a7dc16d58b9152348abbf81562b631c818d06c2d","hashMatch":true,"completion":"complete"}
e2e ublock-detail: saved file=~/Downloads/ladybird-web-store-ublock-origin-1.78.0 (4).xpi bytes=4637675 sha256match=true
e2e ublock-detail: deleted own saved file ~/Downloads/ladybird-web-store-ublock-origin-1.78.0 (4).xpi
e2e theme-detail: timedOut=false code=0
e2e theme-detail: reporter=[{"slug":"dark-space-theme","state":"unsupported","buttonText":"Not supported: themes cannot be installed in Ladybird yet"},{"kind":"popup","status":"No other extensions are installed.","count":0}]
e2e theme-detail: lwsErrors=0 screenshot=/tmp/opencode/lws-e2e-r5b2/theme-detail.png
e2e shim-lasterror: timedOut=false code=0 qaLines=["QA_BG_STARTED","QA_CALLBACK_LASTERROR=tabGroups.create is not supported in Ladybird yet","QA_CALLBACK_BROWSER_LASTERROR=tabGroups.create is not supported in Ladybird yet","QA_POSTCALL_LASTERROR=undefined","QA_REAL_API_OK"]
e2e ublock-converted-load: downloaded 4637675 bytes sha256match=true
e2e ublock-converted-load: converted bytes=4429429 verdict=works removedSignatures=5 warnings=[]
e2e ublock-converted-load: timedOut=false code=0 interestingLines=["Extension uBlock0@raymondhill.net: This extension is unsigned. Only load it if you trust its source.","28398.079 ladybird-render(1740526): ResourceLoader: Failed load of: \"moz-extension://89015bc4-9186-4d52-be92-fdee5bb3761f/assets/thirdparties/pgl.yoyo.org/as/serverlist.txt\", Error: The extension has no such file, Duration: 0ms"]
e2e: ok
```

---

# NOTES — builder-2, round 4 (previous round, inherited from best/)

Start: round-3 winner (builder-2, 94/100, attacker 0 material) copied
from `.gauntlet/runs/lws/best/` into this sandbox. No restructuring:
committed classic bundles kept (lead decision, judge item 3), all
116 round-3 tests kept green, plus 11 new tests (127 total).

Divergent angle this round: instead of only fixing the listed items
in the shipped code paths, each fix is also proven against the real
binary/environment that exposed it — the shim `lastError` fix is
proven by a crafted converted add-on running in headless Ladybird
(e2e phase 5), and the converted-package leg is proven by loading a
converted real uBlock Origin unpacked in stock Ladybird (e2e phase 6).
If those legs fail they fail with the exact log line that is missing,
not a vague assertion.

## Lead round-4 must-fix list -> fixes (extra-r4.md items 1-5)

1. **Shim chrome-callback `runtime.lastError` observable in real
   Ladybird.** Root cause (round-3 attacker R3-F1, re-verified here
   against `/tmp/opencode/lb-src/.../ExtensionAPI.js`): Ladybird
   defines `lastError` as a getter-only accessor
   (`{get, enumerable:true, configurable:true}`, closure-backed, no
   setter) on both `runtime` and `extension`, separately per API
   root. The old shim assigned `runtime.lastError = err`, which
   cannot stick. Fix (`extension/src/compat/ladybird-compat.js`):
   shadow it with `Object.defineProperty(holder, "lastError",
   {value: err, writable:true, enumerable:true, configurable:true})`
   on BOTH roots' `runtime` and `extension` holders for the
   duration of the synchronous callback, then restore the captured
   original descriptor verbatim (fallback assignment/deletion when
   no descriptor was captured). Evidence: unit tests in
   `test/compat.test.mjs` model the exact getter-only descriptor
   (assignment throws/no-ops; callback observes the error on
   chrome.runtime, browser.runtime and chrome.extension; descriptor
   identity restored afterwards, including when the callback throws),
   and e2e phase 5 runs a crafted converted add-on in real Ladybird
   asserting `QA_CALLBACK_LASTERROR=tabGroups.create is
   not supported in Ladybird yet` and `QA_POSTCALL_LASTERROR=undefined`
   (tabGroups is shim-stubbed on both stock and patched Ladybird;
   identity exists on the patched build, where the shim correctly
   leaves the real function and its native lastError alone — the
   first patched e2e run failed informatively on exactly this,
   expecting the stub message and getting the Hub's real
   "Requires user interaction" instead)
   (see tails below).
2. **Node test inflate adapter: zero-size deflated entries.**
   `test/support.mjs` `nodeInflate` forwarded `maxOutputLength:
   maxBytes` verbatim; node:zlib rejects 0. Fix: cap is
   `Math.max(1, maxBytes ?? …)` — a 0-byte entry inflates to 0, and
   nonzero content against a 0 declaration still fails loudly
   (ERR_BUFFER_TOO_LARGE, plus readZip's exact-size check). Tests:
   `test/zip.test.mjs` hand-crafts a method-8 zero-size entry zip
   (`makeRawZip` in support.mjs) and round-trips it; direct adapter
   checks (0-cap empty OK, 0-cap nonzero rejected);
   `test/r4-regressions.test.mjs` converts an XPI containing
   `web_accessible_resources/empty` through `convertXpi`. The real
   uBlock XPI conversion in e2e phase 6 exercises the same entry
   from the shipped file (2 compressed bytes, 0 uncompressed).
3. **One 15 MB threshold definition + honest button text + cache
   test.** The single definition stays `AUTO_ANALYZE_MAX_BYTES =
   15_000_000` in `extension/src/lib/amo-url.js` — 15 MB *decimal*
   (not 15 MiB) — and the comment now says so explicitly. Content
   no longer hand-divides: it imports `shouldAutoAnalyze` and the
   new `packageSizeLabel` (also lib, divides by the same 10^6, so
   the button's "N MB" is the unit the constant is in; boundary
   package = exactly "15.0 MB"). Tests (`test/r4-regressions.test.mjs`):
   both sides of the boundary (15,000,000 auto / 15,000,001 not),
   invalid sizes (null/undefined/negative/fractional/NaN), label
   values, and a source guard asserting `amo.js` contains no second
   threshold literal. Cache behaviour (`test/background.test.mjs`):
   two `analyzeAddon` calls for the same slug@version fetch the XPI
   exactly once (recorded file-fetch count stays 1).
4. **Patched rejection semantics.** Profile-busy branch kept
   (already mapped in round 3). Lead decision implemented and
   tested: **user-cancel is retryable:true** ("the user may change
   their mind"). Table now asserted in `test/r4-regressions.test.mjs`
   (lib) and at the router (`test/background.test.mjs`: cancel and
   profile-busy both surface `retryable:true`; hash-mismatch true;
   signature and bad-url false). Decision documented in
   `lib/messages.js` above `describeInstallRejection`.
5. **Lint: release/e2e manifest permissions identical.**
   `scripts/lint.mjs` now builds the e2e flavor and asserts the
   release and e2e `permissions` arrays are identical (and, stronger,
   the whole manifests are identical — same source manifest is
   written for both flavors). Fails naming both permission lists.

Plus the parallel-builders Downloads fix (parent instruction):
downloads now pass `conflictAction:"uniquify"`, the background
reads back the ACTUAL saved filename via `downloads.search`
(`lib/download.js` `searchFn`, basename-normalized) and reports/
returns that name, and `scripts/e2e.mjs` snapshots ~/Downloads per
case and only ever deletes the exact file its own run created
(no more stem-wide deletions, no pre-clean). Unit tests:
`test/download.test.mjs` (uniquify flag + read-back) and
`test/background.test.mjs` (uniquified name propagates to the
response; requested name stays the plain one). Two race lessons
from live parallel runs are baked in: (a) the patched-mode
"unexpected file in Downloads" check is now attributed via our own
reporter line only — a snapshot-diff false-positived on another
builder's stock save landing in the same window, and presence in
the shared folder must never trigger a deletion; (b) the saved
file is claimed within 100 ms of appearing, because another
builder's stem-wide cleanup deleted ours once between 1 s polls.

## Round-3 judge critique -> status for this tree

1. Two analyzer entry points: not applicable to this tree — round-3
   builder-2 already made `analyzeAddon` fix-aware (`fixable` gaps,
   verdict `partial`; see r3-regressions F4 tests, still green).
   `analyzeXpi` just feeds `analyzeAddon`. No split semantics.
2. E2E-only permission: already absent here (identical manifests);
   now also enforced by lint (item 5 above).
3. Source-tree question: lead decided — committed bundles kept,
   drift-guarded by lint + `test/source-bundles.test.mjs`. Unchanged.
4. 15 MB gate test: item 3 above.
5. Profile-busy + retryable semantics: item 4 above.
6. Converted GUI/packed leg: closed as far as headless allows —
   e2e phase 6 loads the converted real-uBlock package unpacked in
   stock Ladybird and asserts its background starts (see below).
   The remaining packed-install-via-`about:extensions` GUI click is
   still not automatable headless; README now spells out the exact
   steps including "Allow unsigned extensions" in
   `about:settings` → Advanced. NOTES keeps saying so.
7. Static-scan limits (destructured/aliased `browser.*`): unchanged,
   still disclosed in the analyzer header/NOTES. No runtime
   feature-detection hint added this round (polish round, no
   restructuring).
8. Steals from losers: all already in round-3 builder-2 except
   itemized above (profile-busy was already here).

## Round-3 attacker non-material findings -> fixes

- R3-F1: item 1 above.
- R3-F2: item 2 above.

## Converted-package load leg (item 6, e2e phase 6)

`scripts/e2e.mjs` (stock mode only): downloads the real uBlock
Origin XPI from the live AMO record into the e2e scratch dir
(`/tmp/opencode/lws-e2e-b2/`, never into fixtures), verifies
SHA-256 + size against the API record, converts it with this
repo's `convertXpi` + real shim, asserts no `META-INF/`, shim
present, zero-size deflated entry survived, unpacks it, and loads
it via `--load-extension` in stock Ladybird (screenshot mode, 25 s).
Pass criteria from the logs: no "Unable to load the extension" /
invalid-manifest line; the unsigned-unpacked warning naming the
gecko id (`uBlock0@raymondhill.net`); and a `ResourceLoader` fetch
from a `moz-extension://<uuid>/…` origin (the add-on's own
background fetching its resources — the same evidence class the
round-3 attacker used). Probe run before wiring this in (scratch
`/tmp/opencode/r4b2/`): converted uBlock logged
`Extension uBlock0@raymondhill.net: This extension is unsigned…`
and `ResourceLoader: Failed load of:
"moz-extension://9865b68c-…/assets/thirdparties/pgl.yoyo.org/as/serverlist.txt"`
(the fetch itself is the background running; that one asset path
404s inside the package, unchanged by conversion).

Installing the **packed** converted XPI still requires the user to
enable “Allow unsigned extensions” in `about:settings` → Advanced
and approve Ladybird's prompt — documented step-by-step in
README, “Converted (unsigned) installs”. That GUI click-through
remains UNVERIFIED headless.

## What a judge would still criticize (honest list)

- Committed generated bundles duplicate ~180 KB next to sources
  (lead decision this round; drift-guarded, loadable as-is).
- Shim `lastError` shadowing covers `runtime` + `extension` on both
  roots during the synchronous callback only — exactly the chrome
  convention — but a callback that reads `lastError`
  asynchronously (after returning) sees the restored `undefined`,
  matching Chrome semantics.
- The load-leg marker (a `moz-extension://` ResourceLoader fetch
  within 25 s) is uBlock-behaviour-dependent: if a future uBlock
  stops fetching on startup, phase 6 fails loudly with the missing
  marker named. That is intentional (informative failure), but it
  is the flakiest-prone assertion in the suite.
- Analyzer static scan still misses destructured/aliased API
  access (disclosed since round 2).
- Patched GUI prompt *accept* path remains UNVERIFIED headless
  (prompt stage rejects profile-busy / cancel in this environment;
  those mapped rejections ARE exercised).
- Analysis cache is in-memory, bounded at 20 entries, keyed
  `slug@version` (unchanged).

## Verification evidence (real tails, this sandbox)

### npm test
```
✔ zip: truncated and non-zip input are rejected (0.235827ms)
✔ zip: unsupported compression method is rejected (0.200681ms)
✔ zip: local header sizes must agree with central directory (attacker F12 regression) (0.133564ms)
✔ zip: local/central name mismatch is rejected (0.129987ms)
ℹ tests 127
ℹ suites 0
ℹ pass 127
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 2991.745887
```
(127 = round-3's 116 + 11 new: shim getter-only ×2, zero-size zip ×1,
download uniquify ×1, background cache ×1, background uniquify
propagation ×1, r4-regressions ×5.)

### npm run lint
```
lint: ok (45 files syntax-checked, dist verified)
```
Lint now also builds the e2e flavor and asserts release/e2e
manifests identical (permissions and whole manifest; verified
manually too: `diff dist/extension/manifest.json
dist/e2e/extension/manifest.json` → identical), plus the
source-bundle drift check (`--sync-source --check`).

### npm run build
```
built release: dist/extension (12 files), dist/ladybird-web-store.xpi (61340 bytes)
```

### npm run e2e (stock /usr/bin/ladybird, run alongside other builders)
```
e2e expected: ladybird-web-store-ublock-origin-1.78.0.xpi size=4637675 hash=47351e2b1a14e784…
e2e ublock-detail-converted: timedOut=false code=0
e2e ublock-detail-converted: reporter=[{"slug":"ublock-origin","state":"installable","buttonText":"Add to Ladybird"},{"kind":"popup","status":"No other extensions are installed.","count":0},{"kind":"converted-install","filename":"ladybird-web-store-ublock-origin-1.78.0-converted.xpi","requestedFilename":"ladybird-web-store-ublock-origin-1.78.0-converted.xpi","size":4431962,"hash":null,"hashMatch":false,"completion":"complete","warnings":[]}]
e2e ublock-detail-converted: lwsErrors=0 screenshot=/tmp/opencode/lws-e2e-b2/ublock-detail-converted.png
e2e ublock-detail-converted: converted line={"kind":"converted-install","filename":"ladybird-web-store-ublock-origin-1.78.0-converted.xpi","requestedFilename":"ladybird-web-store-ublock-origin-1.78.0-converted.xpi","size":4431962,"hash":null,"hashMatch":false,"completion":"complete","warnings":[]}
e2e ublock-detail-converted: converted manifest gecko=uBlock0@raymondhill.net background=undefined
e2e ublock-detail-converted: deleted own saved file ~/Downloads/ladybird-web-store-ublock-origin-1.78.0-converted.xpi
e2e ublock-detail: timedOut=false code=0
e2e ublock-detail: reporter=[{"slug":"ublock-origin","state":"installable","buttonText":"Add to Ladybird"},{"kind":"stock-install","filename":"ladybird-web-store-ublock-origin-1.78.0 (1).xpi","requestedFilename":"ladybird-web-store-ublock-origin-1.78.0.xpi","size":4637675,"hash":"47351e2b1a14e7843153a2b8a7dc16d58b9152348abbf81562b631c818d06c2d","hashMatch":true,"completion":"complete"},{"kind":"popup","status":"No other extensions are installed.","count":0}]
e2e ublock-detail: lwsErrors=0 screenshot=/tmp/opencode/lws-e2e-b2/ublock-detail.png
e2e ublock-detail: popup status="No other extensions are installed." count=0
e2e ublock-detail: install line={"kind":"stock-install","filename":"ladybird-web-store-ublock-origin-1.78.0 (1).xpi","requestedFilename":"ladybird-web-store-ublock-origin-1.78.0.xpi","size":4637675,"hash":"47351e2b1a14e7843153a2b8a7dc16d58b9152348abbf81562b631c818d06c2d","hashMatch":true,"completion":"complete"}
e2e ublock-detail: saved file=~/Downloads/ladybird-web-store-ublock-origin-1.78.0 (1).xpi bytes=4637675 sha256match=true
e2e ublock-detail: deleted own saved file ~/Downloads/ladybird-web-store-ublock-origin-1.78.0 (1).xpi
e2e theme-detail: timedOut=false code=0
e2e theme-detail: reporter=[{"slug":"dark-space-theme","state":"unsupported","buttonText":"Not supported: themes cannot be installed in Ladybird yet"},{"kind":"popup","status":"No other extensions are installed.","count":0}]
e2e theme-detail: lwsErrors=0 screenshot=/tmp/opencode/lws-e2e-b2/theme-detail.png
e2e shim-lasterror: timedOut=false code=0 qaLines=["QA_BG_STARTED","QA_CALLBACK_LASTERROR=tabGroups.create is not supported in Ladybird yet","QA_CALLBACK_BROWSER_LASTERROR=tabGroups.create is not supported in Ladybird yet","QA_POSTCALL_LASTERROR=undefined","QA_REAL_API_OK"]
e2e ublock-converted-load: downloaded 4637675 bytes sha256match=true
e2e ublock-converted-load: converted bytes=4429429 verdict=works removedSignatures=5 warnings=[]
e2e ublock-converted-load: timedOut=false code=0 interestingLines=["Extension uBlock0@raymondhill.net: This extension is unsigned. Only load it if you trust its source.","26362.971 ladybird-render(1569552): ResourceLoader: Failed load of: \"moz-extension://d06ac387-266f-4d32-8dda-4c418114f5bb/assets/thirdparties/pgl.yoyo.org/as/serverlist.txt\", Error: The extension has no such file, Duration: 0ms"]
e2e: ok
```
Note the stock install line: a parallel builder's file already held
the plain name, so Ladybird uniquified ours to `… (1).xpi` — the
read-back filename, the on-disk SHA-256 match, and the exact-path
deletion all worked against the shared ~/Downloads, and the other
builder's plain-named file was left untouched. This is the
round-4 parallel-safety fix proven live, not just in unit tests.

### npm run e2e -- --patched <patched-binary>

```
built e2e: dist/e2e/extension (12 files), dist/e2e/ladybird-web-store.xpi (62509 bytes)
e2e expected: ladybird-web-store-ublock-origin-1.78.0.xpi size=4637675 hash=47351e2b1a14e784…
e2e ublock-detail: timedOut=false code=0
e2e ublock-detail: reporter=[{"slug":"ublock-origin","state":"installable","buttonText":"Add to Ladybird"},{"kind":"patched-rejected","code":"profile-busy","message":"Ladybird could not open its install prompt because another copy is using this profile. Try again from your normal Ladybird window."},{"kind":"popup","status":"No other extensions are installed.","count":0}]
e2e ublock-detail: lwsErrors=0 screenshot=/tmp/opencode/lws-e2e-b2/ublock-detail.png
e2e ublock-detail: patched line={"kind":"patched-rejected","code":"profile-busy","message":"Ladybird could not open its install prompt because another copy is using this profile. Try again from your normal Ladybird window."}
e2e theme-detail: timedOut=false code=0
e2e theme-detail: reporter=[{"slug":"dark-space-theme","state":"unsupported","buttonText":"Not supported: themes cannot be installed in Ladybird yet"},{"kind":"popup","status":"No other extensions are installed.","count":0}]
e2e theme-detail: lwsErrors=0 screenshot=/tmp/opencode/lws-e2e-b2/theme-detail.png
e2e shim-lasterror: timedOut=false code=0 qaLines=["QA_BG_STARTED","QA_CALLBACK_LASTERROR=tabGroups.create is not supported in Ladybird yet","QA_CALLBACK_BROWSER_LASTERROR=tabGroups.create is not supported in Ladybird yet","QA_POSTCALL_LASTERROR=undefined","QA_REAL_API_OK"]
e2e: ok
```

## Round 6 (final) — builder-2: surgical fix on the round-5 winner

Assignment angle was "divergent", but the lead's round-6 instructions
(`extra-r6.md`) override it for this final round: start from `best/`
(round-5 builder-2, 97/100), surgical changes only, keep every test
green and committed bundles in sync. `diff -rq best/ <this tree>`
touches only: `extension/src/lib/converter.js`, `.../analyzer.js`
(comment only), `README.md`, the regenerated
`background.bundle.js` + `dist/` outputs, new
`test/r6-regressions.test.mjs`, and this NOTES section.

### MATERIAL fix — R5-F1 scan-set selection (`converter.js`)

`analyzeXpi` selected scan inputs with case-sensitive
`name.endsWith(".js")`, silently skipping `.mjs`/`.cjs`/uppercase
`.JS` and every manifest/HTML-referenced script under another name,
yielding false `works` verdicts (attacker V5/V6/V8). The scan set is
now the union of: (a) every file whose extension is js/mjs/cjs
case-insensitively; (b) every script path referenced by the manifest
(`background.scripts`, `background.service_worker`,
`content_scripts[].js`, `user_scripts.api_script`) or by
`<script src>` in any extension HTML page (.html/.htm), resolved
relative to the page / package root (leading `/` = root,
query/fragment stripped, external URLs skipped and never counted
missing); (c) every inline `<script>` body in extension HTML (cheap;
README notes Ladybird's default CSP blocks inline scripts at runtime
unless a manifest CSP allows them). Any referenced script that
cannot be scanned — missing from the package, not valid UTF-8, or
over the cumulative cap — goes through the existing `markUnscanned`
path and records `scan-incomplete`, so the verdict can never be
`works` on an incomplete scan. Helpers are exported and unit-tested:
`collectManifestScriptRefs`, `extractHtmlScripts`,
`resolvePackageRef`. HTML comments are stripped before extraction so
a commented-out tag is not a reference. Unreferenced non-script files
remain unscanned (attacker control V12 still passes).

Regression tests (`test/r6-regressions.test.mjs`, +25 tests,
136 → 161 total): each attacker variant — V5 `.mjs` background
module, V6 `.cjs`, V8 uppercase `BG.JS`, uppercase `.MJS`, odd
extensions via background/content_scripts/user_scripts, HTML
`<script src>` odd extension, `../shared/` relative src, query-string
src, inline bodies (incl. uppercase `<SCRIPT>`), service_worker ref —
plus the V12 `data.json` control, a clean `.mjs/.cjs/.JS` package
still `works`, and missing/HTML-missing/non-UTF-8/over-cap/non-UTF-8-
HTML referenced scripts each yielding `partial` + named
`scan-incomplete` (and no conversion authorized by that gap alone).

### Judge round-5 items

- Item 2 (cap rationale): the named 100 MB decimal cap is kept
  (`MAX_SCAN_MB_DECIMAL=100`, `MAX_SCAN_CHARS=100_000_000`); the
  `analyzer.js` comment now states the rationale — Bitwarden
  ≈19 MB JS measured, ~5× headroom — asserted by test.
- Item 4 (tamper-style drift test): `r6-regressions.test.mjs` copies
  `extension/`+`scripts/` to a temp dir, asserts the untampered copy
  passes `build.mjs --sync-source --check`, appends a line to the
  bundle copy, and asserts the check then fails (non-zero, "stale
  bundle"). The temp copy is removed in a `finally`.
- Item 5 (shared Limits wording): README "Limits" now carries the
  one canonical bullet — dynamically computed/destructured/aliased
  evasion, ">15 MB packages are only analyzed on explicit click",
  case-insensitive js/mjs/cjs + referenced-script scan set, inline
  scripts scanned but CSP-blocked at runtime — asserted by test.
- Items 1 and 6 were already satisfied in `best/` (per lead) and
  are untouched.

### Round-6 command evidence (real tails, 2026-12-20)

`npm test`:

```
✔ zip: local/central name mismatch is rejected (0.127011ms)
ℹ tests 161
ℹ suites 0
ℹ pass 161
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 2923.680602
```

`npm run lint`:

```
lint: ok (47 files syntax-checked, dist verified)
```

`npm run build`:

```
built release: dist/extension (12 files), dist/ladybird-web-store.xpi (66233 bytes)
```

`npm run e2e` (stock `/usr/bin/ladybird`, `--temporary-profile`):

```
e2e ublock-detail-converted: deleted own saved file ~/Downloads/ladybird-web-store-ublock-origin-1.78.0-converted (3).xpi
e2e ublock-detail: reporter=[{"slug":"ublock-origin","state":"installable","buttonText":"Add to Ladybird"},{"kind":"stock-install","filename":"ladybird-web-store-ublock-origin-1.78.0 (4).xpi","requestedFilename":"ladybird-web-store-ublock-origin-1.78.0.xpi","size":4637675,"hash":"47351e2b1a14e7843153a2b8a7dc16d58b9152348abbf81562b631c818d06c2d","hashMatch":true,"completion":"complete"},{"kind":"popup","status":"No other extensions are installed.","count":0}]
e2e ublock-detail: saved file=~/Downloads/ladybird-web-store-ublock-origin-1.78.0 (4).xpi bytes=4637675 sha256match=true
e2e ublock-detail: deleted own saved file ~/Downloads/ladybird-web-store-ublock-origin-1.78.0 (4).xpi
e2e theme-detail: reporter=[{"slug":"dark-space-theme","state":"unsupported","buttonText":"Not supported: themes cannot be installed in Ladybird yet"},{"kind":"popup","status":"No other extensions are installed.","count":0}]
e2e shim-lasterror: qaLines=["QA_BG_STARTED","QA_CALLBACK_LASTERROR=tabGroups.create is not supported in Ladybird yet","QA_CALLBACK_BROWSER_LASTERROR=tabGroups.create is not supported in Ladybird yet","QA_POSTCALL_LASTERROR=undefined","QA_REAL_API_OK"]
e2e ublock-converted-load: downloaded 4637675 bytes sha256match=true
e2e ublock-converted-load: converted bytes=4429429 verdict=works removedSignatures=5 warnings=[]
e2e: ok
```

`npm run e2e -- --patched ~/code/ladybird_web_store/.build/ladybird/Build/release/bin/ladybird`
(binary checked free with `pgrep` first; no foreign Ladybird killed):

```
e2e ublock-detail: reporter=[{"slug":"ublock-origin","state":"installable","buttonText":"Add to Ladybird"},{"kind":"patched-rejected","code":"profile-busy","message":"Ladybird could not open its install prompt because another copy is using this profile. Try again from your normal Ladybird window."},{"kind":"popup","status":"No other extensions are installed.","count":0}]
e2e ublock-detail: patched line={"kind":"patched-rejected","code":"profile-busy","message":"Ladybird could not open its install prompt because another copy is using this profile. Try again from your normal Ladybird window."}
e2e theme-detail: reporter=[{"slug":"dark-space-theme","state":"unsupported","buttonText":"Not supported: themes cannot be installed in Ladybird yet"},{"kind":"popup","status":"No other extensions are installed.","count":0}]
e2e: ok
```

`~/Downloads` was listed before and after the e2e runs: no diff
(the uniquified `(3)`/`(4)` files above were this run's own, logged
and deleted by the harness; parallel builders' files untouched).

### What a judge could still criticize (round 6)

- HTML script extraction is regex-based: a `>` inside a quoted
  attribute, or a literal `<script>` inside an HTML string/comment
  edge case, can mis-extract. It errs toward scanning more (or a
  spurious scan-incomplete), never toward a false `works`.
- Every `.html/.htm` file in the package is treated as an extension
  page: a stray non-page HTML asset referencing a missing script
  will downgrade the verdict to partial + scan-incomplete.
  Conservative and honest, but it can over-warn on real add-ons with
  orphan pages — unmeasured this round beyond the e2e uBlock leg
  (which stayed `works`).
- Inline-script findings are reported even though Ladybird's
  default CSP blocks them at runtime; README says so, but a strict
  judge could want the badge to soften inline-only gaps.
- UNVERIFIED this round: patched GUI accept (headless run reaches
  only the mapped `profile-busy` rejection, same as round 5);
  live execution of `.cjs`/uppercase-`.JS` scripts in Ladybird
  (the round-5 attacker verified `.mjs` execution live; ours is a
  static-selection fix for the rest).

