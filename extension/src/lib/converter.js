// Opt-in conversion layer: repackage a signed XPI as an unsigned one
// Ladybird can load with the compat shim, changing as little as
// possible. Research (ladybird-api-support.md) showed Ladybird ignores
// unknown keys/permissions instead of rejecting them, so this file
// deliberately does NOT mass-strip keys: it only
//   1. removes META-INF/ signatures (case-insensitive),
//   2. fixes the handful of modelled-but-invalid shapes Ladybird
//      rejects at load (see fixManifest), refusing ones it cannot fix
//      (MV3 service_worker-only backgrounds are unsupported outright),
//   3. injects ladybird-compat.js first in background scripts, content
//      scripts and extension HTML pages.
// The gecko id is preserved verbatim. Input objects are never mutated.

import { analyzeAddon, createScanSession } from "./analyzer.js";
import { createZip, readZip } from "./zip.js";

export const SHIM_FILENAME = "lws-ladybird-compat.js";
const MAX_MANIFEST_BYTES = 1024 * 1024;

export class ConvertError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "ConvertError";
    this.code = code;
  }
}

function decodeUtf8(bytes, what) {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new ConvertError("bad-encoding", `${what} is not valid UTF-8`);
  }
}

const encoder = new TextEncoder();

function isPlainObject(v) {
  return !!v && typeof v === "object" && !Array.isArray(v);
}

const HTML_PAGE_FIELDS = [
  (m) => m.background?.page,
  (m) => m.options_ui?.page,
  (m) => m.options_page,
  (m) => m.browser_action?.default_popup,
  (m) => m.page_action?.default_popup,
  (m) => m.action?.default_popup,
  (m) => m.sidebar_action?.default_panel,
  (m) => m.devtools_page,
  (m) => (isPlainObject(m.chrome_url_overrides) ? Object.values(m.chrome_url_overrides) : []),
];

/**
 * Normalize a manifest page path to a package entry name: strip a
 * leading "/", resolve "./" and "seg/../" (clamped at the root).
 * Round-1 attacker F2: manifests spell pages "./popup.html",
 * "/popup.html", "pages/../popup.html" — exact-string matching missed
 * all of them and injected nothing.
 */
export function normalizePackagePath(raw) {
  if (typeof raw !== "string") return null;
  const parts = [];
  for (const seg of raw.split("/")) {
    if (seg === "" || seg === ".") continue;
    if (seg === "..") { parts.pop(); continue; }
    parts.push(seg);
  }
  return parts.join("/");
}

/** Relative URL from an HTML page's directory to the root shim. */
export function shimSrcForPage(pageName) {
  const norm = normalizePackagePath(pageName) ?? pageName;
  const depth = norm.includes("/") ? norm.split("/").length - 1 : 0;
  return "../".repeat(depth) + SHIM_FILENAME;
}

function collectHtmlPages(manifest) {
  const pages = new Set();
  for (const pick of HTML_PAGE_FIELDS) {
    const value = pick(manifest);
    if (typeof value === "string" && value.length > 0) pages.add(value);
    if (Array.isArray(value)) {
      for (const v of value) if (typeof v === "string" && v.length > 0) pages.add(v);
    }
  }
  return [...pages].sort();
}

function injectShimIntoHtml(html, pageName = SHIM_FILENAME) {
  if (html.includes(SHIM_FILENAME)) return html;
  const tag = `<script src="${shimSrcForPage(pageName)}"></script>`;
  const headMatch = /<head[^>]*>/i.exec(html);
  if (headMatch) {
    const at = headMatch.index + headMatch[0].length;
    return html.slice(0, at) + tag + html.slice(at);
  }
  const bodyMatch = /<body[^>]*>/i.exec(html);
  if (bodyMatch) {
    const at = bodyMatch.index + bodyMatch[0].length;
    return html.slice(0, at) + tag + html.slice(at);
  }
  return tag + html;
}

const VALID_RUN_AT = new Set([
  "document_start",
  "document_end",
  "document_idle",
]);

/**
 * Apply the minimal loadability fixes. Mutates the (already cloned)
 * manifest; returns sorted warning strings.
 */
export function fixManifest(manifest) {
  const warnings = [];
  const mv = manifest.manifest_version;

  const bg = manifest.background;
  if (isPlainObject(bg)) {
    const hasPage = typeof bg.page === "string" && bg.page.length > 0;
    const hasScripts = Array.isArray(bg.scripts) && bg.scripts.length > 0;
    const hasWorker = typeof bg.service_worker === "string" && bg.service_worker.length > 0;
    if (hasWorker && !hasPage && !hasScripts) {
      throw new ConvertError(
        "service-worker-only",
        "background.service_worker-only add-ons cannot run in Ladybird (no service workers); conversion is not possible",
      );
    }
    if (hasPage && hasScripts) {
      throw new ConvertError(
        "background-conflict",
        "background.page and background.scripts are both set; Ladybird refuses this manifest",
      );
    }
    if (!hasPage && !hasScripts && !hasWorker) {
      // Round-1 attacker F10: background.scripts: [] (or {}) converted
      // to a shim-only background and shipped silently. Refuse.
      throw new ConvertError(
        "empty-background",
        "background has no page or scripts; there is nothing to convert into a loadable add-on",
      );
    }
    if (hasWorker) {
      delete bg.service_worker;
      warnings.push("removed background.service_worker (ignored by Ladybird; scripts/page kept)");
    }
    if (bg.type !== undefined && bg.type !== "classic" && bg.type !== "module") {
      delete bg.type;
      warnings.push("removed invalid background.type");
    }
  }

  if (mv === 3 && typeof manifest.content_security_policy === "string") {
    manifest.content_security_policy = { extension_pages: manifest.content_security_policy };
    warnings.push("converted MV3 content_security_policy string to an object");
  }

  if (mv === 3 && Array.isArray(manifest.web_accessible_resources)) {
    const kept = [];
    for (const entry of manifest.web_accessible_resources) {
      if (isPlainObject(entry) && Array.isArray(entry.resources)) {
        kept.push(entry);
      } else {
        warnings.push(
          "dropped a web_accessible_resources entry Ladybird would reject (not an MV3 object)",
        );
      }
    }
    manifest.web_accessible_resources = kept;
  }

  if (Array.isArray(manifest.content_scripts)) {
    const kept = [];
    for (const [idx, cs] of manifest.content_scripts.entries()) {
      if (!isPlainObject(cs) || !Array.isArray(cs.matches) || cs.matches.length === 0) {
        warnings.push(`dropped content_scripts[${idx}] with no matches (Ladybird rejects it)`);
        continue;
      }
      if (cs.run_at !== undefined && !VALID_RUN_AT.has(cs.run_at)) {
        delete cs.run_at;
        warnings.push(`removed invalid run_at from content_scripts[${idx}]`);
      }
      kept.push(cs);
    }
    if (kept.length === 0) delete manifest.content_scripts;
    else manifest.content_scripts = kept;
  }

  const geckoId =
    manifest.browser_specific_settings?.gecko?.id ??
    manifest.applications?.gecko?.id;
  if (typeof geckoId === "string" && geckoId.endsWith("@unpacked-extension")) {
    throw new ConvertError(
      "bad-gecko-id",
      "add-on has an @unpacked-extension id, which Ladybird rejects; refusing to invent a new id",
    );
  }

  return warnings.sort();
}

/**
 * Convert XPI bytes. Options: { inflate, deflate, shimSource }.
 * Returns { bytes, warnings, report, removedSignatures }.
 * Throws ZipError / ConvertError on anything unsafe or unsupported.
 */
export async function convertXpi(bytes, { inflate, deflate, shimSource } = {}) {
  if (typeof shimSource !== "string" || shimSource.length === 0 || shimSource.length > 1024 * 1024) {
    throw new ConvertError("bad-shim", "compat shim source is missing or oversized");
  }
  if (shimSource.includes("\u0000")) {
    throw new ConvertError("bad-shim", "compat shim source contains NUL");
  }
  const entries = await readZip(bytes, { inflate });
  const files = entries.filter((e) => !e.isDirectory);
  if (files.some((e) => e.name === SHIM_FILENAME)) {
    throw new ConvertError("shim-collision", `package already contains ${SHIM_FILENAME}`);
  }
  const manifestEntry = files.find((e) => e.name === "manifest.json");
  if (!manifestEntry) {
    throw new ConvertError("no-manifest", "package has no root manifest.json");
  }
  if (manifestEntry.data.length > MAX_MANIFEST_BYTES) {
    throw new ConvertError("manifest-too-large", "manifest.json exceeds Ladybird's 1 MiB limit");
  }
  let manifest;
  try {
    manifest = JSON.parse(decodeUtf8(manifestEntry.data, "manifest.json"));
  } catch (error) {
    if (error instanceof ConvertError) throw error;
    throw new ConvertError("bad-manifest", "manifest.json is not valid JSON");
  }
  if (!isPlainObject(manifest)) {
    throw new ConvertError("bad-manifest", "manifest.json is not an object");
  }

  // Round-1 attacker F1: fix BEFORE analyzing. The old order analyzed
  // the raw manifest first and threw "unsupported" on exactly the
  // shapes fixManifest repairs (invalid background.type,
  // content_scripts without matches), making those fixes dead code.
  const warnings = [...fixManifest(manifest)];

  const report = analyzeAddon({
    manifest,
    files: files.map((f) => f.name),
    sources: {},
  });
  if (report.verdict === "unsupported") {
    const firstFatal = report.gaps.find((g) => g.kind === "fatal");
    throw new ConvertError(
      "unsupported",
      `add-on cannot be converted: ${firstFatal?.detail ?? "unsupported manifest"}`,
    );
  }

  // Inject the shim into script lists.
  const prepend = (list) => {
    if (!Array.isArray(list)) return list;
    return list.includes(SHIM_FILENAME) ? list : [SHIM_FILENAME, ...list];
  };
  if (isPlainObject(manifest.background) && Array.isArray(manifest.background.scripts)) {
    manifest.background.scripts = prepend(manifest.background.scripts);
  }
  if (Array.isArray(manifest.content_scripts)) {
    for (const cs of manifest.content_scripts) {
      if (Array.isArray(cs.js)) cs.js = prepend(cs.js);
    }
  }
  if (isPlainObject(manifest.sandbox) && Array.isArray(manifest.sandbox.pages)) {
    // sandbox pages are HTML, handled below via file rewriting if present.
  }

  // Match by normalized package path (F2): "./popup.html",
  // "/popup.html" and "pages/../popup.html" all name entry "popup.html".
  const htmlPages = new Set(collectHtmlPages(manifest).map((p) => normalizePackagePath(p)));
  if (isPlainObject(manifest.sandbox) && Array.isArray(manifest.sandbox.pages)) {
    for (const p of manifest.sandbox.pages) {
      if (typeof p === "string") htmlPages.add(normalizePackagePath(p));
    }
  }

  const manifestBytes = encoder.encode(JSON.stringify(manifest));
  let removedSignatures = 0;
  const out = [];
  for (const entry of entries) {
    if (/^META-INF\//i.test(entry.name)) {
      removedSignatures += 1;
      continue;
    }
    if (entry.isDirectory) {
      out.push({ name: entry.name, data: new Uint8Array(0) });
      continue;
    }
    if (entry.name === "manifest.json") {
      out.push({ name: entry.name, data: manifestBytes });
      continue;
    }
    if (htmlPages.has(normalizePackagePath(entry.name))) {
      let html;
      try {
        html = decodeUtf8(entry.data, entry.name);
      } catch {
        // Round-1 attacker F10: a non-UTF-8 page must not abort the
        // whole conversion. Skip injection for that page (the package
        // still carries it verbatim) and say so in the warnings.
        warnings.push(`skipped shim injection for non-UTF-8 HTML page ${entry.name}`);
        out.push({ name: entry.name, data: entry.data });
        continue;
      }
      out.push({ name: entry.name, data: encoder.encode(injectShimIntoHtml(html, entry.name)) });
      continue;
    }
    out.push({ name: entry.name, data: entry.data });
  }
  out.push({ name: SHIM_FILENAME, data: encoder.encode(shimSource) });

  const convertedBytes = await createZip(out, { deflate });
  // Round-trip through our own reader: a converter that cannot re-read
  // its output must never hand it to the browser.
  const check = await readZip(convertedBytes, { inflate });
  if (!check.some((e) => e.name === "manifest.json")) {
    throw new ConvertError("round-trip", "converted package failed its round-trip check");
  }
  return {
    bytes: convertedBytes,
    warnings: warnings.sort(),
    report,
    removedSignatures,
  };
}

// Round-6 (attacker R5-F1, MATERIAL): the old selection was exactly
// `name.endsWith(".js")` — case-sensitive and extension-only — so a
// background module `bg.mjs`, a `.cjs` file, an uppercase `.JS`, or any
// script the manifest/HTML loads under another name was neither scanned
// nor marked unscanned, and could yield a false "works". The scan set
// is now the UNION of:
//   (a) every file whose extension is js/mjs/cjs, case-insensitively;
//   (b) every script path referenced by the manifest (background.scripts,
//       background.service_worker, content_scripts[].js,
//       user_scripts.api_script) or by `<script src>` in any extension
//       HTML page (.html/.htm, case-insensitive), resolved relative to
//       that page (or the package root for manifest refs, leading "/"
//       = root, query/fragment stripped);
//   (c) every inline `<script>` body in extension HTML (cheap; note
//       Ladybird's default CSP blocks inline scripts at runtime — see
//       README "Limits" — but scanning them keeps the verdict honest
//       for manifests whose CSP allows them).
// Any referenced script that cannot be scanned (missing from the
// package, not valid UTF-8, or over the cumulative cap) is recorded
// through the same markUnscanned path as any other unscanned file, so
// it becomes a "scan-incomplete" gap and the verdict is never "works".
const SCRIPT_EXT_RE = /\.(?:js|mjs|cjs)$/i;
const HTML_EXT_RE = /\.html?$/i;

function cleanRef(raw) {
  if (typeof raw !== "string") return null;
  let ref = raw.trim();
  if (ref.length === 0) return null;
  // External (scheme or protocol-relative) refs are not package files.
  if (/^[A-Za-z][A-Za-z0-9+.-]*:/.test(ref) || ref.startsWith("//")) return null;
  ref = ref.split("#")[0].split("?")[0];
  if (ref.length === 0) return null;
  try {
    ref = decodeURIComponent(ref);
  } catch {
    // Keep the raw spelling; it simply will not match an entry name.
  }
  return ref;
}

/**
 * Resolve a manifest/HTML script reference to a normalized package
 * entry name, or null for external/empty refs. `baseDir` is the
 * normalized directory of the referring HTML page ("" for manifest
 * refs and root pages); a leading "/" means the package root.
 */
export function resolvePackageRef(raw, baseDir = "") {
  const ref = cleanRef(raw);
  if (ref === null) return null;
  if (ref.startsWith("/")) return normalizePackagePath(ref);
  if (baseDir) return normalizePackagePath(`${baseDir}/${ref}`);
  return normalizePackagePath(ref);
}

/** Every script path the manifest references (raw spellings, in order). */
export function collectManifestScriptRefs(manifest) {
  const refs = [];
  const push = (value) => {
    if (typeof value === "string" && value.length > 0) refs.push(value);
    else if (Array.isArray(value)) for (const v of value) push(v);
  };
  if (!isPlainObject(manifest)) return refs;
  if (isPlainObject(manifest.background)) {
    push(manifest.background.scripts);
    push(manifest.background.service_worker);
  }
  if (Array.isArray(manifest.content_scripts)) {
    for (const cs of manifest.content_scripts) {
      if (isPlainObject(cs)) push(cs.js);
    }
  }
  const pushApiScript = (holder) => {
    if (isPlainObject(holder)) push(holder.api_script);
  };
  pushApiScript(manifest.user_scripts);
  if (Array.isArray(manifest.user_scripts)) {
    for (const holder of manifest.user_scripts) pushApiScript(holder);
  }
  return refs;
}

/**
 * Extract `<script src>` refs and inline bodies from an HTML page.
 * HTML comments are stripped first so a commented-out tag is not a
 * (missing) reference. Attribute order, quote style and tag case vary;
 * the regexes cover double/single/unquoted values and self-closing tags.
 */
export function extractHtmlScripts(html) {
  const text = String(html).replace(/<!--[\s\S]*?-->/g, "");
  const srcs = [];
  const inline = [];
  const srcOf = (attrs) => {
    const m = /\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'`>/]+))/i.exec(attrs);
    return m ? (m[1] ?? m[2] ?? m[3] ?? "") : null;
  };
  for (const m of text.matchAll(/<script\b([^>]*?)\/>/gi)) {
    const src = srcOf(m[1] ?? "");
    if (src !== null) srcs.push(src);
  }
  for (const m of text.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)) {
    const src = srcOf(m[1] ?? "");
    if (src !== null) {
      if (src.length > 0) srcs.push(src);
    } else {
      inline.push(m[2] ?? "");
    }
  }
  return { srcs, inline };
}

/**
 * Convenience for tests/background: analyze an XPI without converting.
 *
 * Round 5 (attacker R4-F1): this used to accumulate sources in zip
 * order and `break` silently once cumulative JS passed 5 MB, so the
 * verdict described only a prefix. Now script files are scanned
 * per-file, in sorted-name order (deterministic, independent of zip
 * entry order), by a scan session: each file is decoded, scanned
 * and dropped before the next, and only the API-name set survives.
 * The session cap is 100 MB decimal cumulative JS (see analyzer.js:
 * Bitwarden ≈19 MB JS measured, ~5× headroom), so realistic add-ons
 * (Bitwarden ~30 MB package) scan fully; if the cap is hit, or a
 * script file is not valid UTF-8, the session reports the exact
 * unscanned remainder and analyzeAddon turns it into a
 * "scan-incomplete" gap — the verdict can never be "works" on an
 * incomplete scan. Round 6 (R5-F1) widened the scan set as described
 * above. ({maxScanChars}/{maxScanFiles} exist so tests can force a
 * cap hit without allocating 100 MB.)
 */
export async function analyzeXpi(bytes, { inflate, maxScanChars, maxScanFiles } = {}) {
  const entries = await readZip(bytes, { inflate });
  const files = entries.filter((e) => !e.isDirectory);
  const manifestEntry = files.find((e) => e.name === "manifest.json");
  const session = createScanSession({ maxChars: maxScanChars, maxFiles: maxScanFiles });

  // Parse the manifest first: its script refs are part of the scan set.
  let manifest = null;
  if (manifestEntry && manifestEntry.data.length <= MAX_MANIFEST_BYTES) {
    try {
      manifest = JSON.parse(decodeUtf8(manifestEntry.data, "manifest.json"));
      if (!isPlainObject(manifest)) manifest = null;
    } catch {
      manifest = null;
    }
  }

  // Normalized entry-name lookup (entries may spell paths "./x.js").
  const byNormalized = new Map();
  for (const e of [...files].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
    const key = normalizePackagePath(e.name);
    if (key && !byNormalized.has(key)) byNormalized.set(key, e);
  }

  const scanEntries = new Set(); // entry objects, by identity
  const missingNoted = new Set();
  const noteMissing = (resolved, origin, raw) => {
    if (missingNoted.has(resolved)) return;
    missingNoted.add(resolved);
    session.markUnscanned(
      resolved,
      `${resolved} is referenced by ${origin} (${raw}) but is missing from the package`,
    );
  };
  const addReferenced = (raw, baseDir, origin) => {
    const resolved = resolvePackageRef(raw, baseDir);
    if (!resolved) return;
    const entry = byNormalized.get(resolved);
    if (entry) scanEntries.add(entry);
    else noteMissing(resolved, origin, raw);
  };

  // (a) js/mjs/cjs by extension, case-insensitively.
  for (const e of files) {
    if (SCRIPT_EXT_RE.test(e.name)) scanEntries.add(e);
  }
  // (b) manifest-referenced scripts.
  for (const ref of collectManifestScriptRefs(manifest)) {
    addReferenced(ref, "", "the manifest");
  }

  // (b)+(c) HTML pages: <script src> refs and inline bodies.
  const inlineUnits = [];
  for (const e of files) {
    if (!HTML_EXT_RE.test(e.name)) continue;
    let html;
    try {
      html = decodeUtf8(e.data, e.name);
    } catch {
      session.markUnscanned(
        e.name,
        `${e.name} is not valid UTF-8 (its <script> references could not be read)`,
      );
      continue;
    }
    const norm = normalizePackagePath(e.name);
    const baseDir = norm.includes("/") ? norm.slice(0, norm.lastIndexOf("/")) : "";
    const { srcs, inline } = extractHtmlScripts(html);
    for (const src of srcs) addReferenced(src, baseDir, e.name);
    inline.forEach((body, idx) => {
      if (body.trim().length === 0) return;
      inlineUnits.push({
        name: inline.length > 1 ? `${e.name} (inline script ${idx + 1})` : `${e.name} (inline script)`,
        text: body,
      });
    });
  }

  // Feed every scan unit in sorted-name order; addFile returning false
  // (cap hit) has already recorded the file as unscanned in the session.
  const units = [
    ...[...scanEntries].map((e) => ({ name: e.name, entry: e })),
    ...inlineUnits.map((u) => ({ name: u.name, text: u.text })),
  ].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  for (const unit of units) {
    let text = unit.text;
    if (text === undefined) {
      try {
        text = decodeUtf8(unit.entry.data, unit.entry.name);
      } catch {
        session.markUnscanned(unit.entry.name, `${unit.entry.name} is not valid UTF-8`);
        continue;
      }
    }
    session.addFile(unit.name, text);
  }
  const finished = session.finish();
  return analyzeAddon({
    manifest,
    files: files.map((f) => f.name),
    apisUsed: finished.apisUsed,
    scanIncompleteDetail: finished.scanComplete ? null : finished.incompleteDetail,
  });
}
