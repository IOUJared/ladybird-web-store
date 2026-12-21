// Round-3 regression tests: judge critique items 1-8 + attacker
// round-2 findings F1 (MATERIAL), F3-F6, and the lead decisions
// (15 MB analysis gate). Pure/offline; background-level patched
// rejection mapping lives in test/background.test.mjs.
import assert from "node:assert/strict";
import { test } from "node:test";

import { analyzeAddon, scanApiUsage, stripCommentsAndStrings } from "../extension/src/lib/analyzer.js";
import { shouldAutoAnalyze, AUTO_ANALYZE_MAX_BYTES, validateDownloadUrl } from "../extension/src/lib/amo-url.js";
import { classifyInstallResponse, describeInstallRejection } from "../extension/src/lib/messages.js";
import { compareVersions } from "../extension/src/lib/versions.js";
import { fetchVerifiedXpiBytes } from "../extension/src/lib/download.js";
import { analyzeXpi } from "../extension/src/lib/converter.js";
import { makeXpi, nodeInflate } from "./support.mjs";

const found = (src) => scanApiUsage({ "a.js": src }).length > 0;

test("analyzer F1 MATERIAL: regex literal with a quote does not blind the scan", () => {
  assert.deepEqual(scanApiUsage({ "a.js": 'const r=/x"y/; browser.tabs.captureVisibleTab();' }), ["tabs.captureVisibleTab"]);
});
test("analyzer F1 MATERIAL: regex literal with escaped // does not blind the scan", () => {
  assert.deepEqual(scanApiUsage({ "a.js": String.raw`const r=/a\/\//; browser.tabs.captureVisibleTab();` }), ["tabs.captureVisibleTab"]);
});
test("analyzer F1 MATERIAL: regex literal with a backtick does not blind the scan", () => {
  assert.deepEqual(scanApiUsage({ "a.js": 'const r=/x`y/; browser.tabs.captureVisibleTab();' }), ["tabs.captureVisibleTab"]);
});
test("analyzer: regex char class, flags, return-position and template interp", () => {
  assert.ok(found(String.raw`const r=/[/"\`]/g; browser.tabs.captureVisibleTab();`));
  assert.ok(found('function f(){ return /x"y/.test(s) ? browser.tabs.captureVisibleTab() : 0; }'));
  assert.ok(found('const s=`v ${browser.identity.getRedirectURL()}`;'));
  assert.ok(found('const r=/a/; const t=`${/x`y/ ? browser.identity.launchWebAuthFlow() : 0}`;'));
});
test("analyzer: division is not mistaken for a regex", () => {
  assert.ok(found("const q=a/b/c; browser.identity.getRedirectURL();"));
  assert.ok(found("x/=2; browser.tabs.captureVisibleTab();"));
  assert.ok(found("(a+b)/c; browser.tabs.captureVisibleTab();"));
  assert.ok(found("const q=arr[i]/2; browser.tabs.captureVisibleTab();"));
});
test("analyzer: mentions inside strings/comments/regex bodies stay uncounted", () => {
  assert.equal(found('// browser.identity.getRedirectURL()\nconst t="browser.tabs.captureVisibleTab";'), false);
  assert.equal(found('const r=/browser\\.identity/;'), false);
  assert.equal(stripCommentsAndStrings("/* browser.tabs.x */ 1"), "  1");
});

test("versions F6: negative and build-metadata segments compare", () => {
  assert.equal(compareVersions("1.-1", "1"), -1);
  assert.equal(compareVersions("1.0+", "1.0"), 0);
  assert.equal(compareVersions("1.1pre", "1.0+"), 1);
});
test("versions F6: huge segments keep BigInt precision", () => {
  assert.equal(compareVersions("99999999999999999999", "99999999999999999998"), 1);
  assert.equal(compareVersions("99999999999999999998", "99999999999999999999"), -1);
});

test("analyzer F4: converter-fixable manifests are partial, not unsupported", () => {
  const base = { manifest_version: 2, name: "X", version: "1.0", background: { scripts: ["bg.js"] }, permissions: [] };
  const bogusType = analyzeAddon({ manifest: { ...base, background: { scripts: ["bg.js"], type: "bogus" } }, files: ["manifest.json", "bg.js"], sources: {} });
  assert.equal(bogusType.verdict, "partial");
  assert.ok(bogusType.gaps.some((g) => g.kind === "fixable"));
  const cs = analyzeAddon({ manifest: { ...base, content_scripts: [{ js: ["c.js"] }] }, files: ["manifest.json", "bg.js", "c.js"], sources: {} });
  assert.equal(cs.verdict, "partial");
  assert.ok(cs.gaps.some((g) => g.kind === "fixable"));
});

test("analyzer F4 end-to-end: analyzeXpi on a bogus-type XPI is convertible, not condemned", async () => {
  const manifest = { manifest_version: 2, name: "X", version: "1.0", background: { scripts: ["bg.js"], type: "bogus" }, permissions: ["storage"] };
  const bytes = await makeXpi(manifest, { "bg.js": "" });
  const report = await analyzeXpi(bytes, { inflate: nodeInflate });
  assert.equal(report.verdict, "partial");
});

test("messages: patched rejection mapping is distinct per cause", () => {
  assert.equal(describeInstallRejection(new Error("The user cancelled the installation")).code, "install-cancelled");
  assert.equal(describeInstallRejection(new Error("The hash of the downloaded package does not match the expected hash")).code, "hash-mismatch");
  const other = describeInstallRejection(new Error("weird native failure"));
  assert.equal(other.code, "install-failed");
  assert.match(other.message, /weird native failure/);
});

test("messages F3/F5: interrupted downloads are not saved; warnings survive", () => {
  const interrupted = classifyInstallResponse({ ok: true, method: "downloaded", completion: "interrupted", filename: "x.xpi" });
  assert.equal(interrupted.kind, "interrupted");
  const saved = classifyInstallResponse({ ok: true, method: "downloaded-converted", completion: "complete", filename: "x.xpi", warnings: ["dropped content_scripts[0]"] });
  assert.equal(saved.kind, "saved");
  assert.deepEqual(saved.warnings, ["dropped content_scripts[0]"]);
  assert.equal(classifyInstallResponse({ ok: true, method: "patched-install" }).kind, "patched");
  assert.equal(classifyInstallResponse({ ok: false, error: { message: "boom" } }).kind, "error");
});

test("lead decision: auto-analyze only at or below 15 MB", () => {
  assert.equal(AUTO_ANALYZE_MAX_BYTES, 15_000_000);
  assert.equal(shouldAutoAnalyze(15_000_000), true);
  assert.equal(shouldAutoAnalyze(15_000_001), false);
  assert.equal(shouldAutoAnalyze(null), false);
  assert.equal(shouldAutoAnalyze(undefined), false);
});

test("amo-url: strict download-path validation (builder-3 steal)", () => {
  assert.ok(validateDownloadUrl("https://addons.mozilla.org/firefox/downloads/file/123/a-1.0.xpi"));
  assert.equal(validateDownloadUrl("https://addons.mozilla.org/firefox/downloads/file/abc/a.xpi"), null);
  assert.equal(validateDownloadUrl("https://addons.mozilla.org/firefox/downloads/file/123/a.xpi?x=1"), null);
  assert.equal(validateDownloadUrl("https://addons.mozilla.org/firefox/downloads/file/123/a.zip"), null);
});

test("download: running total over AMO's recorded size aborts mid-stream (builder-1 steal)", async () => {
  let pulled = 0;
  const body = {
    getReader: () => ({
      async read() {
        pulled += 1;
        if (pulled > 50) return { done: true, value: undefined };
        return { done: false, value: new Uint8Array(10) };
      },
      async cancel() { this.cancelled = true; },
      releaseLock() {},
    }),
  };
  await assert.rejects(
    fetchVerifiedXpiBytes({
      url: "https://addons.mozilla.org/firefox/downloads/file/1/a.xpi",
      expectedSize: 25,
      expectedHash: null,
      maxBytes: 200_000_000,
      fetchFn: async () => ({ ok: true, status: 200, url: "https://addons.mozilla.org/firefox/downloads/file/1/a.xpi", headers: { get: () => null }, body }),
      validateUrl: (u) => u,
      digestHex: async () => "0".repeat(64),
    }),
    (e) => e.code === "size-mismatch",
  );
  assert.ok(pulled <= 4, `stream should abort early, pulled ${pulled} chunks`);
});

test("classifyInstallResponse: a one-click converted install counts as installed", () => {
  const outcome = classifyInstallResponse({ ok: true, method: "patched-install-converted", filename: "x-converted.xpi", warnings: ["note"] });
  assert.equal(outcome.kind, "patched");
  assert.deepEqual(outcome.warnings, ["note"]);
});

test("offersConvertedInstall: only with a real gap and unsigned installs allowed", async () => {
  const { offersConvertedInstall } = await import("../extension/src/lib/messages.js");
  const gap = { kind: "missing-api", detail: "identity.getRedirectURL" };
  const analysis = (allowUnsigned, gaps) => ({ ok: true, allowUnsigned, report: { verdict: "partial", gaps } });
  assert.equal(offersConvertedInstall(analysis(true, [gap])), true);
  assert.equal(offersConvertedInstall(analysis(false, [gap])), false, "hidden while Allow unsigned is off");
  assert.equal(offersConvertedInstall({ ok: true, report: { verdict: "partial", gaps: [gap] } }), false, "stock Ladybird cannot say: hidden");
  assert.equal(offersConvertedInstall(analysis(true, [{ kind: "ignored-key", detail: "x" }, { kind: "scan-incomplete", detail: "y" }])), false, "nothing to convert");
  assert.equal(offersConvertedInstall(analysis(true, [])), false);
  assert.equal(offersConvertedInstall({ ok: false }), false);
  assert.equal(offersConvertedInstall(analysis(false, [gap]), { force: true }), true, "e2e override");
});
