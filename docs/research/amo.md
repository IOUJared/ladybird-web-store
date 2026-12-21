# AMO (addons.mozilla.org) — page structure, API, and fixtures

Research captured 2026-12-20 against `https://addons.mozilla.org` (server `Date:` headers roll into
2026-12-21 UTC during capture). Browser: Ladybird 2026.51.1, UA
`Mozilla/5.0 (X11; Linux x86_64) Ladybird/2026.51.1 AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36`.
Every claim below cites a fixture file in `test/fixtures/amo/`, a captured log in `/tmp/opencode/r2/`
(not committed), the AMO JS bundle, or a command run during capture.

## Fixtures

| File | Source | Bytes | How obtained |
| --- | --- | --- | --- |
| `detail-ublock-origin.html` | `https://addons.mozilla.org/en-US/firefox/addon/ublock-origin/` | 121,295 | Server HTML (see caveat below) |
| `detail-dom-ladybird.html` | same URL, post-hydration | 88,352 | `#react-view` outerHTML in Ladybird (there is no `<main>`) |
| `detail-theme.html` | `https://addons.mozilla.org/en-US/firefox/addon/dark-space-theme/` | 44,307 | Server HTML |
| `search-results.html` | `https://addons.mozilla.org/en-US/firefox/search/?q=dark%20reader` | 213,949 | Server HTML |
| `home.html` | `https://addons.mozilla.org/en-US/firefox/` | 276,575 | Server HTML |
| `detail-de.html` | `https://addons.mozilla.org/de/firefox/addon/ublock-origin/` | 121,880 | Server HTML |
| `api-addon-ublock-origin.json` | `GET /api/v5/addons/addon/ublock-origin/` | 140,960 | curl, HTTP 200 |
| `api-addon-by-guid.json` | `GET /api/v5/addons/addon/uBlock0@raymondhill.net/` | 140,960 | curl, HTTP 200; byte-identical to by-slug file |
| `api-addon-theme.json` | `GET /api/v5/addons/addon/dark-space-theme/` | 3,254 | curl, HTTP 200 |
| `api-404.json` | `GET /api/v5/addons/addon/this-addon-does-not-exist-zzz123/` | 23 | curl, **HTTP 404**, body `{"detail":"Not found."}` |

### ⚠ Capture caveat: plain curl cannot fetch AMO HTML anymore

`curl -sL -A "<Ladybird UA>" https://addons.mozilla.org/en-US/firefox/addon/ublock-origin/` returns
HTTP 200 with a 3,038-byte Fastly **“Client Challenge”** page (`<title>Client Challenge</title>`,
cookie `_fs_ch_st_FSBmUei20MqUiJb9`, loads `/_fs-ch-1T1wmsGaOgGaSxcX/script.js?reload=true`), for every
UA tried (Ladybird, none, Firefox) and with a cookie jar (retried 3×, still challenged). A direct GET of
that `script.js` returns HTTP 400. Ladybird passes the challenge by executing it (then reloads and gets
the real page).

So the `*.html` fixtures above are **not curl output**. They were captured by a probe extension loaded in
Ladybird (`/tmp/opencode/r2/probe4`, `/tmp/opencode/r2/probe6`): a content script on the real (post-challenge)
page `fetch(location.href)`s its own URL — with the Ladybird UA and the challenge cookie the browser now
holds — and logs the response text; it also logs `document.getElementById('react-view').outerHTML` at
`window load`. That is genuine server HTML for the 44–277 KB pages (all end `</body></html>`), but get it
the same way in tests (in-Ladybird fetch), not with curl/node fetch.

Probe mechanics that builders should know (all observed, not assumed):

- **Content-script `console.log` does not appear** in `--headless=text` output. Background-script
  `console.log` does (as `(js log)` lines). The probe therefore relayed chunks content→background via
  `runtime.sendMessage`, base64-encoded. Unpacked extension needed `browser_specific_settings.gecko.id`.
  Match pattern `"https://addons.mozilla.org/*"` **does** work in Ladybird (verified: insertion +
  background message, `/tmp/opencode/r2/probe-test8.log`); do not conclude otherwise from missing logs.
- **Background `(js log)` lines are truncated at ~1,000 chars** (line = 1,084 bytes ending `..."`).
  Chunk encoded payloads to ≤900–950 chars. The task's suggested 8,000-char chunks lose data silently.
- **Headless text mode exits right after `load`.** `setTimeout(…, 1000/4000)` callbacks in a content
  script never fired before exit; `DOMContentLoaded`/`load` handlers and synchronous DOM work did.
  E2E checks must do their DOM work by `load` (or MutationObserver callbacks), not on timers.

## URL patterns

Evidence: `href`s across all HTML fixtures (147× `/<locale>/firefox/addon/<slug>/`, etc.).

| Pattern | Example (fixture evidence) |
| --- | --- |
| Add-on detail | `/en-US/firefox/addon/ublock-origin/` · `/de/firefox/addon/ublock-origin/` · `/en-US/firefox/addon/dark-space-theme/` |
| Reviews | `/en-US/firefox/addon/ublock-origin/reviews/` and `…/reviews/?score=5` |
| Version history | `/en-US/firefox/addon/ublock-origin/versions/` |
| Privacy policy subpage | `/en-US/firefox/addon/ublock-origin/privacy/` |
| Feedback | `/en-US/firefox/feedback/addon/<slug>/` |
| Search | `/en-US/firefox/search/?q=dark%20reader` (`&page=2` also seen) |
| Home / sections | `/en-US/firefox/` (home), `/en-US/firefox/extensions/`, `/en-US/firefox/themes/`, `/en-US/firefox/language-tools/` |
| Category | `/en-US/firefox/extensions/category/privacy-security/`, `/en-US/firefox/themes/category/abstract/` |
| Tag | `/en-US/firefox/tag/ad%20blocker/` (hrefs show a literal space: `/tag/ad blocker/`) |
| Collections | `/en-US/firefox/collections/4757633/22469a386e654ca487b14d789e7250/` (numeric user id + hex slug) |
| User profile | `/en-US/firefox/user/15142477/` |
| File download | `/firefox/downloads/file/5440433/ublock_origin-1.78.0.xpi` (**no locale segment**) |
| Android detail | `/en-US/android/addon/<slug>/` — see note below |
| API detail | `/api/v5/addons/addon/<slug-or-guid-or-id>/` (no locale) |

- **Locale** is the first segment: `en-US` (lowercase language, uppercase region), `de`, `zh-TW`. The
  server HTML `<html lang>` matches (`en-US` in `detail-ublock-origin.html`, `de` in `detail-de.html`).
- **App segment** is `firefox` in every web fixture. Requesting
  `https://addons.mozilla.org/en-US/android/addon/ublock-origin/` in Ladybird (desktop UA) ended at
  `…/en-US/firefox/addon/ublock-origin/` (probe `location.href`, `/tmp/opencode/r2/cap-android.log`;
  lengths identical to the firefox capture) — i.e. in Ladybird the canonical segment is `firefox`.
  An Android-only add-on's own text links users to
  `https://addons.mozilla.org/en-US/android/addon/google-search-fixer/`
  (Ladybird text dump `/tmp/opencode/r2/androidonly.log`), so the `android` segment exists for Android
  contexts. **UNVERIFIED:** behaviour of `/android/` under an Android UA (not testable without UA spoofing,
  which the project forbids).
- **Slug vs id vs GUID.** Page URLs use the slug (`ublock-origin`). The detail container carries the
  numeric id: `<div class="Addon Addon-extension" data-site-identifier="607454">`
  (theme: `class="Addon Addon-statictheme Addon-theme" data-site-identifier="2589412"`).
  The API accepts any of slug, GUID, or numeric id and returns the same document (by-slug and by-guid
  fixture files are byte-identical for uBlock; a separate `…/addon/607454/` GET returned the same JSON
  head). GUID forms seen: `uBlock0@raymondhill.net`, `{4899c639-fe57-43b5-911b-3e0079d0dd4d}` (themes),
  `en-US-mozilla@dictionaries.addons.mozilla.org` (dictionary),
  `langpack-en-GB@firefox.mozilla.org` (language pack). Percent-encoding the `@`
  (`uBlock0%40raymondhill.net`) also returns HTTP 200 — builders can `encodeURIComponent` the lookup key.
- **Slugs can contain non-ASCII**: `français-language-pack` (API `url` field returns it percent-encoded:
  `…/addon/fran%C3%A7ais-language-pack/`). Treat the slug path segment as opaque text; do not assume
  `[a-z0-9-]`.
- **Tag slugs contain spaces** (`/tag/ad blocker/` in href attributes).

## Detail-page DOM and the CTA (the important part)

There is **no `<main>` element and no `role="main"`** on AMO pages in Ladybird (verified in probe
snapshots: `hasMain:false, hasRoleMain:false` at document_end and at load, `/tmp/opencode/r2/probe-test7.log`).
The app root is `<div id="react-view">`, directly under `<body>`, followed by
`<script id="redux-store-state">` (the serialized Redux store — it contains the same add-on JSON as the
API) and the bundle script. Structure inside:

```
<div id="react-view"><div class="Page-amo">…<header class="Header">…
  <div class="Page-content"><div class="Page Page-not-homepage"><div class="AppBanner"></div>
  <div class="Addon Addon-extension" data-site-identifier="607454"> …
```

### The CTA in Ladybird (extension detail, en-US) — exact markup

From both `detail-ublock-origin.html` (server) and `detail-dom-ladybird.html` (hydrated) — the CTA block
is **byte-identical** in server HTML and post-hydration DOM:

```html
<div class="Addon-install">
  <div class="InstallButtonWrapper">
    <div class="GetFirefoxButton">
      <a class="Button Button--action GetFirefoxButton-button Button--puffy"
         href="https://www.firefox.com/thanks/?s=direct&amp;utm_campaign=amo-fx-cta-607454&amp;utm_content=rta%3AdUJsb2NrMEByYXltb25kaGlsbC5uZXQ&amp;utm_medium=referral&amp;utm_source=addons.mozilla.org">Download Firefox and get the extension</a>
    </div>
    <div class="InstallButtonWrapper-download">
      <a class="InstallButtonWrapper-download-link"
         href="https://addons.mozilla.org/firefox/downloads/file/5440433/ublock_origin-1.78.0.xpi">Download file</a>
    </div>
  </div>
  <div class="QRCard">… “Scan the QR code to open this extension in Firefox for Android” …</div>
</div>
```

- Primary CTA: `<a class="GetFirefoxButton-button">`, text “Download Firefox and get the extension”,
  href `https://www.firefox.com/thanks/?s=direct&utm_campaign=amo-fx-cta-<numeric-addon-id>&utm_content=rta%3A<base64-of-guid>&…`
  (`dUJsb2NrMEByYXltb25kaGlsbC5uZXQ` decodes to `uBlock0@raymondhill.net`). Do not parse the UTM params;
  they are tracking, and their values vary per add-on.
- Secondary link: `<a class="InstallButtonWrapper-download-link">` “Download file” →
  `https://addons.mozilla.org/firefox/downloads/file/<fileId>/<slug-ish>-<version>.xpi`.
  This href matches `current_version.file.url` from the API for the same add-on (file id `5440433` in both).
- Theme detail (`detail-theme.html`): same wrapper/classes, text “Download Firefox and get the **theme**”,
  download href `…/file/3365794/dark_space_theme-2.0.xpi`; **no QRCard**.
- German detail (`detail-de.html`): same classes/hrefs, localized text only —
  “Laden Sie Firefox herunter und holen Sie sich die Erweiterung” / “Datei herunterladen”.
  **Match by class/href, never by text.**
- Exactly one `GetFirefoxButton-button` and one `InstallButtonWrapper-download-link` per detail page in
  every fixture. `data-testid` is **not** present on the CTA (only on badges:
  `badge-recommended`, `badge-android`, `badge-star-full`, `badge-user-fill`).

### Selector stability

Class names are **semantic BEM, not build-hashed**: across all HTML fixtures there are 356 distinct
classes and none look hashed (the only long ones are `RatingsByStar-barValue--<n>pct` and one
`HeroRecommendation-color-…` utility). The JS bundle strings match the SSR markup exactly
(`GetFirefoxButton-button`, `InstallButtonWrapper-download-link`). What *is* hashed/unstable: the bundle
filename (`/static-frontend/amo-01b1eeb29c693eb48bdb.js`), the file id/version inside download hrefs, and
all UTM parameter values. Prefer, in order:

1. `.GetFirefoxButton-button` (replace/hide in Ladybird) — the actual CTA.
2. `.InstallButtonWrapper-download-link[href*="/firefox/downloads/file/"]` — the real XPI URL.
3. `.Addon[data-site-identifier]` — numeric add-on id without any network call.
4. Ancestor `.Addon-install` / `.InstallButtonWrapper` — container to rewrite.

Bundle evidence for the non-Ladybird path: AMO's JS (`amo-01b1eeb29c693eb48bdb.js`, fetched 200,
1,249,125 bytes) renders, when a manager exists, a button with class `AMInstallButton-button`, text
`gettext("Add to Firefox")` / `gettext("Install Theme")`, `href = current_version.file.url`, whose click
calls `navigator.mozAddonManager.install(url, hashCallback)`. The branch is
`"mozAddonManager" in navigator` (`hasAddonManager`); Ladybird lacks it (page console:
`"No addon manager, cannot set add-on status"`, `"mozAddonManager.addEventListener not available"`).
**UNVERIFIED:** the Firefox-rendered `.AMInstallButton-button` markup itself (inferred from bundle
strings only; builders should still handle it defensively, since a future/patched Ladybird might expose
a manager). Bundle also contains alternate texts “Download the new Firefox and get the extension/theme”
and plain “Download Firefox” for other detected states — another reason not to match by text.

### Other “download Firefox” furniture to hide

- **`.GetFirefoxBanner`** — `Notice Notice-warning GetFirefoxBanner Notice-dismissible` with
  `.GetFirefoxBanner-content` text “To use these add-ons, you'll need to download Firefox.” and a
  `.GetFirefoxBanner-button` link. Present at the top of home and search pages (1× each in fixtures,
  inside `<header class="Header">`); **absent on detail pages** (0 matches in all detail fixtures).
  This is the nag to remove on listing pages.
- **`.QRCard`** — on extension detail pages whose add-on is Android-compatible (7 class hits in
  uBlock fixtures, 0 in theme fixture): “Scan the QR code to open this extension in Firefox for Android”
  plus an inline SVG QR code linking back to the AMO page. Hide it (or leave it; it is inert in Ladybird).
- **Badges** — `data-testid="badge-android"` “Available on Firefox for Android™” marks Android
  compatibility in the header area; informational only.
- **Footer** download links (`.Footer-link` → `firefox.com/thanks/…`, per-OS download pages) exist on
  every page; out of scope unless the design wants them hidden.

### Cards on home/search: no install button exists

Home and search fixtures contain **zero** `InstallButtonWrapper`, `GetFirefoxButton-button`, or
`/downloads/file/` occurrences. Cards are plain links:

```html
<li class="SearchResult"><div class="SearchResult-wrapper"><div class="SearchResult-result">
  <div class="SearchResult-icon-wrapper"><img class="SearchResult-icon" …></div>
  <div class="SearchResult-contents">
    <h2 class="SearchResult-name"><a class="SearchResult-link" href="/en-US/firefox/addon/darkreader/">Dark Reader</a>…</h2>
    <p class="SearchResult-summary">…</p>
    <div class="SearchResult-metadata">… rating … users …</div>
  </div></div></div></li>
```

The same `li.SearchResult` markup is used for home-page rails (Dark Reader card in `home.html`) and for
search results (inside `<ul class="AddonsCard-list">`). A builder wanting an “Add to Ladybird” affordance
on cards must **inject** a button and take the slug from `a.SearchResult-link[href*="/addon/"]`.
Category pages presumably reuse this list markup (URLs verified from hrefs; category DOM itself
**UNVERIFIED** — not captured).

### Server HTML vs hydrated DOM

For the CTA: no difference (byte-identical block above). Elsewhere hydration changes serialization
(e.g. React prop casing `autoComplete`/`maxLength` in server HTML becomes lowercase attributes in
`outerHTML`; `data-react-helmet="true"` attributes in `<head>` do not survive into the body DOM capture)
and the hydrated `#react-view` grows (uBlock: 80,483 chars at document_end → 88,226 at `load` in probe
snapshots; lazy sections/recommendations render after parse). Selectors that work in the server fixture
work in the hydrated fixture for everything the content script cares about.

## SPA behaviour

AMO is a React SPA with SSR. Evidence from the bundle `/static-frontend/amo-01b1eeb29c693eb48bdb.js`:

- It bundles the `history` v4 browser history (`createBrowserHistory`): checks
  `"pushState" in window.history`, calls `history.pushState({key,state}, null, url)` on PUSH transitions,
  listens to `popstate`/`hashchange`, and manages `action: "PUSH"|"POP"` locations with per-entry keys.
  The serialized Redux store in the page likewise contains `router.location` with a `key`.
- ⇒ Navigating between add-on/search/home routes is client-side (pushState) in a real browser: **no full
  page load, and the content script is not re-injected**. A content script that only renders once at
  `document_idle` will miss SPA navigations.

Recommended detection (defense in depth, all cheap):

1. **MutationObserver** on `#react-view` (fall back to `document.body`) with `childList/subtree` —
   re-render when the CTA subtree appears/changes. This also covers React re-renders after hydration.
2. **URL watch**: poll `location.href` on a short interval and/or wrap `history.pushState/replaceState`
   + a `popstate` listener to catch route changes that don't mutate the observed subtree immediately.
   (In headless-text e2e, remember timers may not fire before exit — see probe caveats; live browsing
   is unaffected.)

**UNVERIFIED:** an actual click-through SPA navigation observed inside Ladybird (bundle evidence above is
conclusive for pushState routing; Ladybird-specific click navigation was not exercised).

## API v5

Base: `https://addons.mozilla.org/api/v5`. All calls below are plain GETs, no auth, and work with curl
(the Fastly challenge does not cover `/api/`).

### Add-on detail `GET /addons/addon/<slug|guid|id>/` — 200

By-slug, by-GUID (literal `@` and `%40` both work) and by-numeric-id return the same document.
Fields builders need (values from fixtures):

| Field | uBlock Origin (`api-addon-ublock-origin.json`) | Dark space Theme (`api-addon-theme.json`) |
| --- | --- | --- |
| `id` | `607454` | `2589412` |
| `slug` | `"ublock-origin"` | `"dark-space-theme"` |
| `guid` | `"uBlock0@raymondhill.net"` | `"{4899c639-fe57-43b5-911b-3e0079d0dd4d}"` |
| `type` | `"extension"` | `"statictheme"` |
| `status` / `is_disabled` | `"public"` / `false` | `"public"` / `false` |
| `promoted` | `[{"apps":["firefox","android"],"category":"recommended"}]` | `[]` |
| `name` | **object** keyed by locale (`{"en-US":"uBlock Origin", …}`) | object with only `en-US` |
| `current_version.version` | `"1.78.0"` | `"2.0"` |
| `current_version.compatibility` | `{"firefox":{"min":"128.0","max":"*"},"android":{"min":"128.0","max":"*"}}` | `{"firefox":{"min":"53.0","max":"*"}}` |
| `current_version.file.id` | `5440433` | `3365794` |
| `current_version.file.url` | `https://addons.mozilla.org/firefox/downloads/file/5440433/ublock_origin-1.78.0.xpi` | `…/file/3365794/dark_space_theme-2.0.xpi` |
| `current_version.file.hash` | `"sha256:47351e2b…c2d"` (prefix included) | `"sha256:69becfa0…7a2"` |
| `current_version.file.size` | `4637675` | `860287` |
| `…file.permissions` | array incl. `"<all_urls>"`, `"https://*/*"`, API names (`tabs`, `storage`, …) | `[]` |
| `…file.optional_permissions` / `host_permissions` | `[]` / `[]` | `[]` / `[]` |
| `…file.is_mozilla_signed_extension` | `false` | `false` |
| `…file.status` | `"public"` | `"public"` |
| `current_version.is_strict_compatibility_enabled` | `false` | `false` |

Caveats:

- **`name` (and `summary`, `description`, `homepage.url`, …) is a locale-keyed object, never a bare
  string — in the fixtures.** With `?lang=de` the same endpoint still returns an object, but with only
  the `de` key (`{"de":"uBlock Origin"}`) and the response shrinks from 140,960 to 15,542 bytes. So:
  use `?lang=<locale>` and read `name[lang]`, or read `name["en-US"]` / `default_locale` from the full
  object. Do not code `typeof name === 'string'` branches based on hope; if a string form exists
  elsewhere it was not observed here. (Localized-object fields can also be `null` per top-level key,
  e.g. theme `homepage: null`, `support_url: null`.)
- `file` also carries `created`, `data_collection_permissions`, `optional_data_collection_permissions`
  (full key list in fixtures).
- Response headers (detail GET): `cache-control: max-age=360`, `etag`, `access-control-allow-origin: *`,
  `vary: origin, Accept-Language, X-Country-Code`. **No rate-limit headers were observed**
  (no `x-ratelimit-*`/`Retry-After` on detail GETs, 404s, or search calls during capture);
  throttling behaviour under load is **UNVERIFIED**.

### Types

Observed `type` values (detail/search API, capture-time GETs):

| `type` | Example slug | GUID shape | Search filter |
| --- | --- | --- | --- |
| `extension` | `ublock-origin` | `uBlock0@raymondhill.net` | `?type=extension` (count 132,685) |
| `statictheme` | `dark-space-theme` | `{uuid}` | `?type=statictheme` (count 516,719) |
| `dictionary` | `english-us-dictionary` | `en-US-mozilla@dictionaries.addons.mozilla.org` | `?type=dictionary` (count 258) |
| `language` | `english-gb-language-pack` | `langpack-en-GB@firefox.mozilla.org` | `?type=language` (count 111) — note the value is `language`, **not** `langpack`: `?type=langpack` → HTTP 400 `["Invalid \"type\" parameter."]` |

Legacy `?type=theme` and `?type=persona` are accepted by search but returned count 0 — modern themes are
`statictheme`. All four observed types return the same envelope (`current_version.file.{url,hash,size,…}`,
a real `.xpi` download URL), so type-gating must be done by the extension from the `type` field, not
from URL shape. Theme file `permissions` is `[]`; dictionary/language-pack `compatibility` is
firefox-only (language pack example: `{"firefox":{"min":"162.0","max":"162.*"}}`).

### 404 shape

`GET /api/v5/addons/addon/this-addon-does-not-exist-zzz123/` → **HTTP 404**,
body exactly `{"detail":"Not found."}` (23 bytes, saved as `api-404.json`), `content-type: application/json`.

### CORS and the file URL

- **API**: `access-control-allow-origin: *` on GET responses (with same-origin *and* foreign
  `Origin: https://example.com`), `Vary: Origin`. Preflight `OPTIONS` → 200 with
  `access-control-allow-methods: DELETE, GET, OPTIONS, PATCH, POST, PUT`,
  `access-control-allow-headers: accept, authorization, content-type, user-agent, x-csrftoken, x-requested-with, x-country-code`,
  `access-control-max-age: 86400`. A plain cross-origin GET from an extension page needs no preflight
  (simple request) and is allowed by CORS.
- **File URL** (`current_version.file.url`): `curl -sI` → **HTTP 200 directly, zero redirects**, final
  host `addons.mozilla.org` (not `addons.cdn.mozilla.net`).
  `content-type: application/x-xpinstall`, `content-length` equals API `file.size`,
  `cache-control: max-age=86400`, and **`access-control-allow-origin: *`** is present here too — so a
  fetch/XHR download from another origin is CORS-permitted (the extension still needs its own host
  permission/runtime download support; that is R1/background territory, not AMO's policy).

## Compatibility marking (Firefox vs Android)

`current_version.compatibility` is an object keyed by app — an app key is present iff the add-on is
compatible with that app, with `min`/`max` version strings (`max:"*"` = unbounded; language packs pin
`max:"162.*"`):

- Both: uBlock Origin `{"firefox":{…},"android":{…}}` → detail page shows `badge-android` + QRCard.
- Firefox-only: Dark space Theme, English (US) dictionary → no android key, no badge, no QRCard.
- **Android-only:** `google-search-fixer` detail API:
  `{"android":{"min":"56.0","max":"*"}}` — no `firefox` key. Yet its `/en-US/firefox/addon/…` page in
  Ladybird still renders the same “Download Firefox and get the extension” CTA, Download-file link,
  android badge and QR card. ⇒ **Do not infer installability from CTA presence; gate on
  `compatibility.firefox` (and `is_disabled`/`status`) from the API.** (AMO enforces compatibility in
  the installing browser, not by hiding the button.)
- `is_disabled` (bool) and `status` (`"public"` in all fixtures) are top-level; `promoted` is a list of
  `{apps:[…], category}` (empty when not promoted). A disabled/non-public add-on's exact page/API
  rendering was **not** captured — **UNVERIFIED**.

Version comparison note for builders: `min`/`max` are Firefox-style version strings; mapping them to
“Ladybird 2026.51.1” needs a policy decision (Ladybird has no Firefox release number). **UNVERIFIED**
how Ladybird itself interprets `strict_min_version` from the XPI manifest — see R1's support table.

## Recommended builder hooks (summary)

```js
// Detail pages only: /<locale>/<firefox|android>/addon/<slug>/
document.querySelector('.Addon[data-site-identifier]')              // numeric id, no network
document.querySelector('.GetFirefoxButton-button')                  // replace with “Add to Ladybird”
document.querySelector('.InstallButtonWrapper-download-link')       // href = file.url fallback/evidence
document.querySelector('.AMInstallButton-button')                   // defensive: Firefox-path button
document.querySelector('.GetFirefoxBanner')                         // hide on listing pages
document.querySelector('.QRCard')                                   // hide on detail pages (optional)
// Cards (home/search): no button exists — inject next to
document.querySelectorAll('a.SearchResult-link[href*="/addon/"]')   // href → slug
// SPA: MutationObserver on #react-view + location.href watch (pushState routing)
```

Resolve installs via `GET /api/v5/addons/addon/<slug>/` (or GUID), gate on
`type === "extension"` + `compatibility.firefox` present + `!is_disabled`, verify
`sha256:` hash and `file.size` against `current_version.file`, and treat the download href as
`https://addons.mozilla.org/firefox/downloads/file/<id>/<name>.xpi` served directly (200, no redirect,
`application/x-xpinstall`, CORS `*`).

## UNVERIFIED

- Firefox-UA rendering (`.AMInstallButton-button` markup inferred from bundle strings only).
- `/<locale>/android/…` pages under an Android UA (desktop Ladybird lands on the `firefox` segment).
- Click-through SPA navigation observed inside Ladybird (pushState routing proven from the bundle).
- Category-page DOM (URL pattern verified from hrefs; list markup assumed = search results).
- API rate-limit behaviour under load (no limit headers observed on single requests).
- Disabled/non-public add-on rendering in page and API.
- How Ladybird maps Firefox `min`/`max` compatibility versions to itself.
