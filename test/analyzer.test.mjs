import assert from "node:assert/strict";
import { test } from "node:test";

import {
  analyzeAddon,
  MAX_SCAN_CHARS,
  MAX_SCAN_MB_DECIMAL,
  MAX_SOURCE_CHARS,
  scanApiUsage,
  stripCommentsAndStrings,
} from "../extension/src/lib/analyzer.js";

const cleanManifest = {
  manifest_version: 2,
  name: "Clean Addon",
  version: "1.0",
  permissions: ["storage", "tabs"],
  background: { scripts: ["bg.js"] },
};

test("analyzer: clean manifest works", () => {
  const report = analyzeAddon({
    manifest: cleanManifest,
    files: ["manifest.json", "bg.js"],
    sources: { "bg.js": "browser.storage.local.get('x'); chrome.tabs.query({});" },
  });
  assert.equal(report.verdict, "works");
  assert.deepEqual(report.gaps, []);
  assert.deepEqual(report.apisUsed, ["storage.local.get", "tabs.query"]);
});

test("analyzer: unsupported permission and API degrade to partial, deterministically", () => {
  const manifest = {
    ...cleanManifest,
    permissions: ["identity", "storage"],
  };
  const a = analyzeAddon({
    manifest,
    files: ["manifest.json", "bg.js"],
    sources: { "bg.js": "browser.identity.launchWebAuthFlow({}); browser.tabs.captureVisibleTab(1);" },
  });
  const b = analyzeAddon({
    manifest,
    files: ["manifest.json", "bg.js"],
    sources: { "bg.js": "browser.tabs.captureVisibleTab(1); browser.identity.launchWebAuthFlow({});" },
  });
  assert.equal(a.verdict, "partial");
  assert.deepEqual(a, b);
  assert.ok(a.gaps.some((g) => g.detail.includes('permission "identity"')));
  assert.ok(a.gaps.some((g) => g.detail.includes("identity.launchWebAuthFlow")));
  assert.ok(a.gaps.some((g) => g.detail.includes("tabs.captureVisibleTab")));
});

test("analyzer: service-worker-only background is fatal (unsupported)", () => {
  const report = analyzeAddon({
    manifest: {
      manifest_version: 3,
      name: "SW Addon",
      version: "1.0",
      background: { service_worker: "sw.js" },
    },
    files: ["manifest.json", "sw.js"],
    sources: {},
  });
  assert.equal(report.verdict, "unsupported");
  assert.ok(report.gaps.some((g) => g.detail.includes("service_worker")));
});

test("analyzer: bad manifest_version and missing manifest are fatal", () => {
  const report = analyzeAddon({
    manifest: { ...cleanManifest, manifest_version: 4 },
    files: ["manifest.json"],
    sources: {},
  });
  assert.equal(report.verdict, "unsupported");
  assert.equal(analyzeAddon({ manifest: null, files: [], sources: {} }).verdict, "unsupported");
  assert.equal(
    analyzeAddon({ manifest: cleanManifest, files: ["bg.js"], sources: {} }).verdict,
    "unsupported",
  );
});

test("analyzer: static scan ignores comments and strings", () => {
  const used = scanApiUsage({
    "a.js": [
      "// browser.identity.launchWebAuthFlow() in a comment",
      "const s = 'browser.tabs.captureVisibleTab';",
      "/* chrome.downloads.pause() */",
      "browser.storage.local.get(null);",
    ].join("\n"),
  });
  assert.deepEqual(used, ["storage.local.get"]);
  assert.equal(stripCommentsAndStrings("a='x'//y\nb=1"), 'a=""\nb=1');
});

test("analyzer: scan size caps fail loudly instead of unbounded work", () => {
  // Round 5 (R4-F1): the cap is now 100 MB decimal, not the old
  // silent 5 MB truncation. A forced small cap proves the loud
  // failure without allocating 100 MB in a unit test, and the
  // exported constants pin the real values.
  assert.equal(MAX_SCAN_MB_DECIMAL, 100, "100 MB decimal");
  assert.equal(MAX_SCAN_CHARS, 100_000_000);
  assert.equal(MAX_SOURCE_CHARS, MAX_SCAN_CHARS);
  assert.throws(() => scanApiUsage({ "a.js": "x".repeat(101) }, { maxChars: 100 }), /size cap/);
  assert.throws(
    () => scanApiUsage({ "a.js": "1", "b.js": "2" }, { maxFiles: 1 }),
    /too many source files/,
  );
  // 5 MB + 1 no longer throws: it is well inside the new cap.
  assert.deepEqual(scanApiUsage({ "a.js": "x".repeat(5_000_001) }), []);
});

test("analyzer: template-literal interpolations are scanned (attacker F5 regression)", () => {
  const used = scanApiUsage({
    "a.js": "const s = `${await browser.tabs.captureVisibleTab()}`;",
  });
  assert.deepEqual(used, ["tabs.captureVisibleTab"]);
  const report = analyzeAddon({
    manifest: cleanManifest,
    files: ["manifest.json", "bg.js"],
    sources: { "bg.js": "const s = `${await browser.tabs.captureVisibleTab()}`;" },
  });
  assert.equal(report.verdict, "partial");
  assert.ok(report.gaps.some((g) => g.detail.includes("tabs.captureVisibleTab")));
  // Nested templates and strings inside interpolations stay sane:
  // literal text mentioning an API is still ignored, code is seen.
  const used2 = scanApiUsage({
    "b.js": "const t = `browser.identity.launchWebAuthFlow ${`x${chrome.downloads.pause()}`} ${'browser.tabs.captureVisibleTab'}`;",
  });
  assert.deepEqual(used2, ["downloads.pause"]);
});

test("analyzer: ignored-key-only manifest still works, conversion not authorized (attacker F9)", () => {
  const report = analyzeAddon({
    manifest: { ...cleanManifest, homepage_url: "https://example.com" },
    files: ["manifest.json", "bg.js"],
    sources: {},
  });
  assert.equal(report.verdict, "works");
  assert.ok(report.gaps.some((g) => g.kind === "ignored-key"));
});

test("analyzer: empty background scripts are fatal (attacker F10)", () => {
  const report = analyzeAddon({
    manifest: { ...cleanManifest, background: { scripts: [] } },
    files: ["manifest.json", "bg.js"],
    sources: {},
  });
  assert.equal(report.verdict, "unsupported");
});

test("analyzer: ignored manifest keys are reported, theme key is fatal-feature", () => {
  const report = analyzeAddon({
    manifest: { ...cleanManifest, theme: { images: {} }, some_future_key: 1 },
    files: ["manifest.json"],
    sources: {},
  });
  assert.ok(report.gaps.some((g) => g.kind === "fatal-feature" && g.detail.includes('"theme"')));
  assert.ok(report.gaps.some((g) => g.detail.includes('"some_future_key"')));
});
