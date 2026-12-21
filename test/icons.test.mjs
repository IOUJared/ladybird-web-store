import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { inflateSync } from "node:zlib";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const extDir = join(root, "extension");

function decodePng(path) {
  const png = readFileSync(path);
  assert.deepEqual([...png.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10], path);
  let pos = 8;
  let width = null;
  let height = null;
  const idat = [];
  while (pos + 8 <= png.length) {
    const len = png.readUInt32BE(pos);
    const type = png.subarray(pos + 4, pos + 8).toString("ascii");
    const data = png.subarray(pos + 8, pos + 8 + len);
    if (type === "IHDR") {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
    }
    if (type === "IDAT") idat.push(data);
    pos += 12 + len;
    if (type === "IEND") break;
  }
  // zlib (RFC 1950) inflate must succeed — round-1 attacker F6
  // shipped raw-deflate IDAT, which only this check catches (`file`
  // alone reports a plausible PNG).
  const raw = inflateSync(Buffer.concat(idat));
  return { width, height, rawLength: raw.length };
}

test("icons: source-tree PNGs exist, match the manifest, and zlib-decode (attacker F6)", () => {
  const manifest = JSON.parse(readFileSync(join(extDir, "manifest.json"), "utf8"));
  const expected = { "48": 48, "128": 128 };
  for (const [size, px] of Object.entries(expected)) {
    const rel = manifest.icons[size];
    assert.ok(rel, `manifest icons[${size}]`);
    const path = join(extDir, rel);
    assert.ok(existsSync(path), `source tree must carry ${rel} (directly loadable)`);
    const decoded = decodePng(path);
    assert.equal(decoded.width, px);
    assert.equal(decoded.height, px);
    assert.equal(decoded.rawLength, px * (px * 4 + 1));
  }
  // browser_action icons resolve in the source tree too.
  for (const rel of Object.values(manifest.browser_action.default_icon)) {
    assert.ok(existsSync(join(extDir, rel)), rel);
  }
});

test("manifest: download-host permissions match the code allowlist", () => {
  const manifest = JSON.parse(readFileSync(join(extDir, "manifest.json"), "utf8"));
  for (const perm of ["https://addons.mozilla.org/*", "https://addons.cdn.mozilla.net/*"]) {
    assert.ok(manifest.permissions.includes(perm), perm);
  }
});
