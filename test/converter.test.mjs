import assert from "node:assert/strict";
import { test } from "node:test";

import { analyzeXpi, convertXpi } from "../extension/src/lib/converter.js";
import { readZip } from "../extension/src/lib/zip.js";
import { dec, makeXpi, makeZip, nodeInflate, zipOpts } from "./support.mjs";

const SHIM = "// test shim\nconsole.log('shim');\n";

const addonManifest = {
  manifest_version: 2,
  name: "Needs Shim",
  version: "3.2.1",
  permissions: ["storage"],
  background: { scripts: ["bg.js"] },
  browser_action: { default_popup: "popup.html" },
  content_scripts: [{ matches: ["https://example.com/*"], js: ["content.js"] }],
  browser_specific_settings: { gecko: { id: "needs-shim@example.com" } },
};

async function sampleXpi() {
  return makeXpi(addonManifest, {
    "bg.js": "browser.identity.getRedirectURL();",
    "content.js": "browser.storage.local.get('k');",
    "popup.html": "<html><head><title>p</title></head><body>hi</body></html>",
    "META-INF/mozilla.sf": "fake signature",
    "META-INF/MANIFEST.MF": "fake",
  });
}

test("converter: round-trips, strips META-INF, injects shim first everywhere", async () => {
  const bytes = await sampleXpi();
  const result = await convertXpi(bytes, { ...zipOpts, shimSource: SHIM });
  const entries = await readZip(result.bytes, { inflate: nodeInflate });
  const byName = new Map(entries.map((e) => [e.name, e]));
  assert.equal(byName.has("META-INF/mozilla.sf"), false);
  assert.equal(byName.has("META-INF/MANIFEST.MF"), false);
  assert.equal(result.removedSignatures, 2);
  assert.equal(dec(byName.get("lws-ladybird-compat.js").data), SHIM);

  const manifest = JSON.parse(dec(byName.get("manifest.json").data));
  assert.equal(manifest.background.scripts[0], "lws-ladybird-compat.js");
  assert.deepEqual(manifest.background.scripts.slice(1), ["bg.js"]);
  assert.equal(manifest.content_scripts[0].js[0], "lws-ladybird-compat.js");
  // Gecko id preserved verbatim; no mass key stripping.
  assert.equal(manifest.browser_specific_settings.gecko.id, "needs-shim@example.com");
  assert.equal(manifest.name, "Needs Shim");

  const popup = dec(byName.get("popup.html").data);
  assert.ok(popup.indexOf("lws-ladybird-compat.js") > popup.indexOf("<head>"));
  assert.ok(popup.indexOf("lws-ladybird-compat.js") < popup.indexOf("<title>"));
});

test("converter: analyzer sees the identity gap in the sample XPI", async () => {
  const report = await analyzeXpi(await sampleXpi(), { inflate: nodeInflate });
  assert.equal(report.verdict, "partial");
  assert.ok(report.apisUsed.includes("identity.getRedirectURL"));
});

test("converter: service-worker-only add-ons are refused, not converted", async () => {
  const bytes = await makeXpi(
    { manifest_version: 3, name: "SW", version: "1.0", background: { service_worker: "sw.js" } },
    { "sw.js": "" },
  );
  await assert.rejects(convertXpi(bytes, { ...zipOpts, shimSource: SHIM }), /service_worker/);
});

test("converter: MV3 CSP string is converted to an object, SW key dropped beside scripts", async () => {
  const bytes = await makeXpi(
    {
      manifest_version: 3,
      name: "MV3",
      version: "1.0",
      background: { scripts: ["bg.js"], service_worker: "sw.js" },
      content_security_policy: "script-src 'self'",
    },
    { "bg.js": "" },
  );
  const result = await convertXpi(bytes, { ...zipOpts, shimSource: SHIM });
  const entries = await readZip(result.bytes, { inflate: nodeInflate });
  const manifest = JSON.parse(dec(entries.find((e) => e.name === "manifest.json").data));
  assert.deepEqual(manifest.content_security_policy, { extension_pages: "script-src 'self'" });
  assert.equal(manifest.background.service_worker, undefined);
  assert.ok(result.warnings.length >= 2);
});

test("converter: refuses shim collisions, bad manifests and missing shim", async () => {
  const colliding = await makeXpi(addonManifest, { "lws-ladybird-compat.js": "mine" });
  await assert.rejects(convertXpi(colliding, { ...zipOpts, shimSource: SHIM }), /already contains/);

  const noManifest = await makeZip([{ name: "bg.js", data: "" }]);
  await assert.rejects(convertXpi(noManifest, { ...zipOpts, shimSource: SHIM }), /no root manifest/);

  const badJson = await makeZip([{ name: "manifest.json", data: "{nope" }]);
  await assert.rejects(convertXpi(badJson, { ...zipOpts, shimSource: SHIM }), /not valid JSON/);

  const good = await sampleXpi();
  await assert.rejects(convertXpi(good, { ...zipOpts, shimSource: "" }), /shim/);
});

test("converter: advertised loadability fixes actually fire (attacker F1 regression)", async () => {
  // Invalid background.type: analyzer used to fatal on this BEFORE
  // fixManifest could delete it.
  const bgType = await makeXpi(
    {
      manifest_version: 2, name: "Bogus Type", version: "1.0",
      background: { type: "bogus", scripts: ["bg.js"] },
    },
    { "bg.js": "" },
  );
  const r1 = await convertXpi(bgType, { ...zipOpts, shimSource: SHIM });
  const m1 = JSON.parse(dec((await readZip(r1.bytes, { inflate: nodeInflate })).find((e) => e.name === "manifest.json").data));
  assert.equal(m1.background.type, undefined);
  assert.ok(r1.warnings.some((w) => w.includes("background.type")));

  // content_scripts entry without matches: dropped, not fatal.
  const csNoMatches = await makeXpi(
    {
      manifest_version: 2, name: "CS", version: "1.0",
      background: { scripts: ["bg.js"] },
      content_scripts: [{ js: ["c.js"] }, { matches: ["https://example.com/*"], js: ["c.js"] }],
    },
    { "bg.js": "", "c.js": "" },
  );
  const r2 = await convertXpi(csNoMatches, { ...zipOpts, shimSource: SHIM });
  const m2 = JSON.parse(dec((await readZip(r2.bytes, { inflate: nodeInflate })).find((e) => e.name === "manifest.json").data));
  assert.equal(m2.content_scripts.length, 1);
  assert.ok(r2.warnings.some((w) => w.includes("content_scripts[0]")));
});

test("converter: HTML pages in subdirs and odd manifest spellings get a resolving shim src (attacker F2)", async () => {
  async function popupSrc(popupField, entryName) {
    const bytes = await makeXpi(
      {
        manifest_version: 2, name: "Subdir", version: "1.0",
        background: { scripts: ["bg.js"] },
        browser_action: { default_popup: popupField },
      },
      { "bg.js": "", [entryName]: "<html><head><title>p</title></head><body>x</body></html>" },
    );
    const result = await convertXpi(bytes, { ...zipOpts, shimSource: SHIM });
    const entries = await readZip(result.bytes, { inflate: nodeInflate });
    return dec(entries.find((e) => e.name === entryName).data);
  }
  // Subdirectory page: src must climb to the root shim.
  assert.ok((await popupSrc("pages/popup.html", "pages/popup.html")).includes('<script src="../lws-ladybird-compat.js"></script>'));
  // Root page with odd spellings: normalized match, root-relative src.
  for (const spelling of ["./popup.html", "/popup.html", "pages/../popup.html"]) {
    const html = await popupSrc(spelling, "popup.html");
    assert.ok(html.includes('<script src="lws-ladybird-compat.js"></script>'), spelling);
  }
});

test("converter: non-UTF8 HTML page is skipped with a warning, not fatal (attacker F10a)", async () => {
  const latin1 = new Uint8Array([0x3c, 0x68, 0x74, 0x6d, 0x6c, 0x3e, 0xe9, 0x3c, 0x2f, 0x68, 0x74, 0x6d, 0x6c, 0x3e]);
  const bytes = await makeXpi(
    {
      manifest_version: 2, name: "Latin1", version: "1.0",
      background: { scripts: ["bg.js"] },
      browser_action: { default_popup: "popup.html" },
    },
    { "bg.js": "", "popup.html": latin1 },
  );
  const result = await convertXpi(bytes, { ...zipOpts, shimSource: SHIM });
  assert.ok(result.warnings.some((w) => w.includes("non-UTF-8") && w.includes("popup.html")));
  const entries = await readZip(result.bytes, { inflate: nodeInflate });
  assert.deepEqual(entries.find((e) => e.name === "popup.html").data, latin1);
});

test("converter: empty background.scripts is refused (attacker F10b)", async () => {
  const bytes = await makeXpi(
    { manifest_version: 2, name: "Empty BG", version: "1.0", background: { scripts: [] } },
    { "bg.js": "" },
  );
  await assert.rejects(convertXpi(bytes, { ...zipOpts, shimSource: SHIM }), /no page or scripts/);
});

test("converter: HTML injection for background.page lands before other scripts", async () => {
  const bytes = await makeXpi(
    {
      manifest_version: 2,
      name: "Page BG",
      version: "1.0",
      background: { page: "bg.html" },
    },
    {
      "bg.html": '<html><head></head><body><script src="bg.js"></script></body></html>',
      "bg.js": "",
    },
  );
  const result = await convertXpi(bytes, { ...zipOpts, shimSource: SHIM });
  const entries = await readZip(result.bytes, { inflate: nodeInflate });
  const html = dec(entries.find((e) => e.name === "bg.html").data);
  assert.ok(html.indexOf("lws-ladybird-compat.js") < html.indexOf('src="bg.js"'));
});
