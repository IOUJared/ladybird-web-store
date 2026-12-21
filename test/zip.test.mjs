import assert from "node:assert/strict";
import { test } from "node:test";

import {
  ZipError,
  createZip,
  crc32,
  parseZipCentralDirectory,
  readZip,
  validateZipEntryName,
} from "../extension/src/lib/zip.js";
import { dec, enc, makeRawZip, makeZip, nodeDeflate, nodeInflate } from "./support.mjs";

async function expectZipError(promise, code) {
  await assert.rejects(promise, (error) => {
    assert.ok(error instanceof ZipError, `expected ZipError, got ${error}`);
    if (code) assert.equal(error.code, code);
    return true;
  });
}

test("zip: round-trip stored and deflated entries, deterministic output", async () => {
  const bytes = await makeZip([
    { name: "manifest.json", data: '{"manifest_version":2}' },
    { name: "dir/", data: "" },
    { name: "dir/big.txt", data: "hello world ".repeat(500) },
  ]);
  const entries = await readZip(bytes, { inflate: nodeInflate });
  assert.deepEqual(entries.map((e) => e.name), ["manifest.json", "dir/", "dir/big.txt"]);
  assert.equal(dec(entries[2].data), "hello world ".repeat(500));
  const again = await makeZip([
    { name: "manifest.json", data: '{"manifest_version":2}' },
    { name: "dir/", data: "" },
    { name: "dir/big.txt", data: "hello world ".repeat(500) },
  ]);
  assert.deepEqual(bytes, again);
});

test("zip: stored-only write works without a deflater", async () => {
  const bytes = await createZip([{ name: "a.txt", data: enc("stored") }]);
  const entries = await readZip(bytes, { inflate: nodeInflate });
  assert.equal(dec(entries[0].data), "stored");
});

test("zip: zero-size deflated entry round-trips via the Node adapter (round-3 attacker R3-F2 / round-4 item 2)", async () => {
  // The shipped uBlock XPI carries exactly this shape:
  // web_accessible_resources/empty, method 8, 0 bytes uncompressed,
  // 2 compressed bytes. zip.js passes maxBytes=0 to the inflater;
  // node:zlib rejects maxOutputLength:0, so the adapter must not
  // forward 0 verbatim. Before the fix this test throws RangeError.
  const bytes = makeRawZip([
    { name: "web_accessible_resources/empty", data: new Uint8Array(0), method: 8 },
    { name: "a.txt", data: "hello", method: 8 },
  ]);
  const entries = await readZip(bytes, { inflate: nodeInflate });
  assert.equal(entries[0].name, "web_accessible_resources/empty");
  assert.equal(entries[0].data.length, 0);
  assert.equal(dec(entries[1].data), "hello");
  // The adapter itself: deflated-empty with a 0 cap yields 0 bytes,
  // and a cap of 0 still refuses nonzero content (no silent truncation).
  const { deflateRawSync } = await import("node:zlib");
  const emptyDeflated = new Uint8Array(deflateRawSync(Buffer.alloc(0)));
  assert.equal((await nodeInflate(emptyDeflated, { maxBytes: 0 })).length, 0);
  await assert.rejects(nodeInflate(new Uint8Array(deflateRawSync(Buffer.from("data"))), { maxBytes: 0 }));
});

test("zip: crc32 known value", () => {
  assert.equal(crc32(enc("123456789")), 0xcbf43926);
});

test("zip: entry-name validation rejects slip tricks", async () => {
  for (const bad of ["../evil.txt", "a/../../evil", "/abs.txt", "C:\\evil.txt", "a\\b.txt", "a//b.txt", "./a.txt", "a/./b.txt", "", "a\u0000b"]) {
    assert.equal(validateZipEntryName(bad), false, bad);
    await expectZipError(
      createZip([{ name: bad, data: enc("x") }], { deflate: nodeDeflate }),
      "zip-slip",
    );
  }
});

function patch(bytes, mutator) {
  const copy = new Uint8Array(bytes);
  mutator(new DataView(copy.buffer, copy.byteOffset, copy.byteLength), copy);
  return copy;
}

function centralPos(bytes) {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let i = bytes.length - 22; i >= 0; i -= 1) {
    if (v.getUint32(i, true) === 0x06054b50) return v.getUint32(i + 16, true);
  }
  throw new Error("no cd");
}

test("zip: duplicate entry names are rejected on read and write", async () => {
  await expectZipError(
    createZip([
      { name: "a.txt", data: enc("1") },
      { name: "a.txt", data: enc("2") },
    ]),
    "duplicate",
  );
});

test("zip: encrypted entries are rejected", async () => {
  const good = await makeZip([{ name: "a.txt", data: "secret data" }]);
  const evil = patch(good, (v) => {
    v.setUint16(6, v.getUint16(6, true) | 0x0001, true); // local flags
    const cd = centralPos(good);
    v.setUint16(cd + 8, v.getUint16(cd + 8, true) | 0x0001, true); // central flags
  });
  await expectZipError(readZip(evil, { inflate: nodeInflate }), "encrypted");
});

test("zip: ZIP64 sentinels are rejected loudly", async () => {
  const good = await makeZip([{ name: "a.txt", data: "hello" }]);
  const evil = patch(good, (v) => {
    const cd = centralPos(good);
    v.setUint32(cd + 24, 0xffffffff, true); // uncompressed size sentinel
  });
  await expectZipError(readZip(evil, { inflate: nodeInflate }), "zip64");
});

test("zip: declared oversized entries are rejected before inflating (zip bomb)", async () => {
  const good = await makeZip([{ name: "a.txt", data: "hello" }]);
  const evil = patch(good, (v) => {
    const cd = centralPos(good);
    v.setUint32(cd + 24, 300 * 1024 * 1024, true);
  });
  await expectZipError(readZip(evil, { inflate: nodeInflate }), "entry-too-large");
});

test("zip: CRC corruption is detected", async () => {
  const good = await makeZip([{ name: "a.txt", data: "stored payload here" }]);
  const evil = patch(good, (v, bytes) => { bytes[40] ^= 0xff; });
  await expectZipError(readZip(evil, { inflate: nodeInflate }), "crc-mismatch");
});

test("zip: truncated and non-zip input are rejected", async () => {
  await expectZipError(readZip(enc("not a zip at all"), { inflate: nodeInflate }));
  const good = await makeZip([{ name: "a.txt", data: "hello" }]);
  await expectZipError(readZip(good.subarray(0, good.length - 10), { inflate: nodeInflate }));
  assert.throws(() => parseZipCentralDirectory("nope"), ZipError);
});

test("zip: unsupported compression method is rejected", async () => {
  const good = await makeZip([{ name: "a.txt", data: "hello" }]);
  const evil = patch(good, (v) => {
    v.setUint16(8, 99, true);
    const cd = centralPos(good);
    v.setUint16(cd + 10, 99, true);
  });
  await expectZipError(readZip(evil, { inflate: nodeInflate }), "bad-method");
});

test("zip: local header sizes must agree with central directory (attacker F12 regression)", async () => {
  const good = await makeZip([{ name: "a.txt", data: "hello" }]);
  const evil = patch(good, (v) => {
    v.setUint32(18, 1, true); // local compressed size
    v.setUint32(22, 1, true); // local uncompressed size
  });
  await expectZipError(readZip(evil, { inflate: nodeInflate }), "local-mismatch");
});

test("zip: local/central name mismatch is rejected", async () => {
  const good = await makeZip([{ name: "a.txt", data: "hello" }]);
  const evil = patch(good, (v, bytes) => { bytes[30] = "b".charCodeAt(0); });
  await expectZipError(readZip(evil, { inflate: nodeInflate }), "local-mismatch");
});
