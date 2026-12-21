// Pure AMO API response mapping. No network here: the background fetches
// and hands the parsed JSON to parseApiAddon(). Everything else is
// validated before use (the API is remote input, i.e. untrusted).

import {
  validateDownloadUrl,
  validateGuid,
  validateIconUrl,
  validateSlug,
} from "./amo-url.js";

export const MAX_XPI_BYTES = 200_000_000;
export const KNOWN_TYPES = new Set([
  "extension",
  "statictheme",
  "dictionary",
  "language",
]);

const HASH_RE = /^sha256:([0-9a-f]{64})$/i;

export class AmoApiError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "AmoApiError";
    this.code = code;
  }
}

/**
 * Pick a localized string. AMO returns locale objects even with ?lang=
 * (docs/research/amo.md). Order: exact locale, its language prefix,
 * en-US, then first own string value in sorted-key order (deterministic).
 * Only own properties are read, so "__proto__" keys in hostile JSON
 * cannot pollute anything.
 */
export function pickLocalized(value, locale, defaultLocale) {
  if (typeof value === "string") return value;
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const candidates = [];
  if (typeof locale === "string" && locale) candidates.push(locale);
  if (typeof locale === "string" && locale.includes("-")) {
    candidates.push(locale.split("-")[0]);
  }
  if (typeof defaultLocale === "string" && defaultLocale) {
    candidates.push(defaultLocale);
  }
  candidates.push("en-US");
  for (const key of candidates) {
    if (Object.hasOwn(value, key) && typeof value[key] === "string") {
      return value[key];
    }
  }
  for (const key of Object.keys(value).sort()) {
    if (typeof value[key] === "string") return value[key];
  }
  return null;
}

/**
 * Normalize + validate one AMO addon document.
 * Throws AmoApiError with a stable code on malformed input; the caller
 * maps codes to user-facing messages (404 is handled by the fetch layer).
 */
export function parseApiAddon(json, { locale } = {}) {
  if (!json || typeof json !== "object" || Array.isArray(json)) {
    throw new AmoApiError("bad-response", "AMO returned an unexpected response");
  }
  const id = json.id;
  if (!Number.isSafeInteger(id) || id <= 0) {
    throw new AmoApiError("bad-response", "AMO response has no valid add-on id");
  }
  const slug = validateSlug(json.slug);
  if (slug === null) {
    throw new AmoApiError("bad-response", "AMO response has no valid slug");
  }
  const guid = validateGuid(json.guid);
  if (guid === null) {
    throw new AmoApiError("bad-response", "AMO response has no valid GUID");
  }
  const type = typeof json.type === "string" ? json.type : "unknown";
  const name =
    pickLocalized(json.name, locale, json.default_locale) ?? slug;
  const summary = pickLocalized(json.summary, locale, json.default_locale);

  const cv = json.current_version;
  if (!cv || typeof cv !== "object" || Array.isArray(cv)) {
    throw new AmoApiError("bad-response", "AMO response has no current version");
  }
  const version = typeof cv.version === "string" ? cv.version : "";
  const file = cv.file;
  if (!version || !file || typeof file !== "object") {
    throw new AmoApiError("bad-response", "AMO response has no downloadable file");
  }
  const fileUrl = validateDownloadUrl(file.url);
  if (fileUrl === null) {
    throw new AmoApiError(
      "bad-file-url",
      "AMO file URL is outside the allowed download hosts",
    );
  }
  const hashMatch = typeof file.hash === "string" ? HASH_RE.exec(file.hash) : null;
  if (!hashMatch) {
    throw new AmoApiError("bad-hash", "AMO file hash is malformed");
  }
  const size = file.size;
  if (!Number.isSafeInteger(size) || size < 0 || size > MAX_XPI_BYTES) {
    throw new AmoApiError("too-large", "AMO file size exceeds the limit");
  }
  const compatibility =
    cv.compatibility && typeof cv.compatibility === "object" && !Array.isArray(cv.compatibility)
      ? cv.compatibility
      : {};

  const icons = json.icons && typeof json.icons === "object" && !Array.isArray(json.icons) ? json.icons : {};
  const iconUrl = validateIconUrl(icons["64"]) ?? validateIconUrl(json.icon_url);

  return {
    id,
    slug,
    guid,
    iconUrl,
    type,
    status: typeof json.status === "string" ? json.status : null,
    isDisabled: json.is_disabled === true,
    name,
    summary,
    defaultLocale:
      typeof json.default_locale === "string" ? json.default_locale : null,
    amoUrl: `https://addons.mozilla.org/en-US/firefox/addon/${encodeURIComponent(slug)}/`,
    currentVersion: {
      version,
      compatibilityFirefox: Object.hasOwn(compatibility, "firefox")
        ? compatibility.firefox
        : null,
      file: {
        id: Number.isSafeInteger(file.id) ? file.id : null,
        url: fileUrl,
        hash: `sha256:${hashMatch[1].toLowerCase()}`,
        size,
      },
    },
  };
}

const TYPE_REASONS = {
  statictheme: "Not supported: themes cannot be installed in Ladybird yet",
  dictionary: "Not supported: dictionaries cannot be installed in Ladybird yet",
  language: "Not supported: language packs cannot be installed in Ladybird yet",
  theme: "Not supported: themes cannot be installed in Ladybird yet",
  sitepermission: "Not supported: site permissions cannot be installed in Ladybird yet",
};

/**
 * Decide whether an add-on may be installed at all, independent of the
 * compatibility analyzer. Returns { installable, reason }.
 */
export function gateAddon(addon) {
  if (!addon || typeof addon !== "object") {
    return { installable: false, reason: "Not supported: unknown add-on" };
  }
  if (addon.type !== "extension") {
    return {
      installable: false,
      reason:
        TYPE_REASONS[addon.type] ??
        `Not supported: add-on type "${String(addon.type)}" is not an extension`,
    };
  }
  if (addon.isDisabled || addon.status !== "public") {
    return { installable: false, reason: "Not supported: this add-on is disabled" };
  }
  if (!addon.currentVersion?.compatibilityFirefox) {
    return {
      installable: false,
      reason: "Not supported: this add-on is not available for Firefox",
    };
  }
  if (!addon.currentVersion?.file?.url) {
    return { installable: false, reason: "Not supported: no downloadable file" };
  }
  return { installable: true, reason: null };
}
