# Ladybird WebExtension support — research summary (R1)

Companion data file: `ladybird-api-support.json` (same directory). This file is the human-readable
summary + evidence. **Installed build wins over upstream source** wherever they differ.

## Sources and method

| Source | What it is |
|---|---|
| Upstream source | `LadybirdBrowser/ladybird` commit `3ea088a75202a770f06876e61ae0daa921ef05e5` (2026-12-21), sparse checkout at `/tmp/opencode/lb-src`; WebExtension Hub code in `Libraries/LibWebView/Rust/src/web_extensions/` |
| JS bootstrap (upstream) | `Libraries/LibWeb/WebExtensions/ExtensionAPI.js` at the same commit |
| JS bootstrap (installed) | The same script embedded as a string resource in `/opt/ladybird/libexec/ladybird-render` (installed `ladybird` 2026.51.1), extracted by locating `// The API surface script of WebExtensions` in the binary. Line citations of the form `installed-ladybird-render:ExtensionAPI.js:<n>` in the JSON refer to this extracted installed script, whose numbering differs from upstream HEAD. |
| Installed probe | Unpacked MV2 extension at `/tmp/opencode/r1-probe/` whose background script walks `browser`/`chrome` and `console.log`s every namespace and member (functions, events, enum objects, sub-objects). Run headless — background logging worked, no content-script fallback needed: `timeout 60 ladybird --headless=text --temporary-profile --load-extension /tmp/opencode/r1-probe https://example.com/`. The probe requested every plausible permission including `<all_urls>`, plus `browser_action`, `page_action`, `sidebar_action` and `commands` manifest keys. A second MV3 variant (in `/tmp/opencode/r1-probe/mv3/`, with `action`, `host_permissions`, `side_panel`) was run the same way. |
| Manifest cases | 23 one-key variant manifests under `/tmp/opencode/r1-probe/cases/<name>/`, each run headless; "loaded" = background marker `R1CASE_LOADED` printed. |

Classification used in the JSON:

- **supported** — the installed JS forwards the call to the Hub and the Hub handles it
  (`api.rs` `arguments_limit` + the namespace module), or it is a real JS-local implementation.
- **partial** — the member exists but is a stub/inert/limited: resolves a fixed/fake answer,
  never fires, or only works in a narrower mode than Firefox.
- **unsupported** — absent from the installed probe, or present only as a `notSupported`
  stub that always rejects/throws. (Presence in the probe alone does **not** imply supported:
  e.g. `downloads.pause` is present but always rejects.)

Caveat: "supported" means *wired through JS → Hub with a handler*, verified by source reading
plus probe presence. Individual functions were not each invoked at runtime (see UNVERIFIED).

## Headline facts

- **Manifest versions: exactly 2 and 3.** Anything else (or a missing/non-integer
  `manifest_version`) is rejected at load: `manifest.rs:783` (upstream; installed probe case `mv4`
  printed `Invalid manifest.json: manifest_version: Manifest version 4 is not supported, only versions 2 and 3 are`).
- **MV3 is not Chrome MV3.** There are no service workers: `background.scripts`/`background.page`
  are the only backgrounds in both versions (MV3 backgrounds are pages that start/stop with events).
  A `background.service_worker`-only manifest is **rejected at load in both MV2 and MV3**
  (`manifest.rs:1089`; probe cases `bg_service_worker_only_mv2/mv3` both failed with
  `Background service workers are not supported`). If `page`/`scripts` are also present the
  service_worker key is ignored with a warning.
- **Toolbar button:** MV2 `browser_action` → `browser.browserAction`; a lone MV2 `page_action`
  → `browser.pageAction` (Hub-backed); MV3 `action` → `browser.action`. The other version's key
  is warned-and-ignored, not rejected (`manifest.rs:799`; probe cases `mv2_action_key`,
  `mv3_browser_action_key` loaded with `action: Is not used in Manifest V2` / `browser_action: Is not used in Manifest V3`).
- **Both `browser.*` (promises) and `chrome.*` (callbacks + `runtime.lastError`) are built**,
  with identical namespace/member lists in the probe.
- **Content scripts get a reduced API** (runtime/i18n/extension/storage basics only), built by
  the same script in the extension's wrapper world; the Hub re-checks every request, so
  content-script restrictions (e.g. storage access levels, no `permissions`/`browserSettings`)
  are enforced server-side, not just hidden in JS.

## Namespace summary (installed build)

`supported` namespaces (core surface Hub-backed): alarms, browserAction (MV2), action (MV3),
contentScripts (MV2 only), cookies, dns, downloads\* , i18n, menus, contextMenus, permissions,
publicSuffix, scripting, search, storage\*, userScripts (MV2 + `user_scripts` key only),
webNavigation, webRequest, windows.

\* with member-level exceptions recorded in the JSON (downloads pause/resume/open/show/… reject;
storage.managed always throws).

`partial` namespaces: bookmarks (read-only — no create/update/move/remove, no events),
browserSettings, privacy (settings: `get` real for every listed setting; `set`/`clear` only
actually control 3 settings — `privacy.network.networkPredictionEnabled`,
`privacy.network.webRTCIPHandlingPolicy` (only `"default"`), `privacy.websites.hyperlinkAuditingEnabled`
(only `false`) — all other sets resolve `false`; `onChange` fires on extension changes, not user changes),
commands (stub: no shortcuts ever bound, `update` rejects, events never fire),
extension (isAllowed* always `false`, onRequest never fires), history (search + 2 events only),
idle (always `"active"`), management (getSelf/getAll/get real; setEnabled rejects,
uninstallSelf always throws, on* events inert), notifications (stub: nothing displayed,
create() immediately fires onClosed), pageAction (Hub-backed only when it is the sole toolbar
button; stub no-op when `browser_action` is also present), runtime (in-extension messaging real;
cross-extension messaging refused, several events inert), sessions (closed tabs only, no windows/devices),
sidebarAction — see "unsupported in installed" below, tabs (core real; capture/print/group/pdf/reader-mode refuse or stub).

`unsupported` in the installed build (absent from probe even when its permission/key was supplied):
browsingData, captivePortal, clipboard, contextualIdentities, declarativeNetRequest, devtools.*
(inspectedWindow/network/panels), find, identity, omnibox, pkcs11, proxy, sidebarAction, sidePanel,
tabGroups, theme, topSites — plus the MDN pseudo-namespaces `events` and `types` (no `browser.events`/
`browser.types` object; event objects and BrowserSetting setting objects do exist as values).

### Upstream-vs-installed differences (installed wins)

At commit `3ea088a7` (newer than the installed 2026.51.1 build) the following exist upstream but
are **absent in the installed build** — the JSON records them as unsupported:

- `browser.identity` — upstream Hub handles `identity.launchWebAuthFlow` (`api.rs:398`, `identity.rs`)
  and upstream JS builds `api.identity` when the `identity` permission is present
  (upstream `ExtensionAPI.js:2846`). The installed JS contains no identity namespace code at all,
  and the probe (with `identity` permission) lists no `identity` namespace.
- `browser.sidebarAction` — upstream has Hub handlers (`sidebar.rs:198`, `api.rs` sidebarAction
  limits) and JS `buildSidebarAction`. Installed: no namespace, even with a `sidebar_action`
  manifest key (which loads silently). Whether the installed UI shows a sidebar panel from the
  manifest key alone is **UNVERIFIED** (only load + namespace absence were checked).
- `browser.sidePanel` — upstream JS builds it with the `sidePanel` permission
  (upstream `ExtensionAPI.js:3024`). Installed: absent in both MV2 and MV3 probes.

Conversely, do not assume upstream-only *removals*: e.g. upstream `commands` handling exists in
the Hub allowlist (`api.rs:419`), but the installed JS implements `commands` purely as a stub and
never forwards `update` — installed behaviour (partial) is recorded.

## Permissions

- **No permission string is rejected at load.** `read_permissions` (`manifest.rs:1296`) splits the
  manifest list into API names vs host patterns (a string containing `:` or exactly `<all_urls>`
  is a host) and stores API names verbatim. Probe case `bogus_permission`
  (`totallyBogusPermission`) loaded fine, and `permissions.getAll()` in the kitchen-sink probe
  returned every requested string verbatim — including `browsingData`, `captivePortal`,
  `clipboardRead`, `contextualIdentities`, `identity`, `pkcs11`, `proxy`, `tabGroups`, `theme`,
  `topSites`, which gate **nothing** because their namespaces do not exist. For the analyzer:
  an unknown/unsupported permission is *ignored*, never a load failure, and must not by itself
  make a verdict worse than "this feature won't work".
- **Host patterns:** in MV2, hosts live in `permissions`/`optional_permissions`; in MV3 they move
  to `host_permissions`/`optional_host_permissions` (hosts left in MV3 `permissions` are dropped
  with a warning, `manifest.rs:812`). `<all_urls>` works in both. An *invalid* host pattern is
  dropped with a warning, not rejected (`manifest.rs:1003`; probe case `invalid_host_perm`
  loaded and logged `permissions: "not a pattern:" is not used: Match pattern has an unsupported scheme`).
  More than 4096 match patterns/globs in total **is** rejected (`manifest.rs:952`).
- Permissions that actually gate Hub/JS behaviour (see JSON `permissions` map): storage, alarms,
  webRequest (+webRequestBlocking, webRequestAuthProvider, webRequestFilterResponse), webNavigation,
  publicSuffix, nativeMessaging, scripting, cookies, downloads, history, bookmarks, sessions, dns,
  search, menus/contextMenus, management, notifications (stub), idle (stub), privacy, browserSettings,
  tabs, activeTab (grants host access for the invoked tab origin in the Hub; note the JS capture
  stubs still refuse regardless), unlimitedStorage (raises storage.local quota, `ffi.rs:312`),
  tabHide (enables the no-op tabs.hide/show stubs), and `<all_urls>`/any match pattern.
- Runtime permission requests follow Firefox rules (`permissions.rs`): only optional permissions
  may be requested; a fixed no-prompt list (`activeTab`, `alarms`, `contextMenus`, `idle`, `menus`,
  `storage`, `unlimitedStorage`) is granted silently, everything else (and all origins) prompts.

## Manifest keys: rejected at load vs ignored

**Converter takeaway: Ladybird is permissive.** Almost every Firefox key either works, is
warned-and-ignored, or lands in `other_keys` and is ignored at runtime. Stripping is only
*required for loadability* in the small "rejected" set below; stripping an ignored key changes
nothing functionally.

### Rejected at load (extension fails to load) — strip/fix these

Verified by probe cases (installed build) marked †, or by `manifest.rs` (upstream) otherwise:

- `manifest_version` missing, non-integer, or not 2/3 † (`manifest.rs:783`)
- `name` missing/empty, `version` missing/empty/>128 bytes (`manifest.rs:832,868`)
- modelled key with the wrong JSON type, e.g. `name: 5`, `icons: {"big": …}` (non-numeric icon size) (`manifest.rs:708,758`)
- `background` with both `page` and `scripts` †; `background` with neither (incl. service_worker-only) †; `background.type` not `classic`/`module` (`manifest.rs:1040`)
- `content_scripts` entry without `matches`, empty `matches`, bad `run_at` †, bad `world`, or invalid match patterns/globs (`manifest.rs:1171,931`)
- MV3 `web_accessible_resources` entry that is not an object, lacks `resources`, names neither
  `matches` nor `extension_ids`, has an invalid match pattern, or an invalid extension id (`manifest.rs:1371`)
- MV3 `content_security_policy` given as a string instead of an object (`manifest.rs:1447`)
- `browser_specific_settings.gecko.id` invalid (not email-like/GUID), ending `@unpacked-extension`, or a `__MSG_` name † for the invalid-id case (`manifest.rs:1510`)
- `default_locale` not a valid locale name (`manifest.rs:598`)
- >4096 match patterns/globs total (`manifest.rs:952`); manifest.json >1 MiB (`manifest.rs:23`)

### Warned but loads (key/part ignored, extension runs)

Probe-verified † where marked:

- Other-version keys: `action` in MV2 †, `browser_action`/`page_action`/`applications`/`user_scripts`
  in MV3; `host_permissions`/`optional_host_permissions` in MV2 (`manifest.rs:799`)
- Hosts inside MV3 `permissions` (dropped, see Permissions above)
- Invalid host permission patterns (dropped with warning) †
- A custom `content_security_policy` that would allow external scripts: the policy is dropped
  and the default applies, but the extension loads † (probe: `'script-src' must not allow '*'…`;
  rules in `manifest.rs:259`)
- `incognito: "split"` or any invalid value → treated as `not_allowed`, with warning (`manifest.rs:663`)
- Non-standard `version` format (warning only, `manifest.rs:878`)
- A `content_scripts` entry with no `js`/`css` is skipped (`manifest.rs:1228`)
- `background.persistent` in MV3 (ignored); `background.service_worker` when `page`/`scripts` present (`manifest.rs:1049`)
- Unknown `data_collection_permissions` kinds (dropped with warning, `manifest.rs:1317`)

### Ignored entirely (unmodelled keys → `other_keys`, no warning)

Any top-level key not in `MODELED_KEYS` (`manifest.rs:510`) is copied to `manifest.other_keys`
(`manifest.rs:916`) and never read. Probe-verified to load silently †: `theme`, `experiment_apis`,
`protocol_handlers`, `dictionaries`, `langpack`, `homepage_url`. By the same code path (not each
probe-verified): `theme_experiment`, `developer`, `version_name`, `sandbox`, `declarative_net_request`,
`chrome_settings_overrides`, `externally_connectable`, `devtools_page`, `dark_theme`, `proxy`
(manifest key), `storage` (managed-storage schema pointer). Only `chrome_url_overrides.newtab`
is modelled of that key — the other override pages (bookmarks/history/search) are ignored.

Modelled-and-functional keys are listed per-key in the JSON `manifestKeys` map
(`supported`/`partial`/`unsupported`, where `unsupported` = unmodelled-and-ignored as above;
`partial` = modelled but limited/version-gated, e.g. `sidebar_action`/`side_panel` are parsed
upstream but their APIs do not exist in the installed build).

## Add-on types and signing

| AMO type | Ladybird |
|---|---|
| `extension` | supported (the only real add-on type) |
| `statictheme` / `theme` | unsupported — no theme application code anywhere in LibWebView/Qt (grep finds no `statictheme`/`dictionaries` handling); a `theme` manifest key is ignored (probe†). Current themes would load as inert extensions. |
| `dictionary` | unsupported — `dictionaries` key ignored (probe†), no dictionary install path |
| `language` (langpack) | unsupported — no langpack handling |
| `sitepermission` | unsupported — no code path found |

Signing (`signature.rs`, `registry.rs`):

- **Mozilla-signed XPIs are accepted**: detached PKCS#7 (`META-INF/mozilla.rsa/.sf`, `manifest.mf`)
  verified against Mozilla's AMO root/intermediates (bundled DER certs), plus COSE signatures
  (`META-INF/cose.sig`) where present; SHA-1-only signatures without COSE are rejected.
- **Unsigned packed XPIs** need the user to enable **"Allow unsigned extensions"** in Advanced
  settings *and* approve the per-package install prompt (`registry.rs:92,537`; the prompt text
  distinguishes signed vs unsigned, `installed.rs:256`). The opt-in does not rescue bad/untrusted
  signatures — a package carrying a partial/invalid signature is rejected outright.
- Unpacked directories (`--load-extension`) load with an "unsigned … only load if you trust its
  source" warning and are not signature-gated (all probes above).

## Install entry points (installed build)

1. **`about:extensions` → "Install from file…"** — the persistent install path
   (`extensions.html:82,265` → `Application::begin_extension_install`, `Application.h:171`;
   Qt chooser `UI/Qt/ExtensionInstall.cpp:46`).
2. **`--load-extension <dir>` at startup** — temporary/development load;
   ignored when a browser with the same profile is already running (`Application.cpp:549,790,948`).
3. **No programmatic install exists**: no web-page install API, and `browser.management` has no
   `install` member (probe member list in the appendix is complete). Adding one is exactly the
   Ladybird Web Store patch deliverable.

## UNVERIFIED / limits of this research

- **Member-level runtime behaviour was not exercised.** Presence was enumerated in the installed
  build, and each member was classified by tracing JS → Hub wiring in source. Functions were not
  individually called with real arguments (e.g. `downloads.download`, `cookies.set` were not
  executed). "Supported" should be read as "implemented end-to-end in the installed build", not
  "black-box tested".
- **Firefox member lists for fully-absent namespaces** (browsingData, captivePortal — especially
  its `canInvokeGuestNetwork`/`onStateChanged` members — clipboard, contextualIdentities,
  devtools.*, find, omnibox, pkcs11, proxy, tabGroups, theme, topSites) come from MDN's documented
  surface; their *absence* in the installed build is probe-verified, but the MDN member lists
  themselves were not re-verified page-by-page for this report.
- **Actual AMO theme/dictionary/langpack XPIs were not installed** end-to-end; "unsupported"
  rests on the absence of any code path plus the ignored-key probes.
- **`sidebar_action` UI behaviour** in the installed build (whether a panel opens despite the
  missing JS namespace) was not tested visually; only load success and namespace absence.
- Upstream-only items (`identity`, `sidebarAction`, `sidePanel`, and any post-2026.51.1 fix) are
  recorded from source at `3ea088a7` and marked as upstream differences wherever they appear;
  re-run the probe against a newer Ladybird build before relying on their absence.

## Appendix — captured probe output (installed 2026.51.1, MV2, all permissions)

Background-script walk of `browser` (the `chrome` walk was byte-identical in namespace/member
lists). `fn` = function, `event` = object with `addListener`, `obj[…]` = enum/sub-object keys.
Full raw captures: `/tmp/opencode/r1-work/probe2.txt` (MV2) and `probe-mv3.txt` (MV3);
probe extension kept at `/tmp/opencode/r1-probe/`. Reproduce with
`timeout 60 ladybird --headless=text --temporary-profile --load-extension /tmp/opencode/r1-probe https://example.com/ 2>&1 | grep "R1 "`.

```
R1 NSLIST browser:alarms,bookmarks,browserAction,browserSettings,commands,contentScripts,contextMenus,cookies,dns,downloads,extension,history,i18n,idle,management,menus,notifications,pageAction,permissions,privacy,publicSuffix,runtime,scripting,search,sessions,storage,tabs,webNavigation,webRequest,windows
R1 HDR browser.alarms count=6
R1 MEM browser.alarms#0:clear=fn,clearAll=fn,create=fn,get=fn,getAll=fn,onAlarm=event
R1 HDR browser.bookmarks count=6
R1 MEM browser.bookmarks#0:get=fn,getChildren=fn,getRecent=fn,getSubTree=fn,getTree=fn,search=fn
R1 HDR browser.browserAction count=17
R1 MEM browser.browserAction#0:disable=fn,enable=fn,getBadgeBackgroundColor=fn,getBadgeText=fn,getBadgeTextColor=fn,getPopup=fn,getTitle=fn,getUserSettings=fn,isEnabled=fn,onClicked=event
R1 MEM browser.browserAction#10:openPopup=fn,setBadgeBackgroundColor=fn,setBadgeText=fn,setBadgeTextColor=fn,setIcon=fn,setPopup=fn,setTitle=fn
R1 HDR browser.browserSettings count=22
R1 MEM browser.browserSettings#0:ColorManagementMode=obj[FULL|OFF|TAGGED_ONLY],ContextMenuMouseEvent=obj[MOUSEDOWN|MOUSEUP],ImageAnimationBehavior=obj[NONE|NORMAL|ONCE],allowPopupsForUserEvents=obj[clear|get|onChange|set],cacheEnabled=obj[clear|get|onChange|set],closeTabsByDoubleClick=obj[clear|get|onChange|set],contextMenuShowEvent=obj[clear|get|onChange|set],ftpProtocolEnabled=obj[clear|get|onChange|set],homepageOverride=obj[clear|get|onChange|set],imageAnimationBehavior=obj[clear|get|onChange|set]
R1 MEM browser.browserSettings#10:newTabPageOverride=obj[clear|get|onChange|set],newTabPosition=obj[clear|get|onChange|set],openBookmarksInNewTabs=obj[clear|get|onChange|set],openSearchResultsInNewTabs=obj[clear|get|onChange|set],openUrlbarResultsInNewTabs=obj[clear|get|onChange|set],overrideContentColorScheme=obj[clear|get|onChange|set],overrideDocumentColors=obj[clear|get|onChange|set],useDocumentFonts=obj[clear|get|onChange|set],verticalTabs=obj[clear|get|onChange|set],webNotificationsDisabled=obj[clear|get|onChange|set]
R1 MEM browser.browserSettings#20:zoomFullPage=obj[clear|get|onChange|set],zoomSiteSpecific=obj[clear|get|onChange|set]
R1 SUB browser.browserSettings.ColorManagementMode:FULL=string,OFF=string,TAGGED_ONLY=string
R1 SUB browser.browserSettings.ContextMenuMouseEvent:MOUSEDOWN=string,MOUSEUP=string
R1 SUB browser.browserSettings.ImageAnimationBehavior:NONE=string,NORMAL=string,ONCE=string
R1 SUB browser.browserSettings.allowPopupsForUserEvents:clear=fn,get=fn,onChange=event,set=fn
R1 SUB browser.browserSettings.cacheEnabled:clear=fn,get=fn,onChange=event,set=fn
R1 SUB browser.browserSettings.closeTabsByDoubleClick:clear=fn,get=fn,onChange=event,set=fn
R1 SUB browser.browserSettings.contextMenuShowEvent:clear=fn,get=fn,onChange=event,set=fn
R1 SUB browser.browserSettings.ftpProtocolEnabled:clear=fn,get=fn,onChange=event,set=fn
R1 SUB browser.browserSettings.homepageOverride:clear=fn,get=fn,onChange=event,set=fn
R1 SUB browser.browserSettings.imageAnimationBehavior:clear=fn,get=fn,onChange=event,set=fn
R1 SUB browser.browserSettings.newTabPageOverride:clear=fn,get=fn,onChange=event,set=fn
R1 SUB browser.browserSettings.newTabPosition:clear=fn,get=fn,onChange=event,set=fn
R1 SUB browser.browserSettings.openBookmarksInNewTabs:clear=fn,get=fn,onChange=event,set=fn
R1 SUB browser.browserSettings.openSearchResultsInNewTabs:clear=fn,get=fn,onChange=event,set=fn
R1 SUB browser.browserSettings.openUrlbarResultsInNewTabs:clear=fn,get=fn,onChange=event,set=fn
R1 SUB browser.browserSettings.overrideContentColorScheme:clear=fn,get=fn,onChange=event,set=fn
R1 SUB browser.browserSettings.overrideDocumentColors:clear=fn,get=fn,onChange=event,set=fn
R1 SUB browser.browserSettings.useDocumentFonts:clear=fn,get=fn,onChange=event,set=fn
R1 SUB browser.browserSettings.verticalTabs:clear=fn,get=fn,onChange=event,set=fn
R1 SUB browser.browserSettings.webNotificationsDisabled:clear=fn,get=fn,onChange=event,set=fn
R1 SUB browser.browserSettings.zoomFullPage:clear=fn,get=fn,onChange=event,set=fn
R1 SUB browser.browserSettings.zoomSiteSpecific:clear=fn,get=fn,onChange=event,set=fn
R1 HDR browser.commands count=5
R1 MEM browser.commands#0:getAll=fn,onChanged=event,onCommand=event,reset=fn,update=fn
R1 HDR browser.contentScripts count=1
R1 MEM browser.contentScripts#0:register=fn
R1 HDR browser.contextMenus count=9
R1 MEM browser.contextMenus#0:ACTION_MENU_TOP_LEVEL_LIMIT=number:6,ContextType=obj[ALL|AUDIO|BOOKMARK|BROWSER_ACTION|EDITABLE|FRAME|IMAGE|LAUNCHER|LINK|PAGE|PAGE_ACTION|PASSWORD|SELECTION|TAB|TOOLS_MENU|VIDEO],ItemType=obj[CHECKBOX|NORMAL|RADIO|SEPARATOR],create=fn,onClicked=event,refresh=fn,remove=fn,removeAll=fn,update=fn
R1 SUB browser.contextMenus.ContextType:ALL=string,AUDIO=string,BOOKMARK=string,BROWSER_ACTION=string,EDITABLE=string,FRAME=string,IMAGE=string,LAUNCHER=string,LINK=string,PAGE=string,PAGE_ACTION=string,PASSWORD=string,SELECTION=string,TAB=string,TOOLS_MENU=string,VIDEO=string
R1 SUB browser.contextMenus.ItemType:CHECKBOX=string,NORMAL=string,RADIO=string,SEPARATOR=string
R1 HDR browser.cookies count=8
R1 MEM browser.cookies#0:OnChangedCause=obj[EVICTED|EXPIRED|EXPIRED_OVERWRITE|EXPLICIT|OVERWRITE],SameSiteStatus=obj[LAX|NO_RESTRICTION|STRICT|UNSPECIFIED],get=fn,getAll=fn,getAllCookieStores=fn,onChanged=event,remove=fn,set=fn
R1 SUB browser.cookies.OnChangedCause:EVICTED=string,EXPIRED=string,EXPIRED_OVERWRITE=string,EXPLICIT=string,OVERWRITE=string
R1 SUB browser.cookies.SameSiteStatus:LAX=string,NO_RESTRICTION=string,STRICT=string,UNSPECIFIED=string
R1 HDR browser.dns count=1
R1 MEM browser.dns#0:resolve=fn
R1 HDR browser.downloads count=18
R1 MEM browser.downloads#0:DangerType=obj[ACCEPTED|CONTENT|FILE|HOST|SAFE|UNCOMMON|UNWANTED|URL],FilenameConflictAction=obj[OVERWRITE|PROMPT|UNIQUIFY],InterruptReason=obj[CRASH|FILE_ACCESS_DENIED|FILE_BLOCKED|FILE_FAILED|FILE_NAME_TOO_LONG|FILE_NO_SPACE|FILE_SECURITY_CHECK_FAILED|FILE_TOO_LARGE|FILE_TOO_SHORT|FILE_TRANSIENT_ERROR|FILE_VIRUS_INFECTED|NETWORK_DISCONNECTED|NETWORK_FAILED|NETWORK_INVALID_REQUEST|NETWORK_SERVER_DOWN|NETWORK_TIMEOUT|SERVER_BAD_CONTENT|SERVER_CERT_PROBLEM|SERVER_FAILED|SERVER_FORBIDDEN|SERVER_NO_RANGE|SERVER_UNAUTHORIZED|USER_CANCELED|USER_SHUTDOWN],State=obj[COMPLETE|INTERRUPTED|IN_PROGRESS],cancel=fn,download=fn,erase=fn,getFileIcon=fn,onChanged=event,onCreated=event
R1 MEM browser.downloads#10:onErased=event,open=fn,pause=fn,removeFile=fn,resume=fn,search=fn,show=fn,showDefaultFolder=fn
R1 SUB browser.downloads.DangerType:ACCEPTED=string,CONTENT=string,FILE=string,HOST=string,SAFE=string,UNCOMMON=string,UNWANTED=string,URL=string
R1 SUB browser.downloads.FilenameConflictAction:OVERWRITE=string,PROMPT=string,UNIQUIFY=string
R1 SUB browser.downloads.InterruptReason:CRASH=string,FILE_ACCESS_DENIED=string,FILE_BLOCKED=string,FILE_FAILED=string,FILE_NAME_TOO_LONG=string,FILE_NO_SPACE=string,FILE_SECURITY_CHECK_FAILED=string,FILE_TOO_LARGE=string,FILE_TOO_SHORT=string,FILE_TRANSIENT_ERROR=string,FILE_VIRUS_INFECTED=string,NETWORK_DISCONNECTED=string,NETWORK_FAILED=string,NETWORK_INVALID_REQUEST=string,NETWORK_SERVER_DOWN=string,NETWORK_TIMEOUT=string,SERVER_BAD_CONTENT=string,SERVER_CERT_PROBLEM=string,SERVER_FAILED=string,SERVER_FORBIDDEN=string,SERVER_NO_RANGE=string,SERVER_UNAUTHORIZED=string,USER_CANCELED=string,USER_SHUTDOWN=string
R1 SUB browser.downloads.State:COMPLETE=string,INTERRUPTED=string,IN_PROGRESS=string
R1 HDR browser.extension count=10
R1 MEM browser.extension#0:ViewType=obj[POPUP|SIDEBAR|TAB],getBackgroundPage=fn,getURL=fn,getViews=fn,inIncognitoContext=boolean:false,isAllowedFileSchemeAccess=fn,isAllowedIncognitoAccess=fn,lastError=undefined,onRequest=event,onRequestExternal=event
R1 SUB browser.extension.ViewType:POPUP=string,SIDEBAR=string,TAB=string
R1 HDR browser.history count=3
R1 MEM browser.history#0:onVisitRemoved=event,onVisited=event,search=fn
R1 HDR browser.i18n count=4
R1 MEM browser.i18n#0:getAcceptLanguages=fn,getMessage=fn,getPreferredSystemLanguages=fn,getUILanguage=fn
R1 HDR browser.idle count=4
R1 MEM browser.idle#0:IdleState=obj[ACTIVE|IDLE],onStateChanged=event,queryState=fn,setDetectionInterval=fn
R1 SUB browser.idle.IdleState:ACTIVE=string,IDLE=string
R1 HDR browser.management count=12
R1 MEM browser.management#0:ExtensionDisabledReason=obj[PERMISSIONS_INCREASE|UNKNOWN],ExtensionInstallType=obj[ADMIN|DEVELOPMENT|NORMAL|OTHER|SIDELOAD],ExtensionType=obj[EXTENSION|THEME],get=fn,getAll=fn,getSelf=fn,onDisabled=event,onEnabled=event,onInstalled=event,onUninstalled=event
R1 MEM browser.management#10:setEnabled=fn,uninstallSelf=fn
R1 SUB browser.management.ExtensionDisabledReason:PERMISSIONS_INCREASE=string,UNKNOWN=string
R1 SUB browser.management.ExtensionInstallType:ADMIN=string,DEVELOPMENT=string,NORMAL=string,OTHER=string,SIDELOAD=string
R1 SUB browser.management.ExtensionType:EXTENSION=string,THEME=string
R1 HDR browser.menus count=12
R1 MEM browser.menus#0:ACTION_MENU_TOP_LEVEL_LIMIT=number:6,ContextType=obj[ALL|AUDIO|BOOKMARK|BROWSER_ACTION|EDITABLE|FRAME|IMAGE|LAUNCHER|LINK|PAGE|PAGE_ACTION|PASSWORD|SELECTION|TAB|TOOLS_MENU|VIDEO],ItemType=obj[CHECKBOX|NORMAL|RADIO|SEPARATOR],create=fn,getTargetElement=fn,onClicked=event,onHidden=event,onShown=event,refresh=fn,remove=fn
R1 MEM browser.menus#10:removeAll=fn,update=fn
R1 SUB browser.menus.ContextType:ALL=string,AUDIO=string,BOOKMARK=string,BROWSER_ACTION=string,EDITABLE=string,FRAME=string,IMAGE=string,LAUNCHER=string,LINK=string,PAGE=string,PAGE_ACTION=string,PASSWORD=string,SELECTION=string,TAB=string,TOOLS_MENU=string,VIDEO=string
R1 SUB browser.menus.ItemType:CHECKBOX=string,NORMAL=string,RADIO=string,SEPARATOR=string
R1 HDR browser.notifications count=12
R1 MEM browser.notifications#0:PermissionLevel=obj[DENIED|GRANTED],TemplateType=obj[BASIC|IMAGE|LIST|PROGRESS],clear=fn,create=fn,getAll=fn,onButtonClicked=event,onClicked=event,onClosed=event,onPermissionLevelChanged=event,onShowSettings=event
R1 MEM browser.notifications#10:onShown=event,update=fn
R1 SUB browser.notifications.PermissionLevel:DENIED=string,GRANTED=string
R1 SUB browser.notifications.TemplateType:BASIC=string,IMAGE=string,LIST=string,PROGRESS=string
R1 HDR browser.pageAction count=9
R1 MEM browser.pageAction#0:getPopup=fn,getTitle=fn,hide=fn,isShown=fn,onClicked=event,setIcon=fn,setPopup=fn,setTitle=fn,show=fn
R1 HDR browser.permissions count=6
R1 MEM browser.permissions#0:contains=fn,getAll=fn,onAdded=event,onRemoved=event,remove=fn,request=fn
R1 HDR browser.privacy count=3
R1 MEM browser.privacy#0:network=obj[HTTPSOnlyModeOption|IPHandlingPolicy|globalPrivacyControl|httpsOnlyMode|networkPredictionEnabled|peerConnectionEnabled|webRTCIPHandlingPolicy|webRTCMultipleRoutesEnabled|webRTCNonProxiedUdpEnabled],services=obj[alternateErrorPagesEnabled|autofillAddressEnabled|autofillCreditCardEnabled|autofillEnabled|passwordSavingEnabled|safeBrowsingEnabled|safeBrowsingExtendedReportingEnabled|spellingServiceEnabled],websites=obj[TrackingProtectionModeOption|adMeasurementEnabled|doNotTrackEnabled|firstPartyIsolate|fledgeEnabled|hyperlinkAuditingEnabled|referrersEnabled|relatedWebsiteSetsEnabled|resistFingerprinting|thirdPartyCookiesAllowed|topicsEnabled|trackingProtectionMode]
R1 SUB browser.privacy.network:HTTPSOnlyModeOption=obj,IPHandlingPolicy=obj,globalPrivacyControl=obj,httpsOnlyMode=obj,networkPredictionEnabled=obj,peerConnectionEnabled=obj,webRTCIPHandlingPolicy=obj,webRTCMultipleRoutesEnabled=obj,webRTCNonProxiedUdpEnabled=obj
R1 SUB browser.privacy.services:alternateErrorPagesEnabled=obj,autofillAddressEnabled=obj,autofillCreditCardEnabled=obj,autofillEnabled=obj,passwordSavingEnabled=obj,safeBrowsingEnabled=obj,safeBrowsingExtendedReportingEnabled=obj,spellingServiceEnabled=obj
R1 SUB browser.privacy.websites:TrackingProtectionModeOption=obj,adMeasurementEnabled=obj,doNotTrackEnabled=obj,firstPartyIsolate=obj,fledgeEnabled=obj,hyperlinkAuditingEnabled=obj,referrersEnabled=obj,relatedWebsiteSetsEnabled=obj,resistFingerprinting=obj,thirdPartyCookiesAllowed=obj,topicsEnabled=obj,trackingProtectionMode=obj
R1 HDR browser.publicSuffix count=4
R1 MEM browser.publicSuffix#0:DomainEncoding=obj[DISPLAY|PUNYCODE],getDomain=fn,getKnownSuffix=fn,isKnownSuffix=fn
R1 SUB browser.publicSuffix.DomainEncoding:DISPLAY=string,PUNYCODE=string
R1 HDR browser.runtime count=37
R1 MEM browser.runtime#0:ContextType=obj[BACKGROUND|POPUP|SIDE_PANEL|TAB],OnInstalledReason=obj[BROWSER_UPDATE|INSTALL|UPDATE],OnPerformanceWarningCategory=obj[CONTENT_SCRIPT],OnPerformanceWarningSeverity=obj[HIGH|LOW|MEDIUM],OnRestartRequiredReason=obj[APP_UPDATE|OS_UPDATE|PERIODIC],PlatformArch=obj[ARM|ARM64|NOARCH|PPC64|RISCV64|S390X|SPARC64|X86-32|X86-64],PlatformOs=obj[ANDROID|CROS|LINUX|MAC|OPENBSD|WIN],RequestUpdateCheckStatus=obj[NO_UPDATE|THROTTLED|UPDATE_AVAILABLE],connect=fn,connectNative=fn
R1 MEM browser.runtime#10:getBackgroundPage=fn,getBrowserInfo=fn,getContexts=fn,getManifest=fn,getPlatformInfo=fn,getURL=fn,getVersion=fn,id=string:2adb560b32484f24@unpacked-extension,lastError=undefined,onBrowserUpdateAvailable=event
R1 MEM browser.runtime#20:onConnect=event,onConnectExternal=event,onConnectNative=event,onInstalled=event,onMessage=event,onMessageExternal=event,onPerformanceWarning=event,onRestartRequired=event,onStartup=event,onSuspend=event
R1 MEM browser.runtime#30:onSuspendCanceled=event,onUpdateAvailable=event,openOptionsPage=fn,reload=fn,sendMessage=fn,sendNativeMessage=fn,setUninstallURL=fn
R1 SUB browser.runtime.ContextType:BACKGROUND=string,POPUP=string,SIDE_PANEL=string,TAB=string
R1 SUB browser.runtime.OnInstalledReason:BROWSER_UPDATE=string,INSTALL=string,UPDATE=string
R1 SUB browser.runtime.OnPerformanceWarningCategory:CONTENT_SCRIPT=string
R1 SUB browser.runtime.OnPerformanceWarningSeverity:HIGH=string,LOW=string,MEDIUM=string
R1 SUB browser.runtime.OnRestartRequiredReason:APP_UPDATE=string,OS_UPDATE=string,PERIODIC=string
R1 SUB browser.runtime.PlatformArch:ARM=string,ARM64=string,NOARCH=string,PPC64=string,RISCV64=string,S390X=string,SPARC64=string,X86-32=string,X86-64=string
R1 SUB browser.runtime.PlatformOs:ANDROID=string,CROS=string,LINUX=string,MAC=string,OPENBSD=string,WIN=string
R1 SUB browser.runtime.RequestUpdateCheckStatus:NO_UPDATE=string,THROTTLED=string,UPDATE_AVAILABLE=string
R1 HDR browser.scripting count=8
R1 MEM browser.scripting#0:ExecutionWorld=obj[ISOLATED|MAIN],executeScript=fn,getRegisteredContentScripts=fn,insertCSS=fn,registerContentScripts=fn,removeCSS=fn,unregisterContentScripts=fn,updateContentScripts=fn
R1 SUB browser.scripting.ExecutionWorld:ISOLATED=string,MAIN=string
R1 HDR browser.search count=4
R1 MEM browser.search#0:Disposition=obj[CURRENT_TAB|NEW_TAB|NEW_WINDOW],get=fn,query=fn,search=fn
R1 SUB browser.search.Disposition:CURRENT_TAB=string,NEW_TAB=string,NEW_WINDOW=string
R1 HDR browser.sessions count=4
R1 MEM browser.sessions#0:MAX_SESSION_RESULTS=number:25,getRecentlyClosed=fn,onChanged=event,restore=fn
R1 HDR browser.storage count=5
R1 MEM browser.storage#0:local=obj[QUOTA_BYTES|clear|get|getBytesInUse|getKeys|onChanged|remove|set|setAccessLevel],managed=obj[get|onChanged],onChanged=event,session=obj[QUOTA_BYTES|clear|get|getBytesInUse|getKeys|onChanged|remove|set|setAccessLevel],sync=obj[MAX_ITEMS|QUOTA_BYTES|QUOTA_BYTES_PER_ITEM|clear|get|getBytesInUse|getKeys|onChanged|remove|set|setAccessLevel]
R1 SUB browser.storage.local:QUOTA_BYTES=number,clear=fn,get=fn,getBytesInUse=fn,getKeys=fn,onChanged=event,remove=fn,set=fn,setAccessLevel=fn
R1 SUB browser.storage.managed:get=fn,onChanged=event
R1 SUB browser.storage.session:QUOTA_BYTES=number,clear=fn,get=fn,getBytesInUse=fn,getKeys=fn,onChanged=event,remove=fn,set=fn,setAccessLevel=fn
R1 SUB browser.storage.sync:MAX_ITEMS=number,QUOTA_BYTES=number,QUOTA_BYTES_PER_ITEM=number,clear=fn,get=fn,getBytesInUse=fn,getKeys=fn,onChanged=event,remove=fn,set=fn,setAccessLevel=fn
R1 HDR browser.tabs count=53
R1 MEM browser.tabs#0:MutedInfoReason=obj[CAPTURE|EXTENSION|USER],TAB_ID_NONE=number:-1,TabStatus=obj[COMPLETE|LOADING],UpdatePropertyName=obj[ATTENTION|AUDIBLE|AUTODISCARDABLE|DISCARDED|FAVICONURL|GROUPID|HIDDEN|ISARTICLE|MUTEDINFO|PINNED|SHARINGSTATE|SPLITVIEWID|STATUS|TITLE|URL],WindowType=obj[APP|DEVTOOLS|NORMAL|PANEL|POPUP],ZoomSettingsMode=obj[AUTOMATIC|DISABLED|MANUAL],ZoomSettingsScope=obj[PER-ORIGIN|PER-TAB],captureTab=fn,captureVisibleTab=fn,connect=fn
R1 MEM browser.tabs#10:create=fn,detectLanguage=fn,discard=fn,duplicate=fn,executeScript=fn,get=fn,getCurrent=fn,getZoom=fn,getZoomSettings=fn,goBack=fn
R1 MEM browser.tabs#20:goForward=fn,group=fn,highlight=fn,insertCSS=fn,move=fn,moveInSuccession=fn,onActivated=event,onActiveChanged=event,onAttached=event,onCreated=event
R1 MEM browser.tabs#30:onDetached=event,onHighlightChanged=event,onHighlighted=event,onMoved=event,onRemoved=event,onReplaced=event,onSelectionChanged=event,onUpdated=event,onZoomChange=event,print=fn
R1 MEM browser.tabs#40:printPreview=fn,query=fn,reload=fn,remove=fn,removeCSS=fn,saveAsPDF=fn,sendMessage=fn,setZoom=fn,setZoomSettings=fn,toggleReaderMode=fn
R1 MEM browser.tabs#50:ungroup=fn,update=fn,warmup=fn
R1 SUB browser.tabs.MutedInfoReason:CAPTURE=string,EXTENSION=string,USER=string
R1 SUB browser.tabs.TabStatus:COMPLETE=string,LOADING=string
R1 SUB browser.tabs.UpdatePropertyName:ATTENTION=string,AUDIBLE=string,AUTODISCARDABLE=string,DISCARDED=string,FAVICONURL=string,GROUPID=string,HIDDEN=string,ISARTICLE=string,MUTEDINFO=string,PINNED=string,SHARINGSTATE=string,SPLITVIEWID=string,STATUS=string,TITLE=string,URL=string
R1 SUB browser.tabs.WindowType:APP=string,DEVTOOLS=string,NORMAL=string,PANEL=string,POPUP=string
R1 SUB browser.tabs.ZoomSettingsMode:AUTOMATIC=string,DISABLED=string,MANUAL=string
R1 SUB browser.tabs.ZoomSettingsScope:PER-ORIGIN=string,PER-TAB=string
R1 HDR browser.webNavigation count=13
R1 MEM browser.webNavigation#0:TransitionQualifier=obj[CLIENT_REDIRECT|FORWARD_BACK|FROM_ADDRESS_BAR|SERVER_REDIRECT],TransitionType=obj[AUTO_BOOKMARK|AUTO_SUBFRAME|FORM_SUBMIT|GENERATED|KEYWORD|KEYWORD_GENERATED|LINK|MANUAL_SUBFRAME|RELOAD|START_PAGE|TYPED],getAllFrames=fn,getFrame=fn,onBeforeNavigate=event,onCommitted=event,onCompleted=event,onCreatedNavigationTarget=event,onDOMContentLoaded=event,onErrorOccurred=event
R1 MEM browser.webNavigation#10:onHistoryStateUpdated=event,onReferenceFragmentUpdated=event,onTabReplaced=event
R1 SUB browser.webNavigation.TransitionQualifier:CLIENT_REDIRECT=string,FORWARD_BACK=string,FROM_ADDRESS_BAR=string,SERVER_REDIRECT=string
R1 SUB browser.webNavigation.TransitionType:AUTO_BOOKMARK=string,AUTO_SUBFRAME=string,FORM_SUBMIT=string,GENERATED=string,KEYWORD=string,KEYWORD_GENERATED=string,LINK=string,MANUAL_SUBFRAME=string,RELOAD=string,START_PAGE=string,TYPED=string
R1 HDR browser.webRequest count=24
R1 MEM browser.webRequest#0:CertificateTransparencyStatus=obj[NOT_APPLICABLE|POLICY_COMPLIANT|POLICY_NOT_DIVERSE_SCTS|POLICY_NOT_ENOUGH_SCTS],MAX_HANDLER_BEHAVIOR_CHANGED_CALLS_PER_10_MINUTES=number:20,OnAuthRequiredOptions=obj[ASYNCBLOCKING|BLOCKING|RESPONSEHEADERS],OnBeforeRedirectOptions=obj[RESPONSEHEADERS],OnBeforeRequestOptions=obj[BLOCKING|REQUESTBODY],OnBeforeSendHeadersOptions=obj[BLOCKING|REQUESTHEADERS],OnCompletedOptions=obj[RESPONSEHEADERS],OnHeadersReceivedOptions=obj[BLOCKING|RESPONSEHEADERS],OnResponseStartedOptions=obj[RESPONSEHEADERS],OnSendHeadersOptions=obj[REQUESTHEADERS]
R1 MEM browser.webRequest#10:ResourceType=obj[BEACON|CSP_REPORT|FONT|IMAGE|IMAGESET|JSON|MAIN_FRAME|MEDIA|OBJECT|OTHER|PING|SCRIPT|SPECULATIVE|STYLESHEET|SUB_FRAME|WEBSOCKET|WEB_MANIFEST|XMLHTTPREQUEST|XML_DTD|XSLT],TransportWeaknessReasons=obj[CIPHER],UrlClassificationFlags=obj[ANTIFRAUD|ANY_BASIC_TRACKING|ANY_SOCIAL_TRACKING|ANY_STRICT_TRACKING|CONSENTMANAGER|CRYPTOMINING|CRYPTOMINING_CONTENT|EMAILTRACKING|EMAILTRACKING_CONTENT|FINGERPRINTING|FINGERPRINTING_CONTENT|TRACKING|TRACKING_AD|TRACKING_ANALYTICS|TRACKING_CONTENT|TRACKING_SOCIAL],filterResponseData=fn,handlerBehaviorChanged=fn,onAuthRequired=event,onBeforeRedirect=event,onBeforeRequest=event,onBeforeSendHeaders=event,onCompleted=event
R1 MEM browser.webRequest#20:onErrorOccurred=event,onHeadersReceived=event,onResponseStarted=event,onSendHeaders=event
R1 SUB browser.webRequest.CertificateTransparencyStatus:NOT_APPLICABLE=string,POLICY_COMPLIANT=string,POLICY_NOT_DIVERSE_SCTS=string,POLICY_NOT_ENOUGH_SCTS=string
R1 SUB browser.webRequest.OnAuthRequiredOptions:ASYNCBLOCKING=string,BLOCKING=string,RESPONSEHEADERS=string
R1 SUB browser.webRequest.OnBeforeRedirectOptions:RESPONSEHEADERS=string
R1 SUB browser.webRequest.OnBeforeRequestOptions:BLOCKING=string,REQUESTBODY=string
R1 SUB browser.webRequest.OnBeforeSendHeadersOptions:BLOCKING=string,REQUESTHEADERS=string
R1 SUB browser.webRequest.OnCompletedOptions:RESPONSEHEADERS=string
R1 SUB browser.webRequest.OnHeadersReceivedOptions:BLOCKING=string,RESPONSEHEADERS=string
R1 SUB browser.webRequest.OnResponseStartedOptions:RESPONSEHEADERS=string
R1 SUB browser.webRequest.OnSendHeadersOptions:REQUESTHEADERS=string
R1 SUB browser.webRequest.ResourceType:BEACON=string,CSP_REPORT=string,FONT=string,IMAGE=string,IMAGESET=string,JSON=string,MAIN_FRAME=string,MEDIA=string,OBJECT=string,OTHER=string,PING=string,SCRIPT=string,SPECULATIVE=string,STYLESHEET=string,SUB_FRAME=string,WEBSOCKET=string,WEB_MANIFEST=string,XMLHTTPREQUEST=string,XML_DTD=string,XSLT=string
R1 SUB browser.webRequest.TransportWeaknessReasons:CIPHER=string
R1 SUB browser.webRequest.UrlClassificationFlags:ANTIFRAUD=string,ANY_BASIC_TRACKING=string,ANY_SOCIAL_TRACKING=string,ANY_STRICT_TRACKING=string,CONSENTMANAGER=string,CRYPTOMINING=string,CRYPTOMINING_CONTENT=string,EMAILTRACKING=string,EMAILTRACKING_CONTENT=string,FINGERPRINTING=string,FINGERPRINTING_CONTENT=string,TRACKING=string,TRACKING_AD=string,TRACKING_ANALYTICS=string,TRACKING_CONTENT=string,TRACKING_SOCIAL=string
R1 HDR browser.windows count=16
R1 MEM browser.windows#0:CreateType=obj[DETACHED_PANEL|NORMAL|PANEL|POPUP],WINDOW_ID_CURRENT=number:-2,WINDOW_ID_NONE=number:-1,WindowState=obj[DOCKED|FULLSCREEN|MAXIMIZED|MINIMIZED|NORMAL],WindowType=obj[APP|DEVTOOLS|NORMAL|PANEL|POPUP],create=fn,get=fn,getAll=fn,getCurrent=fn,getLastFocused=fn
R1 MEM browser.windows#10:onBoundsChanged=event,onCreated=event,onFocusChanged=event,onRemoved=event,remove=fn,update=fn
R1 SUB browser.windows.CreateType:DETACHED_PANEL=string,NORMAL=string,PANEL=string,POPUP=string
R1 SUB browser.windows.WindowState:DOCKED=string,FULLSCREEN=string,MAXIMIZED=string,MINIMIZED=string,NORMAL=string
R1 SUB browser.windows.WindowType:APP=string,DEVTOOLS=string,NORMAL=string,PANEL=string,POPUP=string
```


MV2 namespace list (from the first line above):
`alarms, bookmarks, browserAction, browserSettings, commands, contentScripts, contextMenus, cookies, dns, downloads, extension, history, i18n, idle, management, menus, notifications, pageAction, permissions, privacy, publicSuffix, runtime, scripting, search, sessions, storage, tabs, webNavigation, webRequest, windows`
— 30 namespaces. Notably absent despite being requested: action (MV3-only), browsingData,
captivePortal, clipboard, contextualIdentities, declarativeNetRequest, devtools.*, events, find,
identity, omnibox, pkcs11, proxy, sidebarAction, sidePanel, tabGroups, theme, topSites, types, userScripts (no `user_scripts` key in this probe).

MV3 variant (`/tmp/opencode/r1-probe/mv3/`, same permissions, `action` + `side_panel` keys):
`action, alarms, bookmarks, browserSettings, commands, contextMenus, cookies, dns, downloads, extension, history, i18n, idle, management, menus, notifications, permissions, privacy, publicSuffix, runtime, scripting, search, sessions, storage, tabs, webNavigation, webRequest, windows`
— 28 namespaces: `browserAction`/`pageAction`/`contentScripts` gone, `action` present; still no
identity/sidebarAction/sidePanel/userScripts. And in both probes
`permissions.getAll()` returned all 35 requested API permissions verbatim plus `"<all_urls>"` as the sole origin, e.g. (MV2):
`{"permissions":["activeTab","alarms","bookmarks","browserSettings","browsingData","captivePortal","clipboardRead","clipboardWrite","contextualIdentities","cookies","dns","downloads","history","identity","idle","management","menus","nativeMessaging","notifications","pkcs11","privacy","proxy","scripting","search","sessions","storage","tabGroups","tabs","theme","topSites","unlimitedStorage","webNavigation","webRequest","webRequestBlocking","publicSuffix"],"origins":["<all_urls>"],"data_collection":[]}`
