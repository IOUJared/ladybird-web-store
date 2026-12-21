// Round-4 must-fix regressions (lead extra-r4.md, items 2-4):
// zero-size deflated entries through the converter, the single
// 15 MB analysis threshold (both boundary sides, honest decimal-MB
// button label), and patched-rejection retryable semantics
// (user-cancel retryable per lead decision). The shim lastError
// fix (item 1) is tested in compat.test.mjs against a faithful
// getter-only fake and proven live in Ladybird by the e2e
// converted-leg probe (see NOTES.md).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { convertXpi } from "../extension/src/lib/converter.js";
import { AUTO_ANALYZE_MAX_BYTES, packageSizeLabel, shouldAutoAnalyze } from "../extension/src/lib/amo-url.js";
import { describeInstallRejection } from "../extension/src/lib/messages.js";
import { readZip } from "../extension/src/lib/zip.js";
import { dec, makeRawZip, nodeDeflate, nodeInflate } from "./support.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

const manifest = {
  manifest_version: 2,
  name: "Empty Entry",
  version: "1.0.0",
  permissions: ["storage", "identity"],
  background: { scripts: ["bg.js"] },
  browser_specific_settings: { gecko: { id: "empty@example.com" } },
};

test("converter: XPI with a zero-size deflated entry converts via the Node adapter (R3-F2)", async () => {
  const bytes = makeRawZip([
    { name: "manifest.json", data: JSON.stringify(manifest), method: 8 },
    { name: "bg.js", data: "browser.identity.getRedirectURL();", method: 8 },
    { name: "web_accessible_resources/empty", data: new Uint8Array(0), method: 8 },
  ]);
  const result = await convertXpi(bytes, {
    inflate: nodeInflate,
    deflate: nodeDeflate,
    shimSource: "// shim\n",
  });
  const entries = await readZip(result.bytes, { inflate: nodeInflate });
  const empty = entries.find((e) => e.name === "web_accessible_resources/empty");
  assert.ok(empty, "zero-size entry survives conversion");
  assert.equal(empty.data.length, 0);
  const convertedManifest = JSON.parse(dec(entries.find((e) => e.name === "manifest.json").data));
  assert.equal(convertedManifest.browser_specific_settings.gecko.id, "empty@example.com");
});

test("threshold: one decimal-MB definition, both sides of the boundary (item 3)", () => {
  assert.equal(AUTO_ANALYZE_MAX_BYTES, 15_000_000, "15 MB decimal, not 15 MiB");
  assert.equal(shouldAutoAnalyze(0), true);
  assert.equal(shouldAutoAnalyze(15_000_000), true, "at the boundary: auto-analyze");
  assert.equal(shouldAutoAnalyze(15_000_001), false, "one byte over: explicit check button");
  assert.equal(shouldAutoAnalyze(15_700_000), false);
  assert.equal(shouldAutoAnalyze(null), false);
  assert.equal(shouldAutoAnalyze(undefined), false);
  assert.equal(shouldAutoAnalyze(-1), false);
  assert.equal(shouldAutoAnalyze(1.5), false);
  assert.equal(shouldAutoAnalyze(Number.NaN), false);
});

test("threshold: button label is decimal MB, the unit the constant is in (item 3)", () => {
  assert.equal(packageSizeLabel(15_000_000), "15.0 MB");
  assert.equal(packageSizeLabel(15_000_001), "15.0 MB", "rounds to 15.0 but the gate above is byte-exact");
  assert.equal(packageSizeLabel(4_637_675), "4.6 MB");
  assert.equal(packageSizeLabel(0), "0.0 MB");
  assert.equal(packageSizeLabel(null), null);
  assert.equal(packageSizeLabel(-5), null);
  assert.equal(packageSizeLabel("big"), null);
});

test("threshold: content script has no second copy of the constant (item 3)", () => {
  const amo = readFileSync(join(root, "extension/src/content/amo.js"), "utf8");
  assert.ok(amo.includes("shouldAutoAnalyze"), "content imports the lib gate");
  assert.ok(amo.includes("packageSizeLabel"), "content imports the lib label");
  assert.ok(!amo.includes("15_000_000"), "no duplicated threshold literal in content");
  assert.ok(!amo.includes("15 * 1024"), "no MiB redefinition in content");
  assert.ok(!/1_000_000/.test(amo), "content does not hand-divide bytes by 1e6 anymore");
});

test("patched rejections: retryable semantics per lead decision (item 4)", () => {
  const cancel = describeInstallRejection(new Error("The user cancelled the installation"));
  assert.equal(cancel.code, "install-cancelled");
  assert.equal(cancel.retryable, true, "user-cancel is retryable: the user may change their mind");
  const busy = describeInstallRejection(new Error("Another copy of Ladybird is using this profile."));
  assert.equal(busy.code, "profile-busy");
  assert.equal(busy.retryable, true);
  const hash = describeInstallRejection(new Error("hash mismatch: does not match"));
  assert.equal(hash.code, "hash-mismatch");
  assert.equal(hash.retryable, true);
  assert.equal(describeInstallRejection(new Error("signature rejected")).retryable, false);
  assert.equal(describeInstallRejection(new Error("must be an https URL")).retryable, false);
  const other = describeInstallRejection(new Error("weird native failure"));
  assert.equal(other.retryable, true);
  assert.match(other.message, /weird native failure/);
  // Hostile shapes do not throw.
  assert.equal(describeInstallRejection(null).code, "install-failed");
  assert.equal(describeInstallRejection("").retryable, true);
});

test("analyzeProgress: percent and label while downloading, then analyzing", async () => {
  const { analyzeProgress } = await import("../extension/src/lib/amo-url.js");
  assert.deepEqual(analyzeProgress({ phase: "download", received: 3_100_000, total: 28_700_000 }), {
    percent: 10, label: "Downloading 3.1 of 28.7 MB…",
  });
  assert.deepEqual(analyzeProgress({ phase: "download", received: 0, total: 0 }), { percent: 0, label: "Downloading…" });
  assert.deepEqual(analyzeProgress({ phase: "download", received: 5, total: null }), { percent: null, label: "Downloading…" });
  assert.equal(analyzeProgress({ phase: "download", received: 99, total: 10 }).percent, 100, "clamped");
  assert.deepEqual(analyzeProgress({ phase: "analyze" }), { percent: 100, label: "Analyzing the add-on's code…" });
  assert.deepEqual(analyzeProgress(null), { percent: null, label: "Checking compatibility…" });
});
