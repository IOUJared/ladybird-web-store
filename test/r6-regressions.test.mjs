// Round-6 regressions (lead extra-r6.md, final round):
//  - R5-F1 (MATERIAL, round-5 attacker): analyzeXpi selected scan inputs
//    with case-sensitive endsWith(".js"), silently skipping .mjs/.cjs/
//    uppercase .JS and any script referenced by the manifest
//    (background.scripts, content_scripts js, user_scripts api_script)
//    or by <script src> in extension HTML, regardless of extension.
//    Each attacker variant (V5/V6/V8 + the HTML/inline subclasses) has a
//    case below; referenced-but-unscannable scripts (missing, non-UTF-8,
//    over cap) must record scan-incomplete, never a false "works".
//  - Judge round-5 items: (2) 100 MB decimal named cap kept, rationale
//    comment asserted; (4) bundle-tamper drift test in a temp dir;
//    (5) one shared Limits wording in README (destructured/computed/
//    aliased evasion + >15 MB explicit-click sentence + inline-script
//    CSP note).
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { appendFileSync, cpSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { MAX_SCAN_CHARS, MAX_SCAN_MB_DECIMAL, reportNeedsConversion } from "../extension/src/lib/analyzer.js";
import {
  analyzeXpi,
  collectManifestScriptRefs,
  extractHtmlScripts,
  resolvePackageRef,
} from "../extension/src/lib/converter.js";
import { makeXpi, nodeInflate } from "./support.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const IDENTITY = "browser.identity.getRedirectURL();";
const CLEAN = "browser.storage.local.get('k');";

function manifestWith(extra = {}) {
  return {
    manifest_version: 2,
    name: "R6 Scan Selection",
    version: "1.0.0",
    permissions: ["storage"],
    background: { scripts: ["a.js"] },
    browser_specific_settings: { gecko: { id: "r6scan@example.com" } },
    ...extra,
  };
}

async function analyze(manifest, files, opts = {}) {
  return analyzeXpi(await makeXpi(manifest, files), { inflate: nodeInflate, ...opts });
}

function assertIdentityFound(report, label) {
  assert.equal(report.scanComplete, true, `${label}: scanComplete`);
  assert.equal(report.verdict, "partial", `${label}: verdict (never false works)`);
  assert.ok(report.apisUsed.includes("identity.getRedirectURL"), `${label}: apisUsed=${report.apisUsed}`);
  assert.ok(report.gaps.some((g) => g.detail.includes("identity.getRedirectURL")), `${label}: gap names the API`);
  assert.ok(!report.gaps.some((g) => g.kind === "scan-incomplete"), `${label}: no scan-incomplete`);
  assert.equal(reportNeedsConversion(report), true, `${label}: real API gap authorizes conversion`);
}

const variants = [
  {
    label: "V5 .mjs background module (background.scripts)",
    manifest: manifestWith({ background: { scripts: ["bg.mjs"], type: "module" } }),
    files: { "bg.mjs": IDENTITY },
  },
  {
    label: "V6 .cjs background (background.scripts)",
    manifest: manifestWith({ background: { scripts: ["bg.cjs"] } }),
    files: { "bg.cjs": IDENTITY },
  },
  {
    label: "V8 uppercase BG.JS (background.scripts)",
    manifest: manifestWith({ background: { scripts: ["BG.JS"] } }),
    files: { "BG.JS": IDENTITY },
  },
  {
    label: "uppercase .JS unreferenced file",
    manifest: manifestWith(),
    files: { "a.js": CLEAN, "EXTRA.JS": IDENTITY },
  },
  {
    label: ".MJS uppercase extension unreferenced file",
    manifest: manifestWith(),
    files: { "a.js": CLEAN, "extra.MJS": IDENTITY },
  },
  {
    label: "manifest-referenced odd extension (.foo background)",
    manifest: manifestWith({ background: { scripts: ["bg.foo"] } }),
    files: { "bg.foo": IDENTITY },
  },
  {
    label: "manifest-referenced content_scripts js odd extension",
    manifest: manifestWith({
      content_scripts: [{ matches: ["<all_urls>"], js: ["cs.foo"] }],
    }),
    files: { "a.js": CLEAN, "cs.foo": IDENTITY },
  },
  {
    label: "manifest-referenced user_scripts api_script odd extension",
    manifest: manifestWith({ user_scripts: { api_script: "api.foo" } }),
    files: { "a.js": CLEAN, "api.foo": IDENTITY },
  },
  {
    label: "HTML <script src> odd extension (popup)",
    manifest: manifestWith({ browser_action: { default_popup: "popup.html" } }),
    files: {
      "a.js": CLEAN,
      "popup.html": '<html><head><script src="helper.foo"></script></head></html>',
      "helper.foo": IDENTITY,
    },
  },
  {
    label: "HTML <script src> relative ../shared from a subdirectory page",
    manifest: manifestWith({ browser_action: { default_popup: "pages/popup.html" } }),
    files: {
      "a.js": CLEAN,
      "pages/popup.html": "<html><head><script src='../shared/code.txt'></script></head></html>",
      "shared/code.txt": IDENTITY,
    },
  },
  {
    label: "HTML <script src> with query string",
    manifest: manifestWith({ browser_action: { default_popup: "popup.html" } }),
    files: {
      "a.js": CLEAN,
      "popup.html": '<html><head><script src="helper.mjs?v=2"></script></head></html>',
      "helper.mjs": IDENTITY,
    },
  },
  {
    label: "inline <script> body in popup HTML",
    manifest: manifestWith({ browser_action: { default_popup: "popup.html" } }),
    files: {
      "a.js": CLEAN,
      "popup.html": `<html><head><script>${IDENTITY}</script></head></html>`,
    },
  },
  {
    label: "inline <SCRIPT> (uppercase tag) in a subdirectory page",
    manifest: manifestWith({ browser_action: { default_popup: "pages/popup.html" } }),
    files: {
      "a.js": CLEAN,
      "pages/popup.html": `<html><body><SCRIPT>${IDENTITY}</SCRIPT></body></html>`,
    },
  },
  {
    label: "manifest background.service_worker odd extension is scanned",
    manifest: manifestWith({ background: { scripts: ["a.js"], service_worker: "sw.foo" } }),
    files: { "a.js": CLEAN, "sw.foo": IDENTITY },
  },
];

for (const v of variants) {
  test(`R5-F1: ${v.label}`, async () => {
    assertIdentityFound(await analyze(v.manifest, v.files), v.label);
  });
}

test("R5-F1 control: API text in an unreferenced data.json is still ignored (V12)", async () => {
  const report = await analyze(manifestWith(), {
    "a.js": CLEAN,
    "data.json": IDENTITY, // never parsed as JSON, never a scan unit
  });
  assert.equal(report.verdict, "works");
  assert.equal(report.scanComplete, true);
  assert.deepEqual(report.apisUsed, ["storage.local.get"]);
  assert.deepEqual(report.gaps.filter((g) => g.kind === "api"), []);
});

test("R5-F1 clean counterpart: a clean .mjs/.cjs/uppercase package still works", async () => {
  const report = await analyze(manifestWith({ background: { scripts: ["bg.mjs"] } }), {
    "bg.mjs": CLEAN,
    "extra.CJS": CLEAN,
    "MORE.JS": CLEAN,
  });
  assert.equal(report.verdict, "works");
  assert.equal(report.scanComplete, true);
  assert.deepEqual(report.apisUsed, ["storage.local.get"]);
});

test("R5-F1: missing manifest-referenced script records scan-incomplete, never works", async () => {
  const report = await analyze(manifestWith({ background: { scripts: ["bg.mjs"] } }), {});
  assert.equal(report.scanComplete, false);
  assert.equal(report.verdict, "partial");
  const gap = report.gaps.find((g) => g.kind === "scan-incomplete");
  assert.ok(gap, `gaps=${JSON.stringify(report.gaps)}`);
  assert.match(gap.detail, /bg\.mjs/);
  assert.match(gap.detail, /missing from the package/);
  assert.equal(reportNeedsConversion(report), false, "scan-incomplete alone must not authorize conversion");
});

test("R5-F1: missing HTML-referenced script records scan-incomplete", async () => {
  const report = await analyze(manifestWith({ browser_action: { default_popup: "popup.html" } }), {
    "a.js": CLEAN,
    "popup.html": '<html><head><script src="gone.foo"></script></head></html>',
  });
  assert.equal(report.scanComplete, false);
  assert.equal(report.verdict, "partial");
  const gap = report.gaps.find((g) => g.kind === "scan-incomplete");
  assert.ok(gap, `gaps=${JSON.stringify(report.gaps)}`);
  assert.match(gap.detail, /gone\.foo/);
  assert.match(gap.detail, /missing from the package/);
});

test("R5-F1: non-UTF-8 manifest-referenced odd-extension script records scan-incomplete", async () => {
  const report = await analyze(manifestWith({ background: { scripts: ["bg.foo"] } }), {
    "bg.foo": new Uint8Array([0xff, 0xfe, ...new TextEncoder().encode(IDENTITY)]),
  });
  assert.equal(report.scanComplete, false);
  assert.equal(report.verdict, "partial");
  const gap = report.gaps.find((g) => g.kind === "scan-incomplete");
  assert.ok(gap, `gaps=${JSON.stringify(report.gaps)}`);
  assert.match(gap.detail, /bg\.foo is not valid UTF-8/);
});

test("R5-F1: over-cap manifest-referenced script records scan-incomplete naming it", async () => {
  const report = await analyze(
    manifestWith({ background: { scripts: ["a.js", "zref.foo"] } }),
    { "a.js": CLEAN, "zref.foo": IDENTITY },
    { maxScanChars: 40 },
  );
  assert.equal(report.scanComplete, false);
  assert.equal(report.verdict, "partial");
  const gap = report.gaps.find((g) => g.kind === "scan-incomplete");
  assert.ok(gap, `gaps=${JSON.stringify(report.gaps)}`);
  assert.match(gap.detail, /zref\.foo/);
  assert.ok(!report.apisUsed.includes("identity.getRedirectURL"), "past-cap referenced file was not scanned");
  assert.deepEqual(report.apisUsed, ["storage.local.get"], "pre-cap findings are kept");
});

test("R5-F1: non-UTF-8 extension HTML records scan-incomplete (its scripts are unreadable)", async () => {
  const report = await analyze(manifestWith({ browser_action: { default_popup: "popup.html" } }), {
    "a.js": CLEAN,
    "popup.html": new Uint8Array([0xff, 0x3c, 0x68]),
  });
  assert.equal(report.scanComplete, false);
  assert.equal(report.verdict, "partial");
  const gap = report.gaps.find((g) => g.kind === "scan-incomplete");
  assert.ok(gap, `gaps=${JSON.stringify(report.gaps)}`);
  assert.match(gap.detail, /popup\.html is not valid UTF-8/);
});

test("R5-F1 helpers: manifest script refs, HTML extraction, ref resolution", () => {
  assert.deepEqual(
    collectManifestScriptRefs({
      background: { scripts: ["a.js", "./b.mjs"], service_worker: "sw.js" },
      content_scripts: [{ js: ["cs.foo"] }, { matches: [] }],
      user_scripts: { api_script: ["api.foo"] },
    }),
    ["a.js", "./b.mjs", "sw.js", "cs.foo", "api.foo"],
  );
  const { srcs, inline } = extractHtmlScripts(
    '<!-- <script src="commented.js"></script> -->' +
      '<SCRIPT SRC="x.foo"></SCRIPT><script src=\'y.js?v=1\'></script>' +
      "<script>browser.tabs.query({})</script>",
  );
  assert.deepEqual(srcs, ["x.foo", "y.js?v=1"]);
  assert.deepEqual(inline, ["browser.tabs.query({})"]);
  assert.equal(resolvePackageRef("./a.js", ""), "a.js");
  assert.equal(resolvePackageRef("/a.js", "pages"), "a.js");
  assert.equal(resolvePackageRef("../shared/x.foo", "pages"), "shared/x.foo");
  assert.equal(resolvePackageRef("x.js?v=1#frag", ""), "x.js");
  assert.equal(resolvePackageRef("https://cdn.example/x.js", ""), null);
  assert.equal(resolvePackageRef("//cdn.example/x.js", ""), null);
});

test("judge item 2: scan cap stays the named 100 MB decimal cap with its rationale comment", () => {
  assert.equal(MAX_SCAN_MB_DECIMAL, 100, "literal decimal MB value");
  assert.equal(MAX_SCAN_CHARS, 100_000_000, "100 x 10^6 chars, the same decimal unit as the 15 MB gate");
  assert.equal(MAX_SCAN_CHARS, MAX_SCAN_MB_DECIMAL * 1_000_000);
  const analyzer = readFileSync(join(root, "extension/src/lib/analyzer.js"), "utf8");
  assert.match(analyzer, /Bitwarden[\s\S]{0,160}19 MB/, "rationale names the measured Bitwarden JS volume");
  assert.match(analyzer, /headroom/, "rationale states the headroom over that measurement");
});

test("judge item 4: tampering with a bundle copy in a temp dir fails the drift check", () => {
  const tmp = mkdtempSync(join(tmpdir(), "lws-tamper-"));
  try {
    cpSync(join(root, "extension"), join(tmp, "extension"), { recursive: true });
    cpSync(join(root, "scripts"), join(tmp, "scripts"), { recursive: true });
    // Control: the untampered copy passes the same check.
    execFileSync(process.execPath, ["scripts/build.mjs", "--sync-source", "--check"], {
      cwd: tmp,
      stdio: "pipe",
    });
    // Tamper: one appended line in a committed bundle copy.
    appendFileSync(join(tmp, "extension/src/background/background.bundle.js"), "\n// tampered\n", "utf8");
    let refused = null;
    try {
      execFileSync(process.execPath, ["scripts/build.mjs", "--sync-source", "--check"], {
        cwd: tmp,
        stdio: "pipe",
      });
    } catch (error) {
      refused = error;
    }
    assert.ok(refused, "drift check must fail on a tampered bundle");
    assert.notEqual(refused.status, 0, `exit status=${refused.status}`);
    assert.match(`${refused.stdout ?? ""}${refused.stderr ?? ""}`, /stale bundle/);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("judge item 5: README Limits carries the one shared wording (evasion, >15 MB click, inline CSP)", () => {
  const readme = readFileSync(join(root, "README.md"), "utf8");
  const limits = readme.slice(readme.indexOf("## Limits"), readme.indexOf("## Development"));
  assert.match(limits, /dynamically computed, destructured, or aliased/, "shared evasion wording");
  assert.match(limits, /> ?15 MB packages are only analyzed on explicit click/, "shared >15 MB explicit-click wording");
  assert.match(limits, /case-insensitively/, "scan-set wording covers js/mjs/cjs case-insensitively");
  assert.match(limits, /Inline[\s\S]{0,40}<script>/, "inline-script sentence present");
  assert.match(limits, /scanned too/, "inline scripts are scanned (round-6 fix)");
  assert.match(limits, /CSP blocks them/, "Ladybird CSP runtime block is noted");
  assert.ok(!limits.includes("is not scanned, and APIs"), "stale pre-fix inline claim removed from Limits");
});
