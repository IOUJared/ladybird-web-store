// GENERATED classic-script bundle — do not edit. Regenerate with: npm run sync-source
// Pure AMO URL parsing/validation. Runs unchanged in Node and the extension.
// Hardening rules (the attacker is assumed hostile):
//  - Host must be exactly addons.mozilla.org; lookalike hosts, userinfo and
//    non-443 ports are rejected.
//  - Percent-encoded separators (%2F, %5C), dot segments and control
//    characters are rejected after one decoding pass; double encodings that
//    still contain %2f/%5c after decoding are also rejected.
//  - Every identifier the background will put in an API URL is length-capped
//    and character-validated here, in one place.

const AMO_HOST = "addons.mozilla.org";
const AMO_API_BASE = "https://addons.mozilla.org/api/v5/";

const LOCALE_RE = /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})?$/;
const MAX_SLUG_LENGTH = 200;
const MAX_GUID_LENGTH = 255;
const MAX_IDENTIFIER_LENGTH = 300;

function isValidLocale(locale) {
  return (
    typeof locale === "string" &&
    locale.length >= 2 &&
    locale.length <= 20 &&
    LOCALE_RE.test(locale)
  );
}

function hasForbiddenChars(value) {
  return /[\u0000-\u001f\u007f/?#\\]/.test(value);
}

function decodeSegment(segment) {
  let decoded;
  try {
    decoded = decodeURIComponent(segment);
  } catch {
    return null;
  }
  if (decoded.includes("/") || decoded.includes("\\")) return null;
  if (/%2f|%5c/i.test(decoded)) return null; // double-encoded separator
  if (hasForbiddenChars(decoded)) return null;
  if (decoded === "." || decoded === "..") return null;
  if (decoded.trim() !== decoded) return null;
  return decoded;
}

function validateSlug(slug) {
  if (typeof slug !== "string") return null;
  if (slug.length === 0 || slug.length > MAX_SLUG_LENGTH) return null;
  if (hasForbiddenChars(slug)) return null;
  if (slug === "." || slug === "..") return null;
  if (slug.trim() !== slug) return null;
  // Slugs are opaque (may contain non-ASCII, e.g. "français-language-pack").
  return slug;
}

function validateGuid(guid) {
  if (typeof guid !== "string") return null;
  if (guid.length === 0 || guid.length > MAX_GUID_LENGTH) return null;
  if (hasForbiddenChars(guid) || /\s/.test(guid)) return null;
  if (/^\{[^}]+\}$/.test(guid)) {
    return /^\{[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}\}$/.test(
      guid,
    )
      ? guid
      : null;
  }
  // Email-like form: local@domain (uBlock0@raymondhill.net,
  // langpack-en-GB@firefox.mozilla.org, ...). No @unpacked-extension.
  if (guid.endsWith("@unpacked-extension")) return null;
  if (!/^[^\s@/\\]{1,120}@[^\s@/\\]{1,140}$/.test(guid)) return null;
  // Domain part must contain a dot or be a known pseudo-domain shape;
  // all observed AMO GUIDs do.
  const domain = guid.slice(guid.indexOf("@") + 1);
  if (!domain.includes(".")) return null;
  return guid;
}

function validateAddonIdentifier(identifier) {
  if (typeof identifier !== "string") return null;
  if (identifier.length === 0 || identifier.length > MAX_IDENTIFIER_LENGTH) {
    return null;
  }
  if (/^\d{1,15}$/.test(identifier)) return identifier;
  return validateSlug(identifier) ?? validateGuid(identifier);
}

/**
 * Parse an AMO page URL. Accepts absolute URLs only.
 * Returns null for anything that is not a well-formed AMO URL, otherwise
 * { locale, app, kind: "detail"|"search"|"listing"|"other", slug?,
 *   subpage? } where detail locates /<locale>/<app>/addon/<slug>[/...].
 */
function parseAmoUrl(rawUrl) {
  if (typeof rawUrl !== "string" || rawUrl.length === 0 || rawUrl.length > 4096) {
    return null;
  }
  let url;
  try {
    url = new URL(rawUrl);
  } catch {
    return null;
  }
  if (url.protocol !== "https:") return null;
  if (url.hostname !== AMO_HOST) return null;
  if (url.username || url.password) return null;
  if (url.port !== "" && url.port !== "443") return null;

  const rawSegments = url.pathname.split("/").filter((s) => s.length > 0);
  if (rawSegments.length < 2) return { kind: "other" };
  const segments = [];
  for (const raw of rawSegments) {
    const decoded = decodeSegment(raw);
    if (decoded === null) return null;
    segments.push(decoded);
  }
  const [locale, app, ...rest] = segments;
  if (!isValidLocale(locale)) return { kind: "other", locale: null };
  if (app !== "firefox" && app !== "android") {
    return { kind: "other", locale, app };
  }
  if (rest.length === 0) return { kind: "listing", locale, app };
  if (rest[0] === "search") return { kind: "search", locale, app };
  if (rest[0] !== "addon") return { kind: "listing", locale, app };
  const slug = validateSlug(rest[1] ?? "");
  if (slug === null) return null;
  return {
    kind: "detail",
    locale,
    app,
    slug,
    subpage: rest.length > 2 ? rest[2] : null,
  };
}

/** Extract the slug from a listing-card href (relative or absolute). */
function slugFromCardHref(rawHref, base = "https://addons.mozilla.org/") {
  if (typeof rawHref !== "string") return null;
  let parsed;
  try {
    parsed = parseAmoUrl(new URL(rawHref, base).href);
  } catch {
    return null;
  }
  if (!parsed || parsed.kind !== "detail") return null;
  return parsed.slug;
}

/**
 * Build an AMO API detail URL from a validated identifier.
 * The base is fixed; the identifier is always percent-encoded so a hostile
 * slug cannot traverse into a different API path.
 */
function buildApiUrl(identifier, { lang } = {}) {
  const valid = validateAddonIdentifier(identifier);
  if (valid === null) return null;
  const url = new URL(`addons/addon/${encodeURIComponent(valid)}/`, AMO_API_BASE);
  if (isValidLocale(lang)) url.searchParams.set("lang", lang);
  return url.href;
}

/**
 * Analysis-on-view threshold (lead round-3 decision): run package
 * analysis automatically only for packages at most this large; above
 * it, the detail page shows a "Check compatibility" button instead of
 * downloading on every view. This constant is the single definition
 * of the threshold (lead round-4 item 3): 15 MB decimal
 * (15 x 10^6 bytes), NOT 15 MiB (15 x 1024 x 1024). The button text
 * uses packageSizeLabel below, which divides by the same 10^6, so
 * the number the user reads is in the unit the constant is in.
 * Round-5 judge item 3: the decimal magnitude is frozen in the
 * named AUTO_ANALYZE_MAX_MB_DECIMAL constant and tests assert its
 * literal value (15) and the derived byte value (15,000,000), so a
 * future edit to a shared divisor cannot silently move the gate.
 */
const AUTO_ANALYZE_MAX_MB_DECIMAL = 15;
const AUTO_ANALYZE_MAX_BYTES = AUTO_ANALYZE_MAX_MB_DECIMAL * 1_000_000;

/** True when compatibility analysis may run automatically on view. */
function shouldAutoAnalyze(fileSize) {
  return Number.isSafeInteger(fileSize) && fileSize >= 0 && fileSize <= AUTO_ANALYZE_MAX_BYTES;
}

/**
 * Human label for a package size in decimal MB (10^6 bytes), one
 * decimal place — the same unit as AUTO_ANALYZE_MAX_BYTES, so
 * "15.0 MB" is exactly the auto-analyze boundary. Returns null for
 * anything that is not a plausible byte count.
 */
function packageSizeLabel(fileSize) {
  if (!Number.isSafeInteger(fileSize) || fileSize < 0) return null;
  return `${(fileSize / 1_000_000).toFixed(1)} MB`;
}

/**
 * What the AMO page shows for a progress message of the lws-analyze
 * port: { phase: "download", received, total } or { phase: "analyze" }.
 * percent is null when the size is unknown (an indeterminate bar).
 */
function analyzeProgress(progress) {
  if (progress?.phase === "analyze") return { percent: 100, label: "Analyzing the add-on's code…" };
  if (progress?.phase !== "download") return { percent: null, label: "Checking compatibility…" };
  const { received, total } = progress;
  if (!Number.isSafeInteger(total) || !Number.isSafeInteger(received)) return { percent: null, label: "Downloading…" };
  if (total <= 0) return { percent: 0, label: "Downloading…" };
  const percent = Math.min(100, Math.max(0, Math.floor((received / total) * 100)));
  const mb = (n) => (n / 1_000_000).toFixed(1);
  return { percent, label: `Downloading ${mb(Math.min(received, total))} of ${mb(total)} MB…` };
}

/** Hosts a downloaded XPI may legitimately come from (after redirects). */
const DOWNLOAD_HOSTS = new Set([
  "addons.mozilla.org",
  "addons.cdn.mozilla.net",
]);

const DOWNLOAD_PATH_RE = /^\/firefox\/downloads\/file\/\d+\/[^/]+\.xpi$/;

/**
 * Validate a file-download URL taken from the AMO API. Returns the
 * normalized href or null. This is the allowlist the background enforces
 * for both the fetch (converted path) and management.install (patched
 * path) — the URL in the page DOM is never trusted for either.
 */
function validateDownloadUrl(rawUrl) {
  if (typeof rawUrl !== "string" || rawUrl.length > 2048) return null;
  let url;
  try {
    url = new URL(rawUrl);
  } catch {
    return null;
  }
  if (url.protocol !== "https:") return null;
  if (!DOWNLOAD_HOSTS.has(url.hostname)) return null;
  if (url.username || url.password) return null;
  if (url.port !== "" && url.port !== "443") return null;
  if (url.search || url.hash) return null;
  if (!DOWNLOAD_PATH_RE.test(url.pathname)) return null;
  const file = decodeSegment(url.pathname.split("/").pop() ?? "");
  if (file === null || !file.endsWith(".xpi")) return null;
  return url.href;
}

const ICON_PATH_RE = /^\/user-media\/addon_icons\/\d+\/[A-Za-z0-9_-]+\.(png|jpg|jpeg|gif|webp|svg)$/i;

/**
 * Validate an add-on icon URL from the AMO API before the popup shows it:
 * https on an AMO host, default port, no credentials, under
 * /user-media/addon_icons/. AMO's cache-busting query is kept. Returns
 * the normalized href or null.
 */
function validateIconUrl(rawUrl) {
  if (typeof rawUrl !== "string" || rawUrl.length === 0 || rawUrl.length > 512) return null;
  let url;
  try {
    url = new URL(rawUrl);
  } catch {
    return null;
  }
  if (url.protocol !== "https:") return null;
  if (!DOWNLOAD_HOSTS.has(url.hostname)) return null;
  if (url.username || url.password) return null;
  if (url.port !== "" && url.port !== "443") return null;
  if (url.hash) return null;
  if (!ICON_PATH_RE.test(url.pathname)) return null;
  return url.href;
}

/** Flat, sanitized download filename (Ladybird rejects subdirectories). */
function xpiFilename(slug, version, { converted = false } = {}) {
  const safeSlug = String(slug ?? "")
    .normalize("NFKD")
    .replace(/[^A-Za-z0-9-]/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
  const safeVersion = String(version ?? "")
    .replace(/[^A-Za-z0-9.]/g, "")
    .replace(/\.{2,}/g, ".")
    .replace(/^\.+|\.+$/g, "")
    .slice(0, 40);
  const base = safeSlug || "addon";
  const ver = safeVersion ? `-${safeVersion}` : "";
  const suffix = converted ? "-converted" : "";
  return `ladybird-web-store-${base}${ver}${suffix}.xpi`;
}

// Pure AMO DOM finders: they take a document-like object and only call
// querySelector/querySelectorAll, so tests can drive them with a fake
// document and the content script with the real one. Selectors are the
// research-verified AMO hooks (docs/research/amo.md): class-based,
// never text-based.

function findDetailMount(doc) {
  const cta = doc.querySelector(".GetFirefoxButton-button");
  const install = doc.querySelector(".Addon-install");
  const wrapper = doc.querySelector(".InstallButtonWrapper");
  return {
    mount: install ?? wrapper ?? cta?.parentElement ?? null,
    cta,
    downloadLink: doc.querySelector(".InstallButtonWrapper-download-link"),
  };
}

function findCardLinks(doc) {
  return [...doc.querySelectorAll("a.SearchResult-link")];
}

/**
 * SPA reconciler for the detail mount (round-1 attacker F3). AMO's
 * React router reuses the .Addon-install node across add-on->add-on
 * navigations; the old code inserted a fresh .lws-root per slug and
 * removed none, accumulating live buttons for stale slugs.
 * reconcileDetailRoot(mount, slug) removes every .lws-root child
 * except the first one already tagged with `slug`, and returns that
 * surviving root (or null when a fresh render is needed).
 */
function reconcileDetailRoot(mount, slug) {
  if (!mount || !mount.children) return null;
  // Real DOM children is an HTMLCollection (array-like, NOT an Array);
  // spreading handles both that and plain arrays in tests.
  const roots = [...mount.children].filter((c) => c?.classList?.contains("lws-root"));
  const keep = roots.find((c) => c.dataset?.lwsSlug === slug) ?? null;
  for (const root of roots) {
    if (root !== keep) root.remove?.();
  }
  return keep;
}

/**
 * Same bug pattern for listing cards: a reused .SearchResult-contents
 * node keeps the previous slug's button (and click closure).
 * Returns "current" when an existing button already targets `slug`,
 * "removed" when a stale button/wrap was removed, and "none" when
 * there was no button. Buttons are tagged via dataset.lwsSlug by the
 * content script; untagged legacy buttons count as stale.
 */
function removeStaleCardButton(contents, slug) {
  const btn = contents?.querySelector?.(".lws-card-btn");
  if (!btn) return "none";
  if (btn.dataset?.lwsSlug === slug) return "current";
  const wrap = btn.closest?.(".lws-card-wrap") ?? btn;
  wrap.remove?.();
  return "removed";
}

// Pure message validation shared by background, content script and popup.
// The background's onMessage listener is reachable by any script in this
// extension's contexts (and, in principle, by hostile pages if sender
// checks ever regressed), so every field is re-validated here against a
// per-type allowlist. Unknown types and unexpected fields are rejected.


const MESSAGE_TYPES = new Set([
  "getAddonState",
  "analyzeAddon",
  "installAddon",
  "listInstalled",
  "getCapabilities",
  "updateAddons",
  "checkUpdates",
]);

const MAX_MESSAGE_KEYS = 8;
const MAX_UPDATE_IDS = 100;

function isPlainMessageObject(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function rejectMessage(error) {
  return { ok: false, error };
}

/**
 * Validate an incoming runtime message.
 * Returns { ok:true, type, payload } with normalized fields, or
 * { ok:false, error }. Never throws on hostile input.
 */
function validateMessage(message) {
  if (!isPlainMessageObject(message)) return rejectMessage("message must be an object");
  const keys = Object.keys(message);
  if (keys.length === 0 || keys.length > MAX_MESSAGE_KEYS) {
    return rejectMessage("message has an unexpected shape");
  }
  if (typeof message.type !== "string" || !MESSAGE_TYPES.has(message.type)) {
    return rejectMessage("unknown message type");
  }
  const allowed =
    message.type === "installAddon"
      ? ["type", "identifier", "locale", "converted"]
      : ["type", "identifier", "locale"];
  if (message.type === "listInstalled" || message.type === "getCapabilities" || message.type === "checkUpdates") {
    if (keys.length !== 1) return rejectMessage("unexpected fields for this message type");
    return { ok: true, type: message.type, payload: {} };
  }
  if (message.type === "updateAddons") {
    if (keys.length !== 2 || !Array.isArray(message.ids)) {
      return rejectMessage("updateAddons needs exactly an ids array");
    }
    if (message.ids.length === 0 || message.ids.length > MAX_UPDATE_IDS) {
      return rejectMessage(`ids must hold 1 to ${MAX_UPDATE_IDS} add-on ids`);
    }
    const ids = [];
    for (const raw of message.ids) {
      const id = validateAddonIdentifier(raw);
      if (id === null) return rejectMessage("invalid add-on id");
      if (!ids.includes(id)) ids.push(id);
    }
    return { ok: true, type: message.type, payload: { ids } };
  }
  for (const key of keys) {
    if (!allowed.includes(key)) return rejectMessage(`unexpected field: ${key}`);
  }
  const identifier = validateAddonIdentifier(message.identifier);
  if (identifier === null) return rejectMessage("invalid add-on identifier");
  let locale = null;
  if (message.locale !== undefined) {
    if (!isValidLocale(message.locale)) return rejectMessage("invalid locale");
    locale = message.locale;
  }
  const payload = { identifier, locale };
  if (message.type === "installAddon") {
    if (message.converted !== undefined && typeof message.converted !== "boolean") {
      return rejectMessage("converted must be a boolean");
    }
    payload.converted = message.converted === true;
  }
  return { ok: true, type: message.type, payload };
}

function errorResponse(code, message, retryable = false) {
  return { ok: false, error: { code, message, retryable } };
}

/**
 * Map a raw management.install rejection (or any install-handler
 * error without a code) to a distinct user-facing message.
 * Round-2 attacker F2 / judge item 1: every patched-path rejection
 * was flattened to "Something went wrong", hiding the routine
 * user-cancel and the security-relevant hash mismatch. The patched
 * Ladybird contract rejects with plain Errors (code undefined);
 * known substrings map to specific messages, everything else keeps
 * the (sanitized, truncated) original message.
 * Retryable semantics (lead round-4 decision): user-cancel IS
 * retryable — the user may change their mind and click again —
 * as are profile-busy and hash-mismatch; signature and bad-url
 * rejections are not retryable without a different package/URL.
 */
function describeInstallRejection(error) {
  const raw = typeof error?.message === "string" ? error.message : String(error ?? "");
  const clean = raw.replace(/[\u0000-\u001f\u007f]+/g, " ").trim().slice(0, 200);
  if (/user cancelled|cancelled the installation|installation cancelled/i.test(clean)) {
    return { code: "install-cancelled", message: "Installation cancelled in Ladybird's prompt", retryable: true };
  }
  if (/hash.*(does not match|mismatch)|hash mismatch/i.test(clean)) {
    return { code: "hash-mismatch", message: "Download failed: the package hash did not match AMO's record. Nothing was installed.", retryable: true };
  }
  if (/another copy of ladybird is using this profile/i.test(clean)) {
    return { code: "profile-busy", message: "Ladybird could not open its install prompt because another copy is using this profile. Try again from your normal Ladybird window.", retryable: true };
  }
  if (/signature|unsigned|not signed|certificate|signing/i.test(clean)) {
    return { code: "signature-rejected", message: "Ladybird rejected the package's signature. Nothing was installed.", retryable: false };
  }
  if (/must be an https|https url/i.test(clean)) {
    return { code: "bad-url", message: "Ladybird refused the download URL (it must be an https AMO URL). Nothing was installed.", retryable: false };
  }
  return {
    code: "install-failed",
    message: clean ? `Ladybird could not install the add-on: ${clean}` : "Ladybird could not install the add-on. Please try again.",
    retryable: true,
  };
}

/**
 * Classify an installAddon response for display (round-2 attacker
 * F3/F5): an ok response whose download was interrupted must NOT be
 * shown as a successful save, and converter warnings must reach the
 * user. Pure so content and tests share one interpretation.
 * Returns {kind:"error"|"interrupted"|"patched"|"saved", message?,
 * warnings: string[], filename}.
 */
function classifyInstallResponse(response) {
  const warnings = Array.isArray(response?.warnings)
    ? response.warnings.filter((w) => typeof w === "string").slice(0, 10)
    : [];
  if (!response?.ok) {
    return {
      kind: "error",
      message: response?.error?.message ?? "Install failed. Please try again.",
      retryable: response?.error?.retryable === true,
      warnings,
      filename: null,
    };
  }
  if (response.method === "patched-install" || response.method === "patched-install-converted") {
    return { kind: "patched", warnings, filename: response.filename ?? null };
  }
  if (response.completion !== undefined && response.completion !== "complete") {
    return {
      kind: "interrupted",
      message: "The download was interrupted before it finished, so the saved file is incomplete. Please try again.",
      warnings,
      filename: response.filename ?? null,
    };
  }
  return { kind: "saved", warnings, filename: response.filename ?? null };
}

/**
 * Whether the AMO page offers "Install converted (unsigned)" for an
 * analyzeAddon response: only when the report has a gap the conversion
 * addresses (not ignored-key or scan-incomplete alone, as in
 * reportNeedsConversion) and Ladybird says unsigned installs are
 * allowed. Stock Ladybird cannot say, so it is not offered there.
 * `force` is the e2e converted leg's override.
 */
function offersConvertedInstall(analysis, { force = false } = {}) {
  if (!analysis?.ok || !Array.isArray(analysis.report?.gaps)) return false;
  const convertible = analysis.report.gaps.some(
    (g) => g && g.kind !== "ignored-key" && g.kind !== "scan-incomplete",
  );
  return convertible && (analysis.allowUnsigned === true || force === true);
}

// AMO content script. Reads the AMO DOM, renders the "Add to Ladybird"
// button + compatibility badge + install panel, and asks the background
// (via validated messages) to do all network/install work. This script
// never fetches, never uses innerHTML: every remote string reaches the
// page through textContent.
//
// SPA survival (research/amo.md): AMO is a pushState React app inside
// #react-view, so a MutationObserver plus a URL poll re-render on route
// changes. Rendering is idempotent per mount point + slug.



if (!globalThis.__lwsContentInjected) {
  globalThis.__lwsContentInjected = true;

  const lwsDoc = document;
  let lwsGeneration = 0;
  let lwsScheduled = false;
  let lwsLastHref = location.href;

  function lwsEl(tag, className, text) {
    const el = lwsDoc.createElement(tag);
    if (className) el.className = className;
    if (text !== undefined) el.textContent = text;
    return el;
  }

  function lwsSend(message) {
    const api = globalThis.browser?.runtime;
    if (!api || typeof api.sendMessage !== "function") {
      return Promise.reject(new Error("extension messaging unavailable"));
    }
    // The background may not have registered its listener yet on a cold
    // start (observed in the runtime probe); retry a bounded few times.
    let attempts = 0;
    const attempt = () => {
      attempts += 1;
      return Promise.resolve(api.sendMessage(message)).catch((error) => {
        if (attempts < 6 && /Could not establish connection/.test(String(error?.message ?? error))) {
          return new Promise((resolve) => setTimeout(resolve, 250)).then(attempt);
        }
        throw error;
      });
    };
    return attempt();
  }

  // Runs analyzeAddon over the background's "lws-analyze" port, which
  // reports download progress before the result. If the port closes
  // without a result (for example on a cold start), falls back to a
  // plain message without progress.
  function lwsAnalyze(message, onProgress) {
    const api = globalThis.browser?.runtime;
    if (!api || typeof api.connect !== "function") return lwsSend(message);
    return new Promise((resolve, reject) => {
      let settled = false;
      const fallback = () => {
        if (settled) return;
        settled = true;
        lwsSend(message).then(resolve, reject);
      };
      let port;
      try {
        port = api.connect({ name: "lws-analyze" });
      } catch {
        fallback();
        return;
      }
      port.onMessage.addListener((m) => {
        if (m?.kind === "progress") {
          try { onProgress(m); } catch { /* display only */ }
        } else if (m?.kind === "result" && !settled) {
          settled = true;
          resolve(m.response);
        }
      });
      port.onDisconnect.addListener(fallback);
      try {
        port.postMessage(message);
      } catch {
        fallback();
      }
    });
  }

  // A progress bar with a label; percent null shows a moving bar.
  function lwsProgressBar() {
    const wrap = lwsEl("div", "lws-progress");
    const label = lwsEl("div", "lws-progress-label", "Checking compatibility…");
    const track = lwsEl("div", "lws-progress-track");
    const fill = lwsEl("div", "lws-progress-fill");
    track.setAttribute("role", "progressbar");
    track.setAttribute("aria-valuemin", "0");
    track.setAttribute("aria-valuemax", "100");
    track.append(fill);
    wrap.append(label, track);
    const set = (progress) => {
      const { percent, label: text } = analyzeProgress(progress);
      label.textContent = text;
      if (percent === null) {
        track.classList.add("lws-progress-indeterminate");
        track.removeAttribute("aria-valuenow");
        fill.style.width = "";
      } else {
        track.classList.remove("lws-progress-indeterminate");
        track.setAttribute("aria-valuenow", String(percent));
        fill.style.width = `${percent}%`;
      }
    };
    set(null);
    return { element: wrap, set };
  }

  function lwsHideNags() {
    for (const el of lwsDoc.querySelectorAll(".GetFirefoxBanner")) {
      el.classList.add("lws-hidden");
    }
    for (const el of lwsDoc.querySelectorAll(".QRCard")) {
      el.classList.add("lws-hidden");
    }
  }

  function lwsShowPanel(panel, filename, method, warnings) {
    panel.textContent = "";
    panel.hidden = false;
    const title = lwsEl(
      "strong",
      "lws-panel-title",
      method === "patched-install" || method === "patched-install-converted"
        ? "Installed via Ladybird:"
        : "Finish installing in about:extensions:",
    );
    panel.append(title);
    const steps = lwsEl("ol", "lws-steps");
    const viaPrompt = method === "patched-install" || method === "patched-install-converted";
    const stepTexts =
      viaPrompt
        ? ["Ladybird's install prompt was confirmed and the add-on is installed. You can manage it in about:extensions."]
        : [
            "Open a new tab and type this address:",
            "Click “Install from file”, then pick the downloaded file.",
          ];
    for (const [i, text] of stepTexts.entries()) {
      const li = lwsEl("li", null, text);
      if (i === 0 && !viaPrompt) {
        const code = lwsEl("code", "lws-code", "about:extensions");
        const copyInput = lwsEl("input", "lws-copy-input");
        copyInput.value = "about:extensions";
        copyInput.readOnly = true;
        copyInput.setAttribute("aria-label", "about:extensions address");
        const copyBtn = lwsEl("button", "lws-copy-btn", "Copy");
        copyBtn.type = "button";
        copyBtn.addEventListener("click", async () => {
          try {
            await navigator.clipboard.writeText("about:extensions");
            copyBtn.textContent = "Copied";
          } catch {
            copyInput.select();
            copyBtn.textContent = "Selected";
          }
        });
        li.append(" ", code, " ", copyInput, " ", copyBtn);
      }
      steps.append(li);
    }
    panel.append(steps);
    if (filename) {
      const fileLine = lwsEl(
        "div",
        "lws-filename",
        method === "patched-install"
          ? "Ladybird will install the signed package directly."
          : method === "patched-install-converted"
            ? `A copy of the converted package stays in your Downloads folder: ${filename}`
            : `Downloaded: ${filename} (in your Downloads folder)`,
      );
      panel.append(fileLine);
    }
    if (Array.isArray(warnings) && warnings.length > 0) {
      panel.append(lwsEl("div", "lws-panel-title", "Conversion notes:"));
      const list = lwsEl("ul", "lws-gaps");
      for (const w of warnings) list.append(lwsEl("li", null, w));
      panel.append(list);
    }
  }

  async function lwsRunInstall({ slug, locale, converted, button, badge, panel }) {
    button.disabled = true;
    button.textContent = "Downloading…";
    const response = await lwsSend({
      type: "installAddon",
      identifier: slug,
      locale,
      converted: converted === true,
    }).catch((error) => ({ ok: false, error: { message: String(error?.message ?? error) } }));
    // Attacker F3/F5: never present an interrupted download as saved,
    // and always surface converter warnings.
    const outcome = classifyInstallResponse(response);
    if (outcome.kind === "error" || outcome.kind === "interrupted") {
      button.disabled = false;
      button.textContent = "Try again";
      badge.textContent = outcome.message;
      badge.className = "lws-badge lws-badge-error";
      badge.hidden = false;
      panel.hidden = true;
      panel.textContent = "";
      return;
    }
    button.textContent = outcome.kind === "patched" ? "Installed" : "Saved — finish in about:extensions";
    lwsShowPanel(panel, outcome.filename, response.method, outcome.warnings);
  }

  async function lwsRenderDetail(parsed) {
    const { mount, cta } = findDetailMount(lwsDoc);
    lwsHideNags();
    if (!mount) return;
    // Round-1 attacker F3: React reuses the mount node across SPA
    // navigations. Always tear down stale roots (other slugs and
    // duplicates) before rendering; never accumulate live buttons.
    const existing = reconcileDetailRoot(mount, parsed.slug);
    if (existing) return;
    // Only a genuinely new render invalidates in-flight work. (Incrementing
    // on every observer tick would strand the button at "Checking…":
    // AMO mutates constantly during hydration.)
    const generation = ++lwsGeneration;

    if (cta) cta.classList.add("lws-hidden");

    const root = lwsEl("div", "lws-root");
    root.dataset.lwsSlug = parsed.slug;
    const button = lwsEl("button", "lws-button", "Checking…");
    button.type = "button";
    const badge = lwsEl("div", "lws-badge");
    badge.hidden = true;
    const panel = lwsEl("div", "lws-panel");
    panel.hidden = true;
    root.append(button, badge, panel);
    mount.insertBefore(root, mount.firstChild);

    let stateResponse;
    try {
      stateResponse = await lwsSend({
        type: "getAddonState",
        identifier: parsed.slug,
        locale: parsed.locale,
      });
    } catch {
      if (generation !== lwsGeneration) return;
      button.textContent = "Add to Ladybird";
      button.disabled = false;
      badge.textContent = "Could not reach the extension background. Click to try again.";
      badge.className = "lws-badge lws-badge-error";
      badge.hidden = false;
      button.onclick = () => { root.remove(); lwsRenderDetail(parsed); };
      lwsReportE2e(parsed.slug, "error", button.textContent);
      return;
    }
    if (generation !== lwsGeneration) return;
    if (!stateResponse?.ok) {
      button.textContent = "Add to Ladybird";
      button.disabled = false;
      badge.textContent = stateResponse?.error?.message ?? "Could not check this add-on.";
      badge.className = "lws-badge lws-badge-error";
      badge.hidden = false;
      lwsReportE2e(parsed.slug, "error", button.textContent);
      return;
    }
    const info = stateResponse.addon;
    if (!info.installable) {
      button.disabled = true;
      button.textContent = info.reason ?? "Not supported in Ladybird";
      badge.textContent = info.reason ?? "";
      badge.className = "lws-badge lws-badge-error";
      badge.hidden = false;
      lwsReportE2e(parsed.slug, "unsupported", button.textContent);
      return;
    }
    if (info.state === "installed") {
      button.disabled = true;
      button.textContent = "Installed";
      lwsReportE2e(parsed.slug, "installed", button.textContent);
    } else if (info.state === "update-available") {
      button.textContent = `Update to v${info.version}`;
      button.disabled = false;
      lwsReportE2e(parsed.slug, "update-available", button.textContent);
    } else {
      button.textContent = "Add to Ladybird";
      button.disabled = false;
      lwsReportE2e(parsed.slug, "installable", button.textContent);
    }
    button.onclick = () => {
      lwsRunInstall({ slug: parsed.slug, locale: parsed.locale, converted: false, button, badge, panel }).catch(() => {
        button.disabled = false;
        button.textContent = "Try again";
      });
    };
    // E2e flavor only (no-op stub in release): click-through install.
    lwsMaybeE2eClick(button, parsed.slug);

    // Compatibility analysis fills in the badge asynchronously.
    // Lead round-3 decision: auto-analyze on view only when AMO's
    // file.size <= 15 MB (decimal; see AUTO_ANALYZE_MAX_BYTES in
    // lib/amo-url.js, the single definition); larger packages get an
    // explicit button so viewing a page never silently downloads
    // a big XPI.
    const lwsFillBadge = async () => {
      const progress = lwsProgressBar();
      badge.textContent = "";
      badge.className = "lws-badge";
      badge.hidden = false;
      badge.append(progress.element);
      let analysis;
      try {
        analysis = await lwsAnalyze(
          { type: "analyzeAddon", identifier: parsed.slug, locale: parsed.locale },
          (m) => { if (generation === lwsGeneration) progress.set(m); },
        );
      } catch (error) {
        if (generation === lwsGeneration) progress.element.remove();
        throw error;
      }
      if (generation !== lwsGeneration) return;
      progress.element.remove();
      if (!analysis?.ok) {
        badge.textContent = analysis?.error?.message ?? "Could not check compatibility.";
        badge.className = "lws-badge lws-badge-error";
        throw new Error("analysis failed");
      }
      const report = analysis.report;
      const scanIncomplete =
        report.scanComplete === false || (report.gaps ?? []).some((g) => g.kind === "scan-incomplete");
      if (report.verdict === "works" && !scanIncomplete) {
        badge.textContent = "Compatible with Ladybird";
        badge.className = "lws-badge lws-badge-ok";
        badge.hidden = false;
      } else if (report.verdict === "partial" || scanIncomplete) {
        // Judge item 3: never offer conversion the background would
        // refuse. Ignored-key-only reports are "works" at the
        // analyzer level; double-check here with the same rule.
        // Round 5 (R4-F1): a scan-incomplete gap alone makes the
        // verdict partial ("not fully analyzed") and is listed
        // below, but — like ignored-key — it does not by itself
        // authorize the unsigned conversion (mirrors
        // reportNeedsConversion in lib/analyzer.js, not bundled
        // here, so the rule is replicated with this comment).
        const gaps = report.gaps ?? [];
        const hasConvertible = gaps.some(
          (g) => g.kind !== "ignored-key" && g.kind !== "scan-incomplete",
        );
        if (!hasConvertible && !scanIncomplete) {
          badge.textContent = "Compatible with Ladybird";
          badge.className = "lws-badge lws-badge-ok";
          badge.hidden = false;
          return;
        }
        badge.textContent = "";
        badge.className = "lws-badge";
        badge.hidden = false;
        const head = lwsEl(
          "div",
          null,
          !hasConvertible
            ? "Partial — not fully analyzed:"
            : scanIncomplete
              ? "Some features may not work in Ladybird (scan incomplete):"
              : "Some features may not work in Ladybird:",
        );
        badge.append(head);
        const list = lwsEl("ul", "lws-gaps");
        for (const gap of gaps.slice(0, 6)) {
          list.append(lwsEl("li", null, gap.detail));
        }
        badge.append(list);
        // The converted (unsigned) install is offered only when Ladybird
        // says unsigned installs are allowed (patched Ladybird's
        // management.getInstallPolicy); otherwise it could only fail.
        if (offersConvertedInstall(analysis, { force: lwsE2eForcesConvertOffer() })) {
          const warn = lwsEl(
            "div",
            "lws-convert-warn",
            "The converted package is unsigned: it loses Mozilla's signature, and Ladybird asks you to trust it.",
          );
          const convertBtn = lwsEl("button", "lws-convert-btn", "Install converted (unsigned)");
          convertBtn.type = "button";
          convertBtn.onclick = () => {
            convertBtn.disabled = true;
            lwsRunInstall({ slug: parsed.slug, locale: parsed.locale, converted: true, button, badge, panel })
              .catch(() => {
                button.disabled = false;
                button.textContent = "Try again";
              })
              .finally(() => {
                convertBtn.disabled = false;
              });
          };
          badge.append(warn, convertBtn);
          lwsMaybeE2eConvertClick(convertBtn, parsed.slug);
        }
      } else if (report.verdict === "unsupported") {
        const detail = report.gaps?.find((g) => g.kind === "fatal")?.detail;
        button.disabled = true;
        button.textContent = "Not supported in Ladybird";
        badge.textContent = detail ?? "This add-on cannot run in Ladybird.";
        badge.className = "lws-badge lws-badge-error";
        badge.hidden = false;
        lwsReportE2e(parsed.slug, "unsupported", button.textContent);
      }
    };
    if (shouldAutoAnalyze(info.fileSize)) {
      lwsFillBadge().catch(() => { /* badge is best-effort */ });
    } else {
      // Decimal MB via the shared lib helper: the same unit the
      // AUTO_ANALYZE_MAX_BYTES threshold is defined in.
      const sizeLabel = packageSizeLabel(info.fileSize) ?? "an unknown size";
      const checkBtn = lwsEl("button", "lws-check-btn", "Check compatibility");
      checkBtn.type = "button";
      const note = lwsEl("div", "lws-check-note", `Downloads ${sizeLabel} from AMO to scan the add-on.`);
      checkBtn.onclick = () => {
        lwsFillBadge().catch(() => {
          if (generation !== lwsGeneration) return;
          const retry = lwsEl("button", "lws-check-btn", "Try again");
          retry.type = "button";
          retry.onclick = () => { retry.remove(); lwsFillBadge().catch(() => {}); };
          badge.append(" ", retry);
        });
      };
      badge.textContent = "";
      badge.className = "lws-badge";
      badge.hidden = false;
      badge.append(checkBtn, note);
    }
  }

  function lwsRenderCards() {
    lwsHideNags();
    for (const link of findCardLinks(lwsDoc)) {
      const slug = slugFromCardHref(link.getAttribute("href") ?? "");
      if (!slug) continue;
      const contents = link.closest(".SearchResult-contents") ?? link.parentElement;
      if (!contents) continue;
      // Attacker F3 (cards): a reused card node keeps the previous
      // slug's closure unless the button is re-tagged/replaced.
      if (removeStaleCardButton(contents, slug) === "current") continue;
      const wrap = lwsEl("div", "lws-card-wrap");
      const btn = lwsEl("button", "lws-card-btn", "Add to Ladybird");
      btn.dataset.lwsSlug = slug;
      btn.type = "button";
      const status = lwsEl("span", "lws-card-status");
      status.hidden = true;
      btn.addEventListener("click", async () => {
        btn.disabled = true;
        status.hidden = false;
        status.textContent = "Checking…";
        const parsed = parseAmoUrl(location.href);
        try {
          const response = await lwsSend({
            type: "installAddon",
            identifier: slug,
            locale: parsed?.locale ?? undefined,
            converted: false,
          });
          if (!response?.ok) {
            status.textContent = response?.error?.message ?? "Open the add-on page to install.";
            btn.disabled = false;
            btn.textContent = "Try again";
            return;
          }
          const outcome = classifyInstallResponse(response);
          if (outcome.kind === "interrupted") {
            status.textContent = outcome.message;
            btn.disabled = false;
            btn.textContent = "Try again";
            return;
          }
          status.textContent =
            outcome.kind === "patched"
              ? "Installed via Ladybird."
              : `Saved ${outcome.filename ?? ""} — open the add-on page for about:extensions steps.`;
          btn.textContent = "Saved";
        } catch {
          status.textContent = "Open the add-on page to install.";
          btn.disabled = false;
        }
      });
      wrap.append(btn, status);
      contents.append(wrap);
    }
  }

  function lwsRender() {
    try {
      const parsed = parseAmoUrl(location.href);
      if (!parsed) return;
      if (parsed.kind === "detail") {
        lwsRenderDetail(parsed);
        lwsRenderCards();
      } else {
        lwsRenderCards();
      }
    } catch (error) {
      console.error("lws render failed", error);
    }
  }

  function lwsSchedule() {
    if (lwsScheduled) return;
    lwsScheduled = true;
    const run = () => {
      lwsScheduled = false;
      lwsRender();
    };
    if (typeof requestAnimationFrame === "function") requestAnimationFrame(run);
    else setTimeout(run, 50);
  }

  function lwsReportE2e() {}
function lwsMaybeE2eClick() {}
function lwsMaybeE2eConvertClick() {}
function lwsE2eForcesConvertOffer() { return false; }

  const lwsTarget = lwsDoc.getElementById("react-view") ?? lwsDoc.body;
  if (lwsTarget && typeof MutationObserver === "function") {
    new MutationObserver(lwsSchedule).observe(lwsTarget, { childList: true, subtree: true });
  }
  addEventListener("popstate", lwsSchedule);
  setInterval(() => {
    if (location.href !== lwsLastHref) {
      lwsLastHref = location.href;
      lwsSchedule();
    }
  }, 400);

  lwsRender();
}
