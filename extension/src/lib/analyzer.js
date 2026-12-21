// Compatibility analyzer: manifest + file list + JS sources in,
// deterministic verdict out. Uses the bundled research table
// (ladybird-api-support.js, generated from
// docs/research/ladybird-api-support.json for Ladybird 2026.51.1).
//
// Verdicts:
//  - unsupported: cannot load in Ladybird at all (bad manifest_version,
//    service_worker-only background, page+scripts together, missing
//    root manifest.json, ...). Conversion refuses these.
//  - partial: loads, but some APIs/permissions/keys Ladybird ignores or
//    only partly implements. Conversion (compat shim) is offered.
//  - works: no gaps found by this static analysis AND the scan was
//    complete (scanComplete). An incomplete scan is a
//    "scan-incomplete" gap, which forces "partial". (Static analysis
//    is still a lower bound even then: runtime sniffing may miss
//    things; see README "Limits".)

import { LADYBIRD_API_SUPPORT } from "./ladybird-api-support.js";

// Static-scan caps (round 5, attacker R4-F1). The old 5 MB cumulative
// cap silently truncated the shipped analyzeXpi path, so a large
// add-on could be judged "works" on a prefix of its JS. The scan is
// now per-file streaming (one file decoded/stripped at a time, only
// the API-name set is retained) under a much higher hard cap: 100 MB
// DECIMAL (100 x 10^6 chars, the same decimal unit as the 15 MB
// auto-analyze gate). Rationale (round-6 judge item 2, keep this
// named decimal cap): Bitwarden, the largest real add-on measured in
// this project, carries ≈19 MB of JS (≈30 MB package), so 100 MB
// decimal keeps ~5× headroom over the largest measured JS volume
// while still bounding worst-case work/memory for a hostile package
// (the ZIP reader and download path have their own caps). If the cap
// is ever hit — or a JS file cannot be decoded —
// the scan is recorded as incomplete (kind "scan-incomplete") and
// the verdict can never be "works" (see analyzeAddon).
export const MAX_SOURCE_FILES = 10_000;
export const MAX_SCAN_MB_DECIMAL = 100;
export const MAX_SCAN_CHARS = MAX_SCAN_MB_DECIMAL * 1_000_000;
export const MAX_SOURCE_CHARS = MAX_SCAN_CHARS;
export const MAX_FILE_LIST = 10000;

const FATAL_MANIFEST_KEYS = new Set([
  // Keys whose *presence* changes what the add-on is; Ladybird ignores
  // them, which for these means the core feature cannot work.
  "theme",
  "dictionaries",
  "langpack",
]);

function sortUnique(values) {
  return [...new Set(values)].sort();
}

// Lexer-aware stripper for the static scan. It removes comments and
// string/template/regex literal *contents* while keeping executable
// code (including template `${...}` interpolations), so browser.*
// mentions inside literals are not counted but real calls are.
// Round-2 attacker F1 (MATERIAL): the previous stack machine had no
// regex frame, so a /.../ containing `"`, a backtick or `//` flipped it
// into string/template/comment state and swallowed following code —
// false "works" verdicts. This version decides regex-vs-division from
// the previous significant token (standard heuristic): a `/` opens a
// regex only where an operand is expected (after `(`, `[`, operators,
// `return`, `=>`, ...), never after an identifier/number/literal/`)`/`]`.
const REGEX_ALLOWED_KEYWORDS = new Set([
  "return", "typeof", "case", "delete", "void", "in", "of", "instanceof",
  "new", "do", "else", "yield", "await", "throw",
]);

export function stripCommentsAndStrings(source) {
  let out = "";
  let i = 0;
  const n = source.length;
  // Frames: {type:"code", interp, depth, prev} | {type:"template", prev}
  // prev: "value" (operand just seen -> `/` is division) |
  //       "operand" (operand expected -> `/` opens a regex) | null (start)
  const stack = [{ type: "code", interp: false, depth: 0, prev: null }];
  const top = () => stack[stack.length - 1];
  let word = ""; // identifier characters being accumulated in code frames
  const flushWord = (frame) => {
    if (!word) return;
    frame.prev = REGEX_ALLOWED_KEYWORDS.has(word) ? "operand" : "value";
    word = "";
  };
  while (i < n) {
    const ch = source[i];
    const next = source[i + 1] ?? "";
    const frame = top();
    if (frame.type === "template") {
      if (ch === "\\") { i += 2; continue; }
      if (ch === "`") {
        stack.pop();
        const parent = top();
        if (parent?.type === "code") parent.prev = "value";
        i += 1;
        continue;
      }
      if (ch === "$" && next === "{") {
        stack.push({ type: "code", interp: true, depth: 1, prev: null });
        out += " ";
        i += 2;
        continue;
      }
      i += 1;
      continue;
    }
    // code frame
    if (ch === "/" && next === "/") {
      flushWord(frame);
      while (i < n && source[i] !== "\n") i += 1;
      continue;
    }
    if (ch === "/" && next === "*") {
      flushWord(frame);
      i += 2;
      while (i < n && !(source[i] === "*" && source[i + 1] === "/")) i += 1;
      i = Math.min(n, i + 2);
      out += " ";
      continue;
    }
    if (ch === "'" || ch === '"') {
      flushWord(frame);
      i += 1;
      while (i < n) {
        if (source[i] === "\\") { i += 2; continue; }
        if (source[i] === ch) { i += 1; break; }
        if (source[i] === "\n") break; // unterminated: resync at newline
        i += 1;
      }
      out += '""';
      frame.prev = "value";
      continue;
    }
    if (ch === "`") {
      flushWord(frame);
      stack.push({ type: "template", prev: frame.prev });
      out += '""';
      i += 1;
      continue;
    }
    if (ch === "/" && frame.prev !== "value") {
      // Regex literal (operand expected). Scan it fully: escapes and
      // [...] character classes (where `/` and quotes are inert).
      let j = i + 1;
      let inClass = false;
      let closed = false;
      while (j < n) {
        const c = source[j];
        if (c === "\\") { j += 2; continue; }
        if (c === "\n") break; // unterminated -> not a regex after all
        if (c === "[") inClass = true;
        else if (c === "]") inClass = false;
        else if (c === "/" && !inClass) { closed = true; break; }
        j += 1;
      }
      if (closed) {
        flushWord(frame);
        j += 1;
        while (j < n && /[A-Za-z]/.test(source[j])) j += 1; // flags
        out += '""';
        frame.prev = "value";
        i = j;
        continue;
      }
      // Fall through: treat as division operator.
    }
    if (/[A-Za-z_$]/.test(ch)) { word += ch; out += ch; i += 1; continue; }
    if (/[0-9]/.test(ch)) { flushWord(frame); frame.prev = "value"; out += ch; i += 1; continue; }
    flushWord(frame);
    if (frame.interp) {
      if (ch === "{") frame.depth += 1;
      else if (ch === "}") {
        frame.depth -= 1;
        if (frame.depth === 0) {
          stack.pop();
          const parent = top();
          if (parent?.type === "code") parent.prev = "value";
          out += " ";
          i += 1;
          continue;
        }
      }
    }
    out += ch;
    if (ch === ")" || ch === "]") frame.prev = "value";
    else if (ch === "}") frame.prev = "operand"; // block close: regex may follow
    else if (ch === "." ) frame.prev = "operand";
    else if (!/\s/.test(ch)) frame.prev = "operand"; // operators/punctuation
    i += 1;
  }
  return out;
}

const API_USE_RE = /\b(?:browser|chrome)\.([A-Za-z_$][\w$]*)((?:\.[A-Za-z_$][\w$]*)*)/g;

/** Scan one source text into a Set of used API member paths. */
export function scanSourceText(text, used) {
  const stripped = stripCommentsAndStrings(text);
  API_USE_RE.lastIndex = 0;
  let match;
  while ((match = API_USE_RE.exec(stripped)) !== null) {
    const ns = match[1];
    const rest = match[2] ?? "";
    used.add(rest ? `${ns}${rest}` : ns);
  }
  return used;
}

/**
 * Incremental per-file scan session (round-5 divergent fix for
 * R4-F1): the caller feeds one file at a time (in a deterministic,
 * caller-chosen order) and only the API-name set is retained, so
 * peak scan memory is one file's text plus its stripped copy — never
 * a dictionary of every source. Hitting a cap (or markUnscanned for
 * e.g. non-UTF-8 JS) does not throw and does not silently stop: it
 * records exactly what was not scanned, findable via finish().
 */
export function createScanSession({ maxChars = MAX_SCAN_CHARS, maxFiles = MAX_SOURCE_FILES } = {}) {
  const used = new Set();
  const reasons = [];
  const unscannedExamples = [];
  let totalChars = 0;
  let scannedFiles = 0;
  let unscannedCount = 0;
  const noteReason = (reason) => {
    if (!reasons.includes(reason)) reasons.push(reason);
  };
  const noteUnscanned = (name) => {
    unscannedCount += 1;
    if (unscannedExamples.length < 5) unscannedExamples.push(name);
  };
  return {
    /** Scan one file now. Returns false when the cap left it unscanned. */
    addFile(name, text) {
      if (typeof text !== "string") {
        noteReason(`${name} was not text`);
        noteUnscanned(name);
        return false;
      }
      if (scannedFiles >= maxFiles) {
        noteReason(`more than ${maxFiles} JS files`);
        noteUnscanned(name);
        return false;
      }
      if (totalChars + text.length > maxChars) {
        noteReason(
          `cumulative JS exceeds the ${maxChars}-char scan cap (${totalChars} chars scanned before the cap)`,
        );
        noteUnscanned(name);
        return false;
      }
      scanSourceText(text, used);
      totalChars += text.length;
      scannedFiles += 1;
      return true;
    },
    /** Record a file that could not be fed to the scan at all. */
    markUnscanned(name, why) {
      noteReason(why);
      noteUnscanned(name);
    },
    finish() {
      const scanComplete = unscannedCount === 0;
      const incompleteDetail = scanComplete
        ? null
        : `Static scan incomplete — not fully analyzed: ${reasons.join("; ")}; `
          + `${scannedFiles} JS file(s) scanned, ${unscannedCount} not scanned`
          + (unscannedExamples.length > 0 ? ` (e.g. ${unscannedExamples.join(", ")})` : "");
      return {
        apisUsed: sortUnique([...used]),
        scanComplete,
        incompleteDetail,
        scannedFiles,
        unscannedCount,
        unscannedExamples: [...unscannedExamples],
        totalChars,
      };
    },
  };
}

export function scanApiUsage(sources, { maxChars = MAX_SCAN_CHARS, maxFiles = MAX_SOURCE_FILES } = {}) {
  const names = Object.keys(sources ?? {}).sort();
  if (names.length > maxFiles) {
    throw new RangeError(`too many source files to scan (${names.length})`);
  }
  const session = createScanSession({ maxChars, maxFiles });
  for (const name of names) {
    const text = sources[name];
    if (typeof text !== "string") continue;
    if (!session.addFile(name, text)) {
      throw new RangeError("sources exceed the static-scan size cap");
    }
  }
  return session.finish().apisUsed;
}

function memberStatus(namespaces, usage) {
  // usage like "tabs.captureVisibleTab", "storage.local.get", "privacy.network.x.get"
  const parts = usage.split(".");
  const ns = namespaces[parts[0]];
  if (!ns) return "unknown-namespace";
  // Try longest member key first ("privacy.network.networkPredictionEnabled.get").
  for (let len = parts.length - 1; len >= 1; len -= 1) {
    const key = parts.slice(1, len + 1).join(".");
    if (Object.hasOwn(ns.members, key)) return ns.members[key];
  }
  if (parts.length === 1) return ns.status === "unsupported" ? "unsupported" : "supported";
  // Namespace known, member not enumerated in the research table.
  return ns.status === "unsupported" ? "unsupported" : "unknown-member";
}

export function analyzeAddon({
  manifest,
  files,
  sources,
  apisUsed: precomputedApisUsed,
  scanIncompleteDetail,
  maxScanChars,
  maxScanFiles,
} = {}) {
  const gaps = [];
  const notes = [];
  const fatal = (detail) => gaps.push({ kind: "fatal", detail });

  if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) {
    return {
      verdict: "unsupported",
      manifestVersion: null,
      gaps: [{ kind: "fatal", detail: "manifest.json is missing or not an object" }],
      notes: [],
      apisUsed: [],
      permissions: [],
      scanComplete: !scanIncompleteDetail,
    };
  }

  const fileList = Array.isArray(files) ? files.slice(0, MAX_FILE_LIST) : [];
  if (!fileList.includes("manifest.json")) {
    fatal("no manifest.json at the package root");
  }
  if (fileList.some((f) => typeof f === "string" && /^META-INF\//i.test(f))) {
    notes.push("package carries META-INF signatures (removed by conversion)");
  }
  for (const f of fileList) {
    if (typeof f === "string" && (f.includes("\\") || f.startsWith("/"))) {
      fatal(`unsafe file path in package: ${f}`);
    }
  }

  const mv = manifest.manifest_version;
  if (mv !== 2 && mv !== 3) {
    fatal(`manifest_version ${JSON.stringify(mv)} is not 2 or 3; Ladybird refuses to load it`);
  }
  if (typeof manifest.name !== "string" || manifest.name.length === 0) {
    fatal("manifest has no name; Ladybird refuses to load it");
  }
  if (typeof manifest.version !== "string" || manifest.version.length === 0) {
    fatal("manifest has no version; Ladybird refuses to load it");
  }

  const bg = manifest.background;
  if (bg && typeof bg === "object") {
    const hasPage = typeof bg.page === "string" && bg.page.length > 0;
    const hasScripts = Array.isArray(bg.scripts) && bg.scripts.length > 0;
    const hasWorker = typeof bg.service_worker === "string" && bg.service_worker.length > 0;
    if (hasWorker && !hasPage && !hasScripts) {
      fatal(
        "background is service_worker-only; Ladybird has no service workers and refuses to load it (conversion cannot fix this)",
      );
    }
    if (hasPage && hasScripts) {
      fatal("background.page and background.scripts are both set; Ladybird refuses to load it");
    }
    if (!hasPage && !hasScripts && !hasWorker) {
      fatal("background has no page or scripts; Ladybird refuses to load it");
    }
    if (bg.type !== undefined && bg.type !== "classic" && bg.type !== "module") {
      // Round-2 attacker F4: the converter deletes an invalid
      // background.type, so the signed form is load-rejected but the
      // converted form is fine. Classify as "fixable" (partial +
      // conversion offered) instead of fatal/unsupported, which made
      // the button disabled and the background refuse the conversion.
      gaps.push({ kind: "fixable", detail: `background.type ${JSON.stringify(bg.type)} is invalid; Ladybird refuses to load it (conversion removes it)` });
    }
  }

  if (Array.isArray(manifest.content_scripts)) {
    for (const [idx, cs] of manifest.content_scripts.entries()) {
      if (!cs || typeof cs !== "object" || !Array.isArray(cs.matches) || cs.matches.length === 0) {
        // Converter drops such entries (with a warning shown in the
        // UI), so this is fixable -> partial, not unsupported (F4).
        gaps.push({ kind: "fixable", detail: `content_scripts[${idx}] has no matches; Ladybird refuses to load it (conversion drops that entry)` });
        continue;
      }
      if (cs.run_at !== undefined && !["document_start", "document_end", "document_idle"].includes(cs.run_at)) {
        gaps.push({ kind: "fixable", detail: `content_scripts[${idx}].run_at ${JSON.stringify(cs.run_at)} is invalid; Ladybird refuses to load it (conversion removes it)` });
      }
    }
  }

  // Manifest keys vs research table.
  const keyStatus = LADYBIRD_API_SUPPORT.manifestKeys;
  for (const key of Object.keys(manifest).sort()) {
    const status = Object.hasOwn(keyStatus, key) ? keyStatus[key] : "unsupported";
    if (status === "unsupported") {
      gaps.push({
        kind: FATAL_MANIFEST_KEYS.has(key) ? "fatal-feature" : "ignored-key",
        detail: `manifest key "${key}" is ignored by Ladybird`,
      });
    }
  }

  // Permissions vs research table. Host patterns are not API permissions.
  const permissions = [];
  const rawPerms = [
    ...(Array.isArray(manifest.permissions) ? manifest.permissions : []),
    ...(Array.isArray(manifest.optional_permissions) ? manifest.optional_permissions : []),
  ];
  for (const perm of rawPerms) {
    if (typeof perm !== "string") continue;
    if (perm.includes(":") || perm === "<all_urls>" || perm.includes("*")) continue;
    permissions.push(perm);
    const status = Object.hasOwn(LADYBIRD_API_SUPPORT.permissions, perm)
      ? LADYBIRD_API_SUPPORT.permissions[perm]
      : "unknown";
    if (status === "unsupported" || status === "unknown") {
      gaps.push({
        kind: "permission",
        detail: `permission "${perm}" gates nothing in Ladybird (that feature will not work)`,
      });
    } else if (status === "partial") {
      gaps.push({
        kind: "permission-partial",
        detail: `permission "${perm}" is only partly implemented in Ladybird`,
      });
    }
  }

  // Static API scan. Round 5 (R4-F1): never a silent prefix. The
  // sources path scans incrementally and keeps every API found
  // before any cap; the analyzeXpi path passes precomputed
  // apisUsed + scanIncompleteDetail from its per-file session. An
  // incomplete scan is an actionable gap (kind "scan-incomplete"),
  // so the verdict below can never be "works" on partial evidence.
  let apisUsed = [];
  let scanComplete = true;
  let incompleteDetail =
    typeof scanIncompleteDetail === "string" && scanIncompleteDetail.length > 0
      ? scanIncompleteDetail
      : null;
  if (Array.isArray(precomputedApisUsed)) {
    apisUsed = sortUnique(precomputedApisUsed.filter((v) => typeof v === "string"));
  } else {
    const session = createScanSession({ maxChars: maxScanChars, maxFiles: maxScanFiles });
    for (const name of Object.keys(sources ?? {}).sort()) {
      const text = sources[name];
      if (typeof text !== "string") {
        session.markUnscanned(name, `${name} was not text`);
      } else {
        session.addFile(name, text);
      }
    }
    const finished = session.finish();
    apisUsed = finished.apisUsed;
    if (!finished.scanComplete) incompleteDetail = finished.incompleteDetail;
  }
  if (incompleteDetail) {
    scanComplete = false;
    gaps.push({ kind: "scan-incomplete", detail: incompleteDetail });
  }
  const namespaces = LADYBIRD_API_SUPPORT.namespaces;
  for (const usage of apisUsed) {
    const status = memberStatus(namespaces, usage);
    if (status === "unsupported" || status === "unknown-namespace") {
      gaps.push({ kind: "api", detail: `${usage} is not supported in Ladybird yet` });
    } else if (status === "partial") {
      gaps.push({ kind: "api-partial", detail: `${usage} is only partly implemented in Ladybird` });
    } else if (status === "unknown-member") {
      notes.push(`usage ${usage} was not enumerated by the Ladybird research probe`);
    }
  }

  const sortedGaps = gaps
    .map((g) => ({ kind: g.kind, detail: g.detail }))
    .sort((a, b) => (a.kind === b.kind ? a.detail.localeCompare(b.detail) : a.kind.localeCompare(b.kind)))
    .filter((g, i, arr) => i === 0 || g.kind !== arr[i - 1].kind || g.detail !== arr[i - 1].detail);

  const hasFatal = sortedGaps.some((g) => g.kind === "fatal");
  // Round-1 attacker F9: an ignored manifest key alone (e.g.
  // "homepage_url" -> other_keys in Ladybird, feature still works) must
  // NOT downgrade the verdict to partial, or it would authorize an
  // unsigned conversion for an add-on that works signed. The gap is
  // still listed for transparency; only actionable gaps make partial.
  const hasActionableGap = sortedGaps.some((g) => g.kind !== "ignored-key");
  const verdict = hasFatal ? "unsupported" : hasActionableGap ? "partial" : "works";

  return {
    verdict,
    manifestVersion: typeof mv === "number" ? mv : null,
    gaps: sortedGaps,
    notes: sortUnique(notes),
    apisUsed,
    permissions: sortUnique(permissions),
    scanComplete,
  };
}

/**
 * True only when an unsigned conversion may be offered for this report:
 * verdict partial AND at least one convertible gap. The background
 * re-gate uses this so an ignored key alone can never authorize
 * downgrading a working signed add-on (attacker F9) — and, round 5,
 * a "scan-incomplete" gap alone cannot either: it makes the verdict
 * partial ("not fully analyzed") and is shown in the badge, but an
 * unscanned remainder is a reason for honesty, not for stripping
 * Mozilla's signature. Real API/permission/fixable gaps alongside it
 * still authorize conversion for those gaps.
 */
const NON_CONVERTIBLE_GAP_KINDS = new Set(["ignored-key", "scan-incomplete"]);

export function reportNeedsConversion(report) {
  if (!report || report.verdict !== "partial") return false;
  return (report.gaps ?? []).some((g) => !NON_CONVERTIBLE_GAP_KINDS.has(g.kind));
}
