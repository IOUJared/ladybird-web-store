// Divergent round-3 loadability: extension/manifest.json points at
// committed classic bundles, so extension/ loads as-is. This test
// proves (a) every manifest/HTML-referenced file exists in the
// SOURCE tree, (b) the bundles are in sync with the ESM sources
// (regenerate with `npm run sync-source`), and (c) the bundles
// syntax-check as classic scripts.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const ext = join(root, "extension");

test("source tree: manifest + popup references exist and bundles are classic scripts", () => {
  const manifest = JSON.parse(readFileSync(join(ext, "manifest.json"), "utf8"));
  const refs = [
    ...manifest.background.scripts,
    ...manifest.content_scripts.flatMap((c) => [...c.js, ...c.css]),
    manifest.browser_action.default_popup,
    ...Object.values(manifest.icons),
  ];
  for (const ref of refs) assert.ok(existsSync(join(ext, ref)), `missing in source tree: ${ref}`);
  const popupHtml = readFileSync(join(ext, manifest.browser_action.default_popup), "utf8");
  assert.match(popupHtml, /src="popup\.bundle\.js"/);
  assert.ok(existsSync(join(ext, "src/popup/popup.bundle.js")));
  for (const rel of ["src/background/background.bundle.js", "src/content/amo.bundle.js", "src/popup/popup.bundle.js"]) {
    const text = readFileSync(join(ext, rel), "utf8");
    assert.ok(text.startsWith("// GENERATED classic-script bundle"), `${rel} missing generated banner`);
    assert.ok(!/^import |^export /m.test(text), `${rel} must not contain ESM syntax`);
    execFileSync(process.execPath, ["--check", join(ext, rel)], { stdio: "pipe" });
  }
});

test("source bundles do not drift from ESM sources (npm run sync-source)", () => {
  execFileSync(process.execPath, ["scripts/build.mjs", "--sync-source", "--check"], { cwd: root, stdio: "pipe" });
});
