// Round-5 regressions (lead extra-r5.md):
//  - R4-F1 (MATERIAL, round-4 attacker): analyzeXpi silently stopped
//    scanning JS after 5 MB cumulative, so an offending file after a
//    >5 MB pad file produced a false "works" verdict. The scan is
//    now per-file streaming (sorted order, API set only) under a
//    100 MB decimal cap, and any cap hit / undecodable JS becomes an
//    explicit "scan-incomplete" gap that forces "partial".
//  - Judge items 2-6 (round-4 judge.md): named decimal threshold
//    constant (item 3) asserted literally here; source-manifest
//    parity is enforced in scripts/lint.mjs (item 4); e2e cleanup
//    already logs the actual uniquified path (item 5, verified in
//    scripts/e2e.mjs); README "Limits" states the static lower
//    bound (item 6). The post-call lastError restore assertion
//    (item 2) was already in best/ (compat.test.mjs getter-only
//    fake + e2e crafted leg) and is untouched.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import {
  analyzeAddon,
  createScanSession,
  reportNeedsConversion,
} from "../extension/src/lib/analyzer.js";
import {
  AUTO_ANALYZE_MAX_BYTES,
  AUTO_ANALYZE_MAX_MB_DECIMAL,
} from "../extension/src/lib/amo-url.js";
import { analyzeXpi } from "../extension/src/lib/converter.js";
import { makeXpi, nodeInflate } from "./support.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

const cleanManifest = {
  manifest_version: 2,
  name: "Scan Completeness",
  version: "1.0.0",
  permissions: ["storage"],
  background: { scripts: ["a.js"] },
  browser_specific_settings: { gecko: { id: "scan@example.com" } },
};

const padComment = (chars) => `//${"x".repeat(chars)}\n`;

test("R4-F1 attacker repro: offending file after a >5 MB pad is reported, in either zip order", async () => {
  const pad = padComment(5_100_000);
  const offending = "browser.identity.getRedirectURL();";
  const bigFirst = await analyzeXpi(
    await makeXpi(cleanManifest, { "a.js": pad, "z.js": offending }),
    { inflate: nodeInflate },
  );
  const offendingFirst = await analyzeXpi(
    await makeXpi(cleanManifest, { "z.js": offending, "a.js": pad }),
    { inflate: nodeInflate },
  );
  for (const report of [bigFirst, offendingFirst]) {
    assert.equal(report.scanComplete, true, "5.1 MB of JS is inside the new cap: fully scanned");
    assert.equal(report.verdict, "partial", "never a false works on the unscanned prefix");
    assert.ok(report.apisUsed.includes("identity.getRedirectURL"), `apisUsed=${report.apisUsed}`);
    assert.ok(report.gaps.some((g) => g.detail.includes("identity.getRedirectURL")));
    assert.ok(!report.gaps.some((g) => g.kind === "scan-incomplete"));
  }
  assert.deepEqual(bigFirst.apisUsed, offendingFirst.apisUsed, "zip entry order cannot hide APIs");
  assert.deepEqual(bigFirst.gaps, offendingFirst.gaps, "deterministic regardless of entry order");
});

test("R4-F1 counterpart: a clean add-on with >5 MB of JS still works and is fully scanned", async () => {
  const report = await analyzeXpi(
    await makeXpi(cleanManifest, {
      "a.js": padComment(5_100_000),
      "z.js": "browser.storage.local.get('k');",
    }),
    { inflate: nodeInflate },
  );
  assert.equal(report.verdict, "works");
  assert.equal(report.scanComplete, true);
  assert.deepEqual(report.gaps, []);
  assert.deepEqual(report.apisUsed, ["storage.local.get"]);
});

test("R4-F1 cap hit: analyzeXpi records scan-incomplete, downgrades works, names the unscanned file", async () => {
  const bytes = await makeXpi(cleanManifest, {
    "a.js": "browser.storage.local.get('k');",
    "z.js": "browser.identity.getRedirectURL();",
  });
  // Force the cap below a.js+z.js without allocating the real cap.
  const report = await analyzeXpi(bytes, { inflate: nodeInflate, maxScanChars: 40 });
  assert.equal(report.scanComplete, false);
  assert.equal(report.verdict, "partial", "an incomplete scan can never claim works");
  const gap = report.gaps.find((g) => g.kind === "scan-incomplete");
  assert.ok(gap, `gaps=${JSON.stringify(report.gaps)}`);
  assert.match(gap.detail, /not fully analyzed/);
  assert.match(gap.detail, /z\.js/, "the unscanned remainder is named");
  assert.deepEqual(report.apisUsed, ["storage.local.get"], "APIs found before the cap are kept");
  assert.equal(
    reportNeedsConversion(report),
    false,
    "scan-incomplete alone must not authorize an unsigned downgrade",
  );
});

test("R4-F1 cap hit via analyzeAddon sources: partial + scan-incomplete, findings before the cap kept", () => {
  const report = analyzeAddon({
    manifest: cleanManifest,
    files: ["manifest.json", "a.js", "z.js"],
    sources: {
      "a.js": "browser.identity.getRedirectURL();",
      "z.js": "browser.tabs.captureVisibleTab(1);",
    },
    maxScanChars: 40,
  });
  assert.equal(report.scanComplete, false);
  assert.equal(report.verdict, "partial");
  assert.ok(report.gaps.some((g) => g.kind === "scan-incomplete"));
  assert.ok(report.apisUsed.includes("identity.getRedirectURL"), "pre-cap findings survive");
  assert.ok(!report.apisUsed.includes("tabs.captureVisibleTab"), "past-cap file was not scanned");
});

test("R4-F1: scan-incomplete alongside a real API gap still authorizes conversion", () => {
  const report = analyzeAddon({
    manifest: cleanManifest,
    files: ["manifest.json", "a.js", "z.js"],
    sources: {
      "a.js": "browser.identity.getRedirectURL();",
      "z.js": "x".repeat(500),
    },
    maxScanChars: 40,
  });
  assert.equal(report.verdict, "partial");
  assert.ok(report.gaps.some((g) => g.kind === "scan-incomplete"));
  assert.ok(report.gaps.some((g) => g.detail.includes("identity.getRedirectURL")));
  assert.equal(reportNeedsConversion(report), true, "the real gap, not the incomplete scan, converts");
});

test("R4-F1: non-UTF-8 JS in the XPI is an explicit unscanned remainder, not a silent skip", async () => {
  const report = await analyzeXpi(
    await makeXpi(cleanManifest, {
      "a.js": "browser.storage.local.get('k');",
      "z.js": new Uint8Array([0xff, 0xfe, 0x62, 0x72]),
    }),
    { inflate: nodeInflate },
  );
  assert.equal(report.scanComplete, false);
  assert.equal(report.verdict, "partial");
  const gap = report.gaps.find((g) => g.kind === "scan-incomplete");
  assert.ok(gap, `gaps=${JSON.stringify(report.gaps)}`);
  assert.match(gap.detail, /z\.js is not valid UTF-8/);
});

test("scan session: deterministic accounting of scanned vs unscanned files", () => {
  const session = createScanSession({ maxChars: 10, maxFiles: 10 });
  assert.equal(session.addFile("a.js", "browser.tabs.query({})"), false, "first file already over a 10-char cap");
  session.markUnscanned("b.js", "b.js is not valid UTF-8");
  const finished = session.finish();
  assert.equal(finished.scanComplete, false);
  assert.equal(finished.scannedFiles, 0);
  assert.equal(finished.unscannedCount, 2);
  assert.match(finished.incompleteDetail, /not fully analyzed/);
  assert.match(finished.incompleteDetail, /a\.js/);
});

test("judge item 3: the 15 MB gate is frozen in a named decimal constant", () => {
  assert.equal(AUTO_ANALYZE_MAX_MB_DECIMAL, 15, "literal decimal MB value");
  assert.equal(AUTO_ANALYZE_MAX_BYTES, 15_000_000, "derived byte value stays 15 x 10^6");
  assert.equal(
    AUTO_ANALYZE_MAX_BYTES,
    AUTO_ANALYZE_MAX_MB_DECIMAL * 1_000_000,
    "bytes are derived from the named decimal constant, never redefined",
  );
});

test("judge item 6 / badge: content shows not-fully-analyzed and excludes it from conversion", () => {
  const amo = readFileSync(join(root, "extension/src/content/amo.js"), "utf8");
  assert.ok(amo.includes("Partial — not fully analyzed:"), "badge headline for incomplete scans");
  assert.ok(amo.includes('g.kind !== "scan-incomplete"'), "scan-incomplete alone offers no conversion");
  assert.ok(amo.includes("scanIncomplete"), "content keys off the analyzer flag/gap");
  const readme = readFileSync(join(root, "README.md"), "utf8");
  assert.match(readme, /## Limits/);
  assert.match(readme, /static lower bound/);
  assert.match(readme, /not fully analyzed/);
});
