# Ladybird runtime probe (2026-12-20)

Empirical results on the installed Ladybird **2026.51.1** (`/usr/bin/ladybird`)
with unpacked MV2 probe extensions in `/tmp/opencode/r3/probe{1,1b,2,3,4,5,6}/`
(scratch, not shipped). Headless runs used `--temporary-profile` so the user's
running Ladybird (PID 642643 at probe time) was never touched; all downloaded
probe files and screenshots were deleted afterwards.

Two harness facts shape every row below (verified, see notes):

- `--headless=text` dumps page text to **stdout** and exits at page
  load-finish (`load_page_for_info_and_exit`, upstream
  `Libraries/LibWebView/Application.cpp:3787-3812`). Console lines from pages,
  backgrounds and extension pages go to **stderr** as
  `<ts> ladybird-render(<pid>): (js log) "..."`. **Content-script
  `console.log` never appears** (content scripts ran — proved via
  `runtime.sendMessage` relay to the background — but logged zero lines).
- Fast pages (`data:`, localhost) load-finish in ~0.2s, before the separately
  deferred background page starts, so background logs are lost in text mode.
  Probes therefore also used `--headless=screenshot --screenshot-delay N`,
  which keeps the browser alive N seconds. The shipped helper
  (`scripts/lib/ladybird-headless.mjs`) uses text mode per spec; slow the page
  down (busy-loop/slow subresource) or assert on DOM output.

| # | Question | Result | Evidence (exact text / command) |
|---|----------|--------|----------------------------------|
| 1 | Background page headless; `scripts` vs `page`? | **Yes, both.** `scripts` backgrounds run as a generated page (`moz-extension://<uuid>/_generated_background_page.html`); `page` backgrounds load the named HTML. Their `console.log`s appear in stderr. | `timeout 40 ladybird --headless=screenshot --screenshot-delay 18 --temporary-profile --load-extension /tmp/opencode/r3/probe1 http://127.0.0.1:8911/page.html` → `(js log) "R3 bg_scripts_start {...}"`; same with `probe2` (`background.page`, href `.../bgpage.html`). In `--headless=text` on fast pages the bg log is lost to the load-finish race (0/3 plain `data:` runs; present with a 2.5s busy-loop page). |
| 2 | Content scripts: isolated world? Page globals? `chrome.*` alias? Callbacks or promises? | **Isolated world. Both APIs, callback + promise.** Content sees `browser` and `chrome` (distinct objects, `chrome !== browser`, each with only `extension,i18n,runtime,storage` keys); it cannot see page globals (`window.__r3PageGlobal` from the page = `undef-window-prop`) and the page cannot see content globals or `browser` (page: `typeof browser === "undefined"`, `window.chrome` is the site stub `{loadTimes,csi,app}`). `browser.*` returns promises; `chrome.*` is callback-style (returns `undefined`, callback fires, `chrome.runtime.lastError === null`) and also supports callbacks in the background (`chrome.storage.local.get` worked). | Content relays via background: `R3 report_start {typeofBrowser:"object",typeofChrome:"object",pageGlobalViaWindow:"undef-window-prop",chromeKeys:["extension","i18n","runtime","storage"],chromeEqBrowser:false}` (probe5, `out5.txt`); page: `R3 page_script_start {typeofBrowser:"undefined",chromeKeys:["loadTimes","csi","app"]}`. |
| 3 | `runtime.sendMessage` promise reply; `runtime.connect` ports | **Yes, both.** Promise-style reply round-trips; callback-style (`sendResponse` + `return true`) also works; ports deliver both directions and fire `onDisconnect`. Register listeners **synchronously** at background top level: messages sent before registration reject with `Could not establish connection. Receiving end does not exist.` | `R3 report_promise_reply {reply:{pong:"bg-promise-reply",echo:{r3:"pingPromise"}}}`; `R3 report_chrome_callback {reply:{pong:"bg-callback-reply"},lastError:null}`; `R3 bg_port_message` → `R3 report_port_reply {msg:{fromBgEcho:{hello:"via-port"}}}` then `bg_port_disconnect` (probe5). Chrome `sendMessage` return value: `typeof === "undefined"`, not a promise. |
| 4 | Background `fetch` AMO API + XPI `arrayBuffer()`; content-script fetch? | **Yes.** With host permission `*://*/*`: API 200 JSON; XPI fetch 200, `application/x-xpinstall`, **4,637,675 bytes**, no CORS/redirect issue. Content-script fetch works cross-origin (localhost page → AMO absolute URL, 200) and same-origin on AMO (relative `/api/v5/...` from an addons.mozilla.org page, 200). | `R3 fetch_xpi_arrayBuffer {status:200,finalUrl:"https://addons.mozilla.org/firefox/downloads/file/5440433/ublock_origin-1.78.0.xpi",byteLength:4637675}` (probe1/2); `R3 report_fetch_done {fetchReport:{absStatus:200,relStatus:200,relSlug:"ublock-origin"}}` on the AMO page and `{absStatus:200,relStatus:404}` on localhost (probe5, expected 404 from the local server). |
| 5 | `crypto.subtle.digest`, `DecompressionStream`, `CompressionStream`, `Blob`, `URL.createObjectURL` in background | **Yes, all — including a real round-trip.** SHA-256 digest of `"r3"` = `e49d63b2…af15d62f24cd83479`; `deflate-raw` compress→decompress round-trip returned the original string (14 bytes compressed). Blob size/type and `blob:moz-extension://…` object URL fine. | `R3 crypto_streams {subtle:"present",digest:"e49d63b2…",DecompressionStream:"function",CompressionStream:"function",compResult:10,blobInfo:{size:6,type:"text/plain"}}`; `R3 deflate_roundtrip {compressedBytes:14,out:"r3-roundtrip"}` (probe3). |
| 6 | `downloads.download` https + `blob:`; where does the file land; `search`/`onChanged`? | **Partial.** Works headless for both https and `blob:moz-extension://…` URLs: downloads to **`~/Downloads/<filename>`**, numeric id, `onCreated`/`onChanged` fire (state→complete, exists→true), `downloads.search({id})` reports full record. **But filenames with directories are rejected**: the spec'd `filename: "Ladybird Web Store/test.xpi"` fails immediately with `Error: Directories are not supported` (both https and blob). Use flat filenames. | Exact error: `R3 dl_https_err {"error":"Directories are not supported"}` and `R3 dl_blob_err` same (probe3). Flat retry: `R3 dl_https_search {found:[{id:1,filename:"~/Downloads/r3-amotest.json",state:"complete",bytesReceived:140960,exists:true}]}`; blob: id 2, 13 bytes, complete. Files deleted after the probe. |
| 7 | `tabs.create`/`tabs.update` to `about:extensions`, `windows.create`, `openOptionsPage`, `about:settings` | **Blocked for `about:` URIs; `openOptionsPage` OK.** Exact errors: `The extension may not open about:extensions` (tabs.create and windows.create) and `The extension may not open about:settings` (tabs.create and tabs.update). `runtime.openOptionsPage()` resolves `undefined` with no error (headless child view). So the stock install path cannot open `about:extensions` programmatically on this build. | `R3 tabs_create_about_extensions_err {"error":"The extension may not open about:extensions"}`; `R3 windows_create_err` same; `R3 tabs_update_err {"error":"The extension may not open about:settings"}`; `R3 openOptionsPage_ok {"result":"undefined"}` (probe4). |
| 8 | `browser.management`: `getAll`, `getSelf`, `install`, `uninstall`, `onInstalled`? Permission? | **Partial: everything except `install`/`uninstall`.** With the `management` permission: `getAll()` returns the loaded extension(s) (id `…@unpacked-extension`, `installType:"development"`), `getSelf()` returns full metadata incl. `optionsUrl`, `onInstalled`/`onEnabled` are event objects. **`typeof browser.management.install === "undefined"`** (absent from the keys list; `uninstall` likewise absent — only `uninstallSelf` exists). Calling it throws `TypeError: undefined is not a function (evaluated from 'browser.management.install')`. This confirms the stock build needs the upstream patch for one-click install. | `R3 management_types {getAll:"function",getSelf:"function",install:"undefined",uninstall:"undefined",onInstalled:"object",keys:["getSelf","uninstallSelf","getAll","get","setEnabled","onInstalled","onUninstalled","onEnabled","onDisabled",…]}`; `R3 mgmt_install_call_err` exact text above (probe1/probe3). |
| 9 | Navigating a tab to an `.xpi` URL (`application/x-xpinstall`) | **Download, no install prompt visible headless.** Text mode dumps nothing; screenshot is blank white; the file lands in `~/Downloads/test.xpi` (17-byte dummy served by the local server). No error page; whether a prompt appears in GUI mode is **UNVERIFIED** headless. | `timeout 30 ladybird --headless=text --temporary-profile http://127.0.0.1:8911/test.xpi` → stdout empty (only `Permission denied` on stderr); file `~/Downloads/test.xpi` created, deleted after. Local server header confirmed: `Content-type: application/x-xpinstall`. |
| 10 | `notifications.create`, `storage.local`, `setBadgeText`, `i18n.getMessage`, `menus` | **Yes, all present and callable.** `storage.local` set/get round-trips (object-defaults and key forms). `setBadgeText` returns a promise that fulfills. `notifications.create` returns the supplied id; `menus.create` returns its id. `i18n.getMessage` returns `""` for missing keys and real strings (`"R3 App Name"`) when `_locales/en/messages.json` + `default_locale` exist; `getUILanguage()` → `"en-US"`. | `R3 storage_local {got:{n:42,r3key:"r3val"}}`; `R3 notifications_create {id:"r3notif"}`; `R3 menus_create {id:"r3menu"}`; `R3 i18n_locale {appName:"R3 App Name",missing:"",lang:"en-US"}` (probe1/probe5). Headless visibility of notifications/menus/badges themselves is **UNVERIFIED** (no UI); the API calls succeed. |
| 11 | Popup headless? Options page? Extension URL scheme? | **No clickable popup headless** (no toolbar to click; `browserAction.getPopup` exists as a function but opening a real popup headless is **UNVERIFIED**/not attempted via UI). **Workaround works:** `tabs.create({url: runtime.getURL("popup.html")})` loads the popup page in a real tab — its external script runs with `browser`/`chrome` objects (inline scripts are CSP-blocked: `Content Security Policy violation: Refusing access to resource 'inline'`). Same for options pages. URL scheme is **`moz-extension://<uuid>/…`** (per-launch UUID for unpacked extensions). | `R3 tabs_create_popup {id:3,url:"about:blank",status:"loading"}` → `R3 popup5_page_log {href:"moz-extension://3377dc48-…/popup.html",hasBrowser:"object",body:"R3 POPUP5 BODY}`; `tabs_query` later shows the tab `status:"complete"` at the moz-extension URL (probe5). `runtime.getURL("x")` → `moz-extension://<uuid>/x` (probe1). |
| 12 | Packed unsigned `.xpi` via `--load-extension`? Unpacked dir? | **Packed unsigned: no. Unpacked dir: yes (warning).** Packed: `Unable to load the extension in /tmp/opencode/r3/probe5-unsigned.xpi: To load an unsigned package, enable unsigned extensions in Advanced settings and install it from about:extensions` (page still loads). Unpacked: loads with warning `Extension <id>@unpacked-extension: This extension is unsigned. Only load it if you trust its source.` and no setting needed. | `timeout 30 ladybird --headless=text --temporary-profile --load-extension /tmp/opencode/r3/probe5-unsigned.xpi 'data:text/html,…HELLO_PACKED'` → exact error above + `HELLO_PACKED`; unpacked same command → warning + `HELLO_UNPACKED`. |

## Harness notes for builders

- **Process cleanup:** text/screenshot runs exit cleanly; after each probe
  `pgrep -f ladybird-` showed no new helpers beyond the user's pre-existing
  Ladybird. `scripts/lib/ladybird-headless.mjs` spawns detached and kills the
  whole process group (`kill(-pid, SIGKILL)`) on timeout — verified by forcing
  a 4s timeout on a 60s busy-loop page (`timedOut:true`, `code:null`,
  background log still captured) after which no live `ladybird-*` processes
  remained. Never kill by name pattern: the user's
  GUI Ladybird may be running.
- **Noise:** every run prints many `Fontconfig warning: …` lines (filtered by
  the helper) and one `Permission denied` line plus the unsigned-unpacked
  warning, all on stderr. Page text is the only thing on stdout in text mode.
- **Timing races:** (a) background start races first-page load — a content
  script's first `sendMessage` can beat listener registration (`Could not
  establish connection. Receiving end does not exist.`); register listeners
  synchronously and/or retry. (b) Content `console.log` is invisible headless —
  relay via background or write to the DOM (synchronous DOM writes *do* appear
  in the text dump; verified on the AMO page). (c) On slow/https pages the
  background usually wins the race in text mode; on `data:`/localhost it does
  not — the shipped test busy-loops the page for 2.5s.
- **DNS quirk (observed, not fully explained):** some hosts fail to resolve
  inside headless Ladybird (`Request::handle_dns_lookup_state: DNS lookup
  failed for 'www.googletagmanager.com'`, and once for
  `addons.mozilla.org` on a text-mode run) while `addons.mozilla.org` fetches
  from extension pages consistently returned 200. Treat an isolated DNS
  failure on a page load as possibly transient/environmental — **UNVERIFIED**
  cause.
- **Screenshots** from `--headless=screenshot` land in `~/Downloads/screenshot-*.png`
  by default; delete them in probes/tests.
