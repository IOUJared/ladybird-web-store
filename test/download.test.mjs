import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";

import {
  fetchVerifiedXpiBytes,
  saveVerifiedBytesAsDownload,
} from "../extension/src/lib/download.js";
import { validateDownloadUrl } from "../extension/src/lib/amo-url.js";

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const digestHex = async (bytes) => sha256(bytes);
const FILE_URL = "https://addons.mozilla.org/firefox/downloads/file/123/test-1.0.xpi";

function fakeResponse({ url = FILE_URL, chunks = [], status = 200 } = {}) {
  const state = { reads: 0, cancelled: false };
  const reader = {
    async read() {
      state.reads += 1;
      const value = chunks.shift();
      return value === undefined ? { done: true, value: undefined } : { done: false, value };
    },
    async cancel() { state.cancelled = true; },
    releaseLock() {},
  };
  return {
    state,
    ok: status >= 200 && status < 300,
    status,
    url,
    headers: { get: () => null },
    body: { getReader: () => reader },
  };
}

const deps = (overrides = {}) => ({
  maxBytes: 1024 * 1024,
  validateUrl: validateDownloadUrl,
  digestHex,
  ...overrides,
});

test("download: verified fetch returns bytes+hash for exact size/hash", async () => {
  const bytes = new TextEncoder().encode("fake-xpi-bytes");
  const response = fakeResponse({ chunks: [bytes.subarray(0, 4), bytes.subarray(4)] });
  const result = await fetchVerifiedXpiBytes(deps({
    url: FILE_URL,
    expectedSize: bytes.length,
    expectedHash: `sha256:${sha256(bytes)}`,
    fetchFn: async () => response,
  }));
  assert.deepEqual(result.bytes, bytes);
  assert.equal(result.hash, sha256(bytes));
  assert.equal(result.finalUrl, FILE_URL);
});

test("download: final URL off the allowlist is rejected BEFORE reading the body", async () => {
  const response = fakeResponse({ url: "https://evil.example/x.xpi", chunks: [new Uint8Array(10)] });
  await assert.rejects(
    fetchVerifiedXpiBytes(deps({ url: FILE_URL, fetchFn: async () => response })),
    (e) => e.code === "bad-redirect",
  );
  assert.equal(response.state.reads, 0);
});

test("download: size cap aborts mid-stream instead of buffering everything (attacker F8)", async () => {
  const response = fakeResponse({
    chunks: [new Uint8Array(6), new Uint8Array(6), new Uint8Array(5000)],
  });
  await assert.rejects(
    fetchVerifiedXpiBytes(deps({ url: FILE_URL, maxBytes: 10, fetchFn: async () => response })),
    (e) => e.code === "too-large",
  );
  // Aborted after the second chunk pushed the total over the cap;
  // the 5000-byte chunk was never read.
  assert.equal(response.state.reads, 2);
  assert.equal(response.state.cancelled, true);
});

test("download: hash and size mismatches are rejected", async () => {
  const bytes = new TextEncoder().encode("abc");
  await assert.rejects(
    fetchVerifiedXpiBytes(deps({
      url: FILE_URL, expectedSize: 3, expectedHash: `sha256:${"0".repeat(64)}`,
      fetchFn: async () => fakeResponse({ chunks: [bytes] }),
    })),
    (e) => e.code === "hash-mismatch",
  );
  await assert.rejects(
    fetchVerifiedXpiBytes(deps({
      url: FILE_URL, expectedSize: 99, expectedHash: `sha256:${sha256(bytes)}`,
      fetchFn: async () => fakeResponse({ chunks: [bytes] }),
    })),
    (e) => e.code === "size-mismatch",
  );
});

function fakeTimers() {
  const timers = [];
  return {
    timers,
    setTimeoutFn: (cb, ms) => { timers.push({ cb, ms }); return timers.length; },
    clearTimeoutFn: () => {},
    fireAll() { for (const t of timers.splice(0)) t.cb(); },
  };
}

test("download: blob URL revoked only after onChanged reports complete", async () => {
  const events = [];
  let listener = null;
  let removed = false;
  const timers = fakeTimers();
  const promise = saveVerifiedBytesAsDownload({
    bytes: new Uint8Array([1, 2, 3]),
    filename: "ladybird-web-store-test-1.0.xpi",
    downloadFn: async (opts) => { events.push(`download:${opts.url}`); return 42; },
    addChangedListener: (fn) => { listener = fn; return () => { removed = true; }; },
    createObjectURL: (bytes) => { events.push(`create:${bytes.length}`); return "blob:fake/42"; },
    revokeObjectURL: (url) => { events.push(`revoke:${url}`); },
    setTimeoutFn: timers.setTimeoutFn,
    clearTimeoutFn: timers.clearTimeoutFn,
    timeoutMs: 60000,
  });
  // Let downloadFn resolve and the id become known.
  await new Promise((r) => setImmediate(r));
  listener({ id: 99, state: "complete" }); // wrong id: ignored
  listener({ id: 42, state: "in_progress" }); // non-terminal: ignored
  assert.ok(!events.some((e) => e.startsWith("revoke:")), "must not revoke before completion");
  listener({ id: 42, state: "complete" });
  const result = await promise;
  assert.deepEqual(result, {
    downloadId: 42,
    filename: "ladybird-web-store-test-1.0.xpi",
    requestedFilename: "ladybird-web-store-test-1.0.xpi",
    completion: "complete",
  });
  assert.ok(events.includes("revoke:blob:fake/42"));
  assert.equal(removed, true);
});

test("download: Firefox-style onChanged DELTA {state:{current}} completes (e2e regression)", async () => {
  let listener = null;
  const timers = fakeTimers();
  const promise = saveVerifiedBytesAsDownload({
    bytes: new Uint8Array([5]),
    filename: "x.xpi",
    downloadFn: async () => 11,
    addChangedListener: (fn) => { listener = fn; return () => {}; },
    createObjectURL: () => "blob:fake/11",
    revokeObjectURL: () => {},
    setTimeoutFn: timers.setTimeoutFn,
    clearTimeoutFn: timers.clearTimeoutFn,
    timeoutMs: 60000,
  });
  await new Promise((r) => setImmediate(r));
  listener({ id: 11, state: { previous: "in_progress", current: "complete" } });
  const result = await promise;
  assert.equal(result.completion, "complete");
});

test("download: conflictAction uniquify + actual filename read back via search (round-4, parallel ~/Downloads)", async () => {
  let listener = null;
  let seenOpts = null;
  const timers = fakeTimers();
  const promise = saveVerifiedBytesAsDownload({
    bytes: new Uint8Array([1]),
    filename: "ladybird-web-store-test-1.0.xpi",
    downloadFn: async (opts) => { seenOpts = opts; return 5; },
    addChangedListener: (fn) => { listener = fn; return () => {}; },
    createObjectURL: () => "blob:fake/5",
    revokeObjectURL: () => {},
    // Ladybird uniquified because the plain name was taken; search
    // reports the full path of the file that actually landed.
    searchFn: async (id) => [{ id, filename: "/home/tester/Downloads/ladybird-web-store-test-1.0 (1).xpi" }],
    setTimeoutFn: timers.setTimeoutFn,
    clearTimeoutFn: timers.clearTimeoutFn,
    timeoutMs: 60000,
  });
  await new Promise((r) => setImmediate(r));
  assert.equal(seenOpts.conflictAction, "uniquify");
  assert.equal(seenOpts.filename, "ladybird-web-store-test-1.0.xpi");
  assert.equal(seenOpts.saveAs, false);
  listener({ id: 5, state: "complete" });
  const result = await promise;
  assert.equal(result.filename, "ladybird-web-store-test-1.0 (1).xpi");
  assert.equal(result.requestedFilename, "ladybird-web-store-test-1.0.xpi");
  assert.equal(result.completion, "complete");
});

test("download: timeout fallback revokes and resolves", async () => {
  let listener = null;
  let revoked = false;
  const timers = fakeTimers();
  const promise = saveVerifiedBytesAsDownload({
    bytes: new Uint8Array([9]),
    filename: "x.xpi",
    downloadFn: async () => 7,
    addChangedListener: (fn) => { listener = fn; return () => {}; },
    createObjectURL: () => "blob:fake/7",
    revokeObjectURL: () => { revoked = true; },
    setTimeoutFn: timers.setTimeoutFn,
    clearTimeoutFn: timers.clearTimeoutFn,
    timeoutMs: 5,
  });
  await new Promise((r) => setImmediate(r));
  assert.equal(revoked, false);
  timers.fireAll();
  const result = await promise;
  assert.equal(result.completion, "timeout");
  assert.equal(revoked, true);
  assert.equal(typeof listener, "function");
});

test("download: onProgress reports bytes received against the expected size", async () => {
  const bytes = new TextEncoder().encode("0123456789abcdef");
  const seen = [];
  const result = await fetchVerifiedXpiBytes(deps({
    url: FILE_URL,
    expectedSize: bytes.length,
    expectedHash: `sha256:${sha256(bytes)}`,
    fetchFn: async () => fakeResponse({ chunks: [bytes.subarray(0, 5), bytes.subarray(5, 11), bytes.subarray(11)] }),
    onProgress: (received, total) => seen.push([received, total]),
  }));
  assert.deepEqual(result.bytes, bytes);
  assert.deepEqual(seen, [[5, 16], [11, 16], [16, 16]]);
});

test("download: a throwing onProgress never breaks the download", async () => {
  const bytes = new TextEncoder().encode("abc");
  const result = await fetchVerifiedXpiBytes(deps({
    url: FILE_URL,
    expectedSize: bytes.length,
    expectedHash: `sha256:${sha256(bytes)}`,
    fetchFn: async () => fakeResponse({ chunks: [bytes] }),
    onProgress: () => { throw new Error("listener bug"); },
  }));
  assert.deepEqual(result.bytes, bytes);
});
