// Headless Ladybird e2e (round-2 click-through, must-fix #5):
//  1. Build the e2e flavor (the only flavor with the reporter).
//  2. Open the live AMO uBlock Origin page in screenshot mode. The
//     e2e content script CLICKS the real "Add to Ladybird" button;
//     the stock path must fetch + verify (streamed cap, SHA-256)
//     and save the verified XPI flat into ~/Downloads. The
//     background logs an `LWS-E2E` install line with filename, byte
//     size and hash-match; this script asserts those against the
//     live AMO API record, verifies the saved file's SHA-256, then
//     DELETES the file from ~/Downloads.
//  3. The e2e background also opens the popup page
//     (runtime.getURL("src/popup/popup.html")) in a tab; the popup
//     reports its rendered installed-list state as an LWS-E2E line.
//  4. A theme page must show the not-supported state.
//  5. (round-4) Shim lastError probe: a crafted callback-style
//     add-on, converted with the real converter+shim, loaded
//     unpacked — its callback must observe chrome.runtime.lastError
//     (Ladybird's getter-only accessor shadowed via defineProperty)
//     and see it restored afterwards.
//  6. (round-4, stock only) Converted-package load leg: the real
//     uBlock XPI downloaded into scratch, converted with this
//     repo's converter, unpacked, and loaded via --load-extension;
//     its background must start (moz-extension:// resource fetch
//     in the logs, unsigned warning naming its gecko id).
//
// ~/Downloads is shared by parallel builders: this script never
// pre-deletes anything there. Each case snapshots the directory
// first; downloads use conflictAction:"uniquify" and the actual
// saved filename is read back (downloads.search) by the
// background, logged, and only that exact file — created by this
// run — is deleted afterwards.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { deflateRawSync, inflateRawSync } from "node:zlib";

import { convertXpi } from "../extension/src/lib/converter.js";
import { createZip, readZip } from "../extension/src/lib/zip.js";
import { runLadybird } from "./lib/ladybird-headless.mjs";

// Node zlib adapters with the round-4 zero-size fix (maxOutputLength
// 0 is rejected by node:zlib; a cap of 1 still fails loudly for
// nonzero content, and readZip's exact-size check catches the rest).
async function e2eInflate(bytes, { maxBytes } = {}) {
  return new Uint8Array(
    inflateRawSync(Buffer.from(bytes), {
      maxOutputLength: Math.max(1, maxBytes ?? 500 * 1024 * 1024),
    }),
  );
}
function e2eDeflate(data) {
  return new Uint8Array(deflateRawSync(Buffer.from(data), { level: 6 }));
}
async function unpackZipToDir(bytes, dir) {
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const entries = await readZip(bytes, { inflate: e2eInflate });
  for (const entry of entries) {
    const target = join(dir, entry.name);
    if (entry.isDirectory) {
      mkdirSync(target, { recursive: true });
      continue;
    }
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, entry.data);
  }
  return entries;
}

// `--patched <binary>`: run against a Ladybird built with
// browser.management.install. The click must reach
// management.install (patched-install) or be rejected at the
// headless prompt stage with a mapped message (patched-rejected);
// no Downloads file is expected in this mode.
const patchedFlag = process.argv.indexOf("--patched");
const patchedMode = patchedFlag !== -1;
const patchedBinary = patchedMode
  ? (process.argv[patchedFlag + 1] && !process.argv[patchedFlag + 1].startsWith("--")
      ? process.argv[patchedFlag + 1]
      : join(dirname(fileURLToPath(import.meta.url)), "../../../../../.build/ladybird/Build/release/bin/ladybird"))
  : null;
if (patchedMode && !existsSync(patchedBinary)) {
  console.error(`e2e --patched: binary not found: ${patchedBinary}`);
  process.exit(1);
}

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const extDir = join(root, "dist/e2e/extension");
const shotDir = process.env.LWS_E2E_DIR ?? "/tmp/opencode/lws-e2e-b2";
const downloadsDir = join(homedir(), "Downloads");

// Parallel-safe saved-file resolution (round-4): the background
// logs the ACTUAL filename Ladybird saved (uniquified when the
// plain name was taken). We only ever claim — and delete — a file
// that appeared during this case (not in the pre-case snapshot),
// falling back to the uniquified variants of the same stem.
function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
function downloadVariantPaths(filename) {
  const stem = filename.replace(/\.xpi$/, "");
  const re = new RegExp(`^${escapeRegExp(stem)}( \\(\\d+\\))?\\.xpi$`);
  let names = [];
  try { names = readdirSync(downloadsDir); } catch { return []; }
  return names.filter((n) => re.test(n)).map((n) => join(downloadsDir, n));
}
function isOwnDownloadPath(path, beforeSet, sinceMs) {
  if (!existsSync(path)) return false;
  if (!beforeSet.has(basename(path))) return true;
  try { return statSync(path).mtimeMs >= sinceMs - 5000; } catch { return false; }
}
function resolveOwnSavedFile(filename, beforeSet, sinceMs) {
  const exact = join(downloadsDir, filename);
  if (isOwnDownloadPath(exact, beforeSet, sinceMs)) return exact;
  const variants = downloadVariantPaths(filename)
    .filter((p) => isOwnDownloadPath(p, beforeSet, sinceMs))
    .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs);
  return variants[0] ?? null;
}
async function resolveOwnSavedFileAsync(filename, beforeSet, sinceMs) {
  // The download-completion event can beat the final flush to disk;
  // poll briefly instead of racing it. 100 ms cadence: in the
  // parallel gauntlet another builder's stem-wide cleanup can
  // delete a just-saved file within a second or two (observed in
  // round-4 dev runs), so claim the path the moment it appears —
  // the caller reads+hashes it immediately afterwards.
  for (let attempt = 0; attempt < 150; attempt += 1) {
    const found = resolveOwnSavedFile(filename, beforeSet, sinceMs);
    if (found) return found;
    await new Promise((r) => setTimeout(r, 100));
  }
  return null;
}
function snapshotDownloads() {
  try { return new Set(readdirSync(downloadsDir)); } catch { return new Set(); }
}
function removeOwnFile(path) {
  if (path && existsSync(path)) unlinkSync(path);
}
mkdirSync(shotDir, { recursive: true });

execFileSync(process.execPath, ["scripts/build.mjs", "--e2e"], { cwd: root, stdio: "inherit" });
if (!existsSync(join(extDir, "manifest.json"))) {
  console.error("e2e: dist/e2e/extension/manifest.json missing");
  process.exit(1);
}

// Expected install outcome from the live AMO API record.
let expected = null;
try {
  const res = await fetch("https://addons.mozilla.org/api/v5/addons/addon/ublock-origin/");
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const json = await res.json();
  const file = json.current_version.file;
  expected = {
    slug: json.slug,
    version: json.current_version.version,
    size: file.size,
    hash: String(file.hash).replace(/^sha256:/i, "").toLowerCase(),
    filename: `ladybird-web-store-${json.slug}-${json.current_version.version}.xpi`,
    guid: json.guid,
    url: file.url,
  };
  console.log(`e2e expected: ${expected.filename} size=${expected.size} hash=${expected.hash.slice(0, 16)}…`);
} catch (error) {
  console.error(`e2e: could not prefetch AMO API record (${error.message}); install assertions will fail`);
}

// No pre-cleanup of ~/Downloads (round-4): parallel builders share
// it, and only files created by THIS run may be deleted. Each case
// snapshots the directory before running (see loop below).

const cases = [
  ...(patchedMode ? [] : [{
    name: "ublock-detail-converted",
    url: "https://addons.mozilla.org/en-US/firefox/addon/ublock-origin/?lws_e2e=convert",
    expectState: null,
    expectText: "Add to Ladybird",
    screenshotDelay: 50,
    timeoutMs: 240000,
    clickThrough: false,
    convertedClickThrough: true,
  }]),
  {
    name: "ublock-detail",
    url: "https://addons.mozilla.org/en-US/firefox/addon/ublock-origin/",
    expectState: null,
    expectText: "Add to Ladybird",
    screenshotDelay: 35,
    timeoutMs: 150000,
    clickThrough: true,
  },
  {
    name: "theme-detail",
    url: "https://addons.mozilla.org/en-US/firefox/addon/dark-space-theme/",
    expectState: "unsupported",
    expectText: "Not supported",
    screenshotDelay: 15,
    timeoutMs: 90000,
    clickThrough: false,
  },
];

let failed = false;
for (const testCase of cases) {
  const caseStartMs = Date.now();
  const downloadsBefore = snapshotDownloads();
  const shot = join(shotDir, `${testCase.name}.png`);
  const result = await runLadybird({
    ...(patchedMode ? { binary: patchedBinary } : {}),
    extensionDir: extDir,
    url: testCase.url,
    mode: "screenshot",
    screenshotDelay: testCase.screenshotDelay,
    screenshotPath: shot,
    timeoutMs: testCase.timeoutMs,
  });
  const e2eLines = result.logs
    .map((l) => l.message)
    .filter((m) => typeof m === "string" && m.startsWith("LWS-E2E "))
    .map((m) => {
      try { return JSON.parse(m.slice("LWS-E2E ".length)); } catch { return null; }
    })
    .filter(Boolean);
  let lwsErrors = result.logs.filter(
    (l) => /lws/i.test(l.message) && (l.level === "error" || /failed|error/i.test(l.message)),
  );
  if (patchedMode) {
    // The headless prompt-stage rejection logs a handler-error line;
    // that is the expected mapped outcome in patched mode.
    lwsErrors = lwsErrors.filter((l) => !/handler error/.test(l.message));
  }
  console.log(`e2e ${testCase.name}: timedOut=${result.timedOut} code=${result.code}`);
  console.log(`e2e ${testCase.name}: reporter=${JSON.stringify(e2eLines)}`);
  console.log(`e2e ${testCase.name}: lwsErrors=${lwsErrors.length} screenshot=${shot}`);

  const fail = (msg) => { console.error(`e2e ${testCase.name}: FAIL ${msg}`); failed = true; };

  const report = e2eLines.filter((l) => l.slug).at(-1);
  if (!report) {
    fail("no LWS-E2E render report (AMO unreachable or extension did not render)");
    continue;
  }
  if (testCase.expectState && report.state !== testCase.expectState) {
    fail(`expected state ${testCase.expectState}, got ${report.state} (${report.buttonText})`);
  } else if (!testCase.expectState && !["installable", "installed", "update-available"].includes(report.state)) {
    fail(`unexpected state ${report.state} (${report.buttonText})`);
  }
  if (!String(report.buttonText ?? "").includes(testCase.expectText) && report.state !== "installed" && report.state !== "update-available") {
    fail(`button text "${report.buttonText}" does not include "${testCase.expectText}"`);
  }
  if (lwsErrors.length > 0) {
    fail(`lws errors logged: ${JSON.stringify(lwsErrors.slice(0, 3))}`);
  }

  if (testCase.convertedClickThrough) {
    const installLine = e2eLines.filter((l) => l.kind === "converted-install").at(-1);
    let ownSavedPath = null;
    try {
      if (!installLine) {
        fail("no converted-install line: converted click-through did not complete (uBlock verdict must be partial)");
      } else {
        console.log(`e2e ${testCase.name}: converted line=${JSON.stringify(installLine)}`);
        const savedPath = await resolveOwnSavedFileAsync(installLine.filename, downloadsBefore, caseStartMs);
        ownSavedPath = savedPath;
        if (!savedPath) {
          fail(`converted file missing for ${installLine.filename}`);
        } else {
          const bytes = readFileSync(savedPath);
          const entries = await readZip(new Uint8Array(bytes), { inflate: e2eInflate });
          const byName = new Map(entries.map((e) => [e.name, e]));
          const manifestEntry = byName.get("manifest.json");
          if (!manifestEntry) fail("converted zip has no root manifest.json");
          else {
            const manifest = JSON.parse(new TextDecoder().decode(manifestEntry.data));
            const geckoId = manifest.browser_specific_settings?.gecko?.id;
            console.log(`e2e ${testCase.name}: converted manifest gecko=${geckoId} background=${JSON.stringify(manifest.background?.scripts)}`);
            if (expected && geckoId !== expected.guid) fail(`converted gecko id ${geckoId} !== ${expected.guid}`);
            // Shim-first: background.scripts[0] for script
            // backgrounds; for background.page (uBlock) the shim
            // <script> must be the page's first script tag.
            const bgScripts = manifest.background?.scripts;
            const bgPage = manifest.background?.page;
            let shimFirst = Array.isArray(bgScripts) && bgScripts[0] === "lws-ladybird-compat.js";
            if (!shimFirst && typeof bgPage === "string") {
              const pageEntry = entries.find((e) => e.name === bgPage);
              const html = pageEntry ? new TextDecoder().decode(pageEntry.data) : "";
              const firstScriptAt = html.indexOf("<script");
              const shimAt = html.indexOf("lws-ladybird-compat.js");
              shimFirst = firstScriptAt !== -1 && shimAt >= firstScriptAt && shimAt < firstScriptAt + 200;
            }
            if (!shimFirst) fail("shim is not first in background scripts/page");
          }
          if (!byName.has("lws-ladybird-compat.js")) fail("converted zip lacks the shim file");
          if ([...byName.keys()].some((n) => /^META-INF\//i.test(n))) fail("converted zip still carries META-INF signatures");
        }
      }
    } finally {
      if (ownSavedPath) {
        removeOwnFile(ownSavedPath);
        console.log(`e2e ${testCase.name}: deleted own saved file ${ownSavedPath}`);
      }
    }
  }

  if (patchedMode && testCase.name === "ublock-detail") {
    const installLine = e2eLines
      .filter((l) => ["patched-install", "patched-rejected"].includes(l.kind))
      .at(-1);
    if (!installLine) {
      fail("no patched install/rejected line: management.install was not reached");
    } else {
      console.log(`e2e ${testCase.name}: patched line=${JSON.stringify(installLine)}`);
      if (installLine.kind === "patched-install") {
        if (expected && installLine.hash !== expected.hash) fail(`patched hash ${installLine.hash} !== API ${expected.hash}`);
      } else {
        if (!["install-cancelled", "profile-busy", "install-failed", "hash-mismatch", "signature-rejected"].includes(installLine.code)) {
          fail(`patched rejection code ${installLine.code} is not a mapped code`);
        }
        if (!installLine.message) fail("patched rejection has no mapped message");
      }
      // Attribution: in patched mode OUR background must never take
      // the stock save path. The reporter line is the attributable
      // evidence (a fresh file in the shared ~/Downloads during the
      // case window usually belongs to a parallel builder's stock
      // run — round-4 runs proved a snapshot-diff false-positives
      // on exactly that, and deleted another builder's file). So:
      // fail only if our own install line says we saved, and never
      // delete anything based on presence in ~/Downloads here.
      if (["stock-install", "converted-install"].includes(installLine.kind)) {
        fail(`patched mode took the stock save path (${installLine.kind}) instead of management.install`);
      }
      if (expected) {
        const fresh = downloadVariantPaths(expected.filename)
          .filter((p) => !downloadsBefore.has(basename(p)));
        if (fresh.length > 0) {
          console.log(`e2e ${testCase.name}: note: ${fresh.length} same-stem file(s) appeared in Downloads during the case (parallel runs share it; not attributed to this run, left untouched)`);
        }
      }
    }
  }

  if (testCase.clickThrough && !patchedMode) {
    // --- popup exercise -------------------------------------------------
    const popupLine = e2eLines.filter((l) => l.kind === "popup").at(-1);
    if (!popupLine || typeof popupLine.status !== "string" || popupLine.count < 0) {
      fail(`popup exercise did not report rendered state (line=${JSON.stringify(popupLine)})`);
    } else {
      console.log(`e2e ${testCase.name}: popup status=${JSON.stringify(popupLine.status)} count=${popupLine.count}`);
    }
    // --- click-through install ------------------------------------------
    const installLine = e2eLines
      .filter((l) => ["stock-install", "patched-install", "converted-install"].includes(l.kind))
      .at(-1);
    let ownSavedPath = null;
    try {
      if (!installLine) {
        fail("no LWS-E2E install line: the e2e click-through install did not complete");
      } else {
        console.log(`e2e ${testCase.name}: install line=${JSON.stringify(installLine)}`);
        if (installLine.hashMatch !== true) fail(`install line hashMatch=${installLine.hashMatch}`);
        if (expected) {
          // filename is the ACTUAL saved name (downloads.search
          // read-back): with conflictAction uniquify it may carry
          // a " (N)" suffix when another run's file is present.
          const stem = expected.filename.replace(/\.xpi$/, "");
          const uniquifiedRe = new RegExp(`^${escapeRegExp(stem)} \\(\\d+\\)\\.xpi$`);
          if (installLine.filename !== expected.filename && !uniquifiedRe.test(installLine.filename ?? "")) {
            fail(`filename ${installLine.filename} !== ${expected.filename} (or a uniquified variant)`);
          }
          if (installLine.requestedFilename && installLine.requestedFilename !== expected.filename) {
            fail(`requestedFilename ${installLine.requestedFilename} !== ${expected.filename}`);
          }
          if (installLine.size !== expected.size) fail(`size ${installLine.size} !== API ${expected.size}`);
          if (installLine.hash !== expected.hash) fail(`hash ${installLine.hash} !== API ${expected.hash}`);
        }
        const savedPath = await resolveOwnSavedFileAsync(installLine.filename, downloadsBefore, caseStartMs);
        ownSavedPath = savedPath;
        if (!savedPath) {
          fail(`saved file missing for ${installLine.filename}`);
        } else {
          const bytes = readFileSync(savedPath);
          const digest = createHash("sha256").update(bytes).digest("hex");
          console.log(`e2e ${testCase.name}: saved file=${savedPath} bytes=${bytes.length} sha256match=${digest === installLine.hash}`);
          if (expected && bytes.length !== expected.size) fail(`saved size ${bytes.length} !== ${expected.size}`);
          if (expected && digest !== expected.hash) fail(`saved sha256 ${digest} !== API ${expected.hash}`);
          if (statSync(savedPath).size !== installLine.size) fail("saved file size differs from install line");
        }
      }
    } finally {
      // Clean up only the exact file this run caused to be saved.
      if (ownSavedPath) {
        removeOwnFile(ownSavedPath);
        console.log(`e2e ${testCase.name}: deleted own saved file ${ownSavedPath}`);
      }
    }
  }
}

// --- Phase 5 (round-4 item 1): crafted converted add-on proves the
// shim's chrome-callback lastError is observable in REAL Ladybird.
// The add-on's callback reads chrome.runtime.lastError (and the
// browser/extension aliases) while the shim shadow is installed,
// then again after the stub returns — restored to undefined.
{
  const phase = "shim-lasterror";
  const fail = (msg) => { console.error(`e2e ${phase}: FAIL ${msg}`); failed = true; };
  try {
    const shimSource = readFileSync(join(root, "extension/src/compat/ladybird-compat.js"), "utf8");
    const manifest = {
      manifest_version: 2, name: "QA Probe", version: "1.0.0",
      permissions: ["storage"],
      background: { scripts: ["bg.js"] },
      browser_specific_settings: { gecko: { id: "qa-probe@example.com" } },
    };
    // tabGroups.create is shim-stubbed on BOTH stock and patched
    // Ladybird (identity, used in early probes, exists on the
    // patched build's newer Hub, so the shim correctly leaves the
    // real function — and its own lastError — alone there).
    const bgJs = [
      'console.log("QA_BG_STARTED");',
      'chrome.tabGroups.create({}, function () {',
      '  var e = chrome.runtime.lastError;',
      '  console.log("QA_CALLBACK_LASTERROR=" + (e && e.message));',
      '  console.log("QA_CALLBACK_BROWSER_LASTERROR=" + (browser.runtime.lastError && browser.runtime.lastError.message));',
      '});',
      'console.log("QA_POSTCALL_LASTERROR=" + String(chrome.runtime.lastError));',
      'browser.storage.local.set({ qa: 1 }).then(function () { console.log("QA_REAL_API_OK"); });',
      "",
    ].join("\n");
    const craftedBytes = await createZip([
      { name: "manifest.json", data: new TextEncoder().encode(JSON.stringify(manifest)) },
      { name: "bg.js", data: new TextEncoder().encode(bgJs) },
    ], { deflate: e2eDeflate });
    const converted = await convertXpi(craftedBytes, {
      inflate: e2eInflate, deflate: e2eDeflate, shimSource,
    });
    const craftedDir = join(shotDir, "crafted-converted");
    await unpackZipToDir(converted.bytes, craftedDir);
    const result = await runLadybird({
      ...(patchedMode ? { binary: patchedBinary } : {}),
      extensionDir: craftedDir,
      url: "https://example.com/",
      mode: "screenshot",
      screenshotDelay: 10,
      screenshotPath: join(shotDir, "shim-lasterror.png"),
      timeoutMs: 60000,
    });
    const messages = result.logs.map((l) => l.message);
    const has = (needle) => messages.some((m) => typeof m === "string" && m.includes(needle));
    console.log(`e2e ${phase}: timedOut=${result.timedOut} code=${result.code} qaLines=${JSON.stringify(messages.filter((m) => typeof m === "string" && m.startsWith("QA_")))}`);
    if (!has("QA_BG_STARTED")) fail("crafted background did not start");
    if (!has("QA_CALLBACK_LASTERROR=tabGroups.create is not supported in Ladybird yet")) {
      fail("chrome.runtime.lastError was not observable inside the callback in real Ladybird");
    }
    if (!has("QA_CALLBACK_BROWSER_LASTERROR=tabGroups.create is not supported in Ladybird yet")) {
      fail("browser.runtime.lastError was not observable inside the callback");
    }
    if (!has("QA_POSTCALL_LASTERROR=undefined")) fail("lastError was not restored after the callback");
    if (!has("QA_REAL_API_OK")) fail("real storage API broke after the stub call");
  } catch (error) {
    fail(`probe threw: ${error.message}`);
  }
}

// --- Phase 6 (round-4, stock only): converted real-uBlock load leg.
// Download the real XPI into scratch (never fixtures), verify it
// against the live AMO record, convert it with this repo's
// converter, unpack, and load it in stock Ladybird via
// --load-extension. The original add-on's background must start:
// evidence is its own startup activity — a ResourceLoader fetch
// from its moz-extension:// origin — plus the unsigned-unpacked
// warning naming its gecko id, and no load failure.
if (!patchedMode) {
  const phase = "ublock-converted-load";
  const fail = (msg) => { console.error(`e2e ${phase}: FAIL ${msg}`); failed = true; };
  try {
    if (!expected) {
      fail("no live AMO record: cannot verify/download the real uBlock XPI");
    } else {
      const res = await fetch(expected.url);
      if (!res.ok) throw new Error(`uBlock download HTTP ${res.status}`);
      const originalBytes = new Uint8Array(await res.arrayBuffer());
      const digest = createHash("sha256").update(originalBytes).digest("hex");
      console.log(`e2e ${phase}: downloaded ${originalBytes.length} bytes sha256match=${digest === expected.hash}`);
      if (digest !== expected.hash) fail("downloaded uBlock XPI hash does not match the AMO record");
      if (originalBytes.length !== expected.size) fail(`downloaded size ${originalBytes.length} !== API ${expected.size}`);
      const xpiScratch = join(shotDir, "ublock-origin-original.xpi");
      writeFileSync(xpiScratch, originalBytes);
      const shimSource = readFileSync(join(root, "extension/src/compat/ladybird-compat.js"), "utf8");
      const converted = await convertXpi(originalBytes, {
        inflate: e2eInflate, deflate: e2eDeflate, shimSource,
      });
      console.log(`e2e ${phase}: converted bytes=${converted.bytes.length} verdict=${converted.report.verdict} removedSignatures=${converted.removedSignatures} warnings=${JSON.stringify(converted.warnings)}`);
      const convertedDir = join(shotDir, "ublock-converted-unpacked");
      const entries = await unpackZipToDir(converted.bytes, convertedDir);
      const names = entries.map((e) => e.name);
      if (names.some((n) => /^META-INF\//i.test(n))) fail("converted uBlock still carries META-INF");
      if (!names.includes("lws-ladybird-compat.js")) fail("converted uBlock lacks the shim");
      if (!names.includes("web_accessible_resources/empty")) fail("deflated zero-size entry missing after conversion (round-4 item 2, real-XPI shape)");
      const result = await runLadybird({
        extensionDir: convertedDir,
        url: "https://example.com/",
        mode: "screenshot",
        screenshotDelay: 25,
        screenshotPath: join(shotDir, "ublock-converted-load.png"),
        timeoutMs: 120000,
      });
      const combined = `${result.stdout}\n${result.stderr}`;
      const interesting = combined.split("\n").filter((l) => /moz-extension:\/\/|Unable to load|uBlock0@raymondhill/.test(l) && !/Fontconfig/.test(l));
      console.log(`e2e ${phase}: timedOut=${result.timedOut} code=${result.code} interestingLines=${JSON.stringify(interesting.slice(0, 5))}`);
      if (/Unable to load the extension|Invalid manifest/.test(combined)) fail("Ladybird refused to load the converted uBlock package");
      if (!combined.includes(expected.guid)) fail(`no load evidence naming gecko id ${expected.guid} (unsigned-unpacked warning)`);
      if (!/moz-extension:\/\/[0-9a-f-]{36}\//.test(combined)) {
        fail("no moz-extension:// resource load: converted uBlock background did not start (no startup fetch observed in 25s)");
      }
    }
  } catch (error) {
    fail(`converted-load leg threw: ${error.message}`);
  }
}

if (failed) {
  console.error("e2e: FAILED");
  process.exit(1);
}
console.log("e2e: ok");
