// Background handler tests with a fake browser.* (round-2 must-fix #6).
// Loads the REAL built release bundle in a vm context with fake
// runtime/management/downloads/fetch/crypto, then drives the actual
// onMessage router: stock + patched installs, converted re-gate,
// hash-mismatch and sender failures.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

import { readZip } from "../extension/src/lib/zip.js";
import { dec, makeXpi, nodeInflate } from "./support.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
execFileSync(process.execPath, ["scripts/build.mjs"], { cwd: root, stdio: "pipe" });
const bundleText = readFileSync(join(root, "dist/extension/src/background/background.bundle.js"), "utf8");

const SELF_ID = "{7c9e2a41-5b3d-4e8f-a216-9d04c7b51e63}";
const FILE_URL = "https://addons.mozilla.org/firefox/downloads/file/123/test-1.0.0.xpi";
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

const worksManifest = {
  manifest_version: 2, name: "Works", version: "1.0.0",
  permissions: ["storage"], background: { scripts: ["bg.js"] },
  browser_specific_settings: { gecko: { id: "test@example.com" } },
};
const partialManifest = {
  ...worksManifest,
  name: "Partial",
  permissions: ["storage", "identity"],
};

function addonJsonFor(bytes, { hashOverride = null, type = "extension" } = {}) {
  return {
    id: 607454, slug: "test-addon", guid: "test@example.com", type,
    status: "public", is_disabled: false, default_locale: "en-US",
    name: { "en-US": "Test Addon" },
    icon_url: "https://addons.mozilla.org/user-media/addon_icons/607/607454-64.png?modified=1",
    current_version: {
      version: "1.0.0",
      compatibility: { firefox: { min: "1.0", max: "*" } },
      file: {
        id: 123, url: FILE_URL,
        hash: `sha256:${hashOverride ?? sha256(bytes)}`,
        size: bytes.length,
      },
    },
  };
}

function chunkReader(bytes, chunkSize = 13) {
  let pos = 0;
  return {
    async read() {
      if (pos >= bytes.length) return { done: true, value: undefined };
      const value = bytes.subarray(pos, pos + chunkSize);
      pos += chunkSize;
      return { done: false, value };
    },
    async cancel() {},
    releaseLock() {},
  };
}

function loadBackground({ bytes, patched = false, patchedError = null, hashOverride = null, type = "extension", uniquifyDownloads = false, installed = [], patchedGate = null, installPolicy = undefined }) {
  const addonJson = addonJsonFor(bytes, { hashOverride, type });
  const records = {
    downloads: [], patched: [], blobs: [], events: [],
    messageListeners: [], connectListeners: [], changedListeners: new Set(),
    fileFetches: 0, apiFetches: 0,
  };
  let nextDownloadId = 0;

  class TrackedURL extends URL {
    static createObjectURL(blob) {
      records.blobs.push(blob);
      records.events.push("create-blob-url");
      return `blob:test/${records.blobs.length}`;
    }
    static revokeObjectURL(url) {
      records.events.push(`revoke:${url}`);
    }
  }

  const browser = {
    runtime: {
      id: SELF_ID,
      onMessage: { addListener: (fn) => records.messageListeners.push(fn) },
      onConnect: { addListener: (fn) => records.connectListeners.push(fn) },
      getURL: (p) => `moz-extension://test-uuid/${p}`,
    },
    management: {
      getSelf: async () => ({ id: SELF_ID, version: "0.1.0" }),
      getAll: async () => structuredClone(installed),
      ...(installPolicy === undefined ? {} : { getInstallPolicy: async () => structuredClone(installPolicy) }),
      ...(patched
        ? { install: async (arg) => { records.patched.push(arg); if (patchedGate) await patchedGate; if (patchedError) throw new Error(patchedError); return "test@example.com"; } }
        : {}),
    },
    downloads: {
      download: async (options) => {
        records.downloads.push(options);
        const id = ++nextDownloadId;
        setTimeout(() => {
          records.events.push(`changed-complete:${id}`);
          for (const fn of [...records.changedListeners]) fn({ id, state: "complete" });
        }, 0);
        return id;
      },
      onChanged: {
        addListener: (fn) => records.changedListeners.add(fn),
        removeListener: (fn) => records.changedListeners.delete(fn),
      },
      // Mirror Ladybird: search reports the full path of the file
      // that actually landed (uniquified when uniquifyDownloads).
      search: async ({ id }) => {
        const requested = records.downloads[id - 1]?.filename ?? "x.xpi";
        const actual = uniquifyDownloads ? requested.replace(/\.xpi$/, " (1).xpi") : requested;
        return [{ id, filename: `/home/tester/Downloads/${actual}` }];
      },
    },
    tabs: { create: async () => ({}) },
  };

  const fetch = async (url) => {
    if (String(url).includes("/api/v5/addons/addon/")) {
      records.apiFetches += 1;
      return {
        ok: true, status: 200, url: String(url),
        headers: { get: () => null },
        json: async () => structuredClone(addonJson),
      };
    }
    if (String(url) === FILE_URL) {
      records.fileFetches += 1;
      return {
        ok: true, status: 200, url: FILE_URL,
        headers: { get: (n) => (String(n).toLowerCase() === "content-length" ? String(bytes.length) : null) },
        body: { getReader: () => chunkReader(bytes) },
        arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length),
      };
    }
    throw new Error(`unexpected fetch: ${url}`);
  };

  const sandbox = {
    console: { log: () => {}, error: () => {}, warn: () => {} },
    browser,
    fetch,
    setTimeout, clearTimeout, setInterval, clearInterval,
    crypto: globalThis.crypto,
    Blob: globalThis.Blob,
    URL: TrackedURL,
    AbortController: globalThis.AbortController,
    TextEncoder: globalThis.TextEncoder,
    TextDecoder: globalThis.TextDecoder,
    CompressionStream: globalThis.CompressionStream,
    DecompressionStream: globalThis.DecompressionStream,
    Response: globalThis.Response,
  };
  vm.createContext(sandbox);
  vm.runInContext(bundleText, sandbox, { filename: "background.js" });
  assert.equal(records.messageListeners.length, 1, "router listener registered synchronously");

  const contentSender = {
    id: SELF_ID,
    url: "https://addons.mozilla.org/en-US/firefox/addon/test-addon/",
  };
  const popupSender = {
    id: SELF_ID,
    url: "moz-extension://test-uuid/src/popup/popup.html",
  };
  function call(message, sender) {
    // Build the message inside the vm realm: validateMessage checks
    // the prototype chain, which is realm-specific.
    const inRealm = vm.runInContext(`JSON.parse(${JSON.stringify(JSON.stringify(message))})`, sandbox);
    return new Promise((resolve) => {
      records.messageListeners[0](inRealm, sender, resolve);
    });
  }
  // A runtime.connect port as Ladybird gives it to onConnect: the page's
  // messages arrive through onMessage, the background's are recorded.
  function connect(name, sender, message) {
    const posted = [];
    const messageListeners = [];
    let disconnected = false;
    const port = vm.runInContext("({})", sandbox);
    Object.assign(port, {
      name,
      sender,
      postMessage: (m) => posted.push(JSON.parse(JSON.stringify(m))),
      disconnect: () => { disconnected = true; },
      onMessage: { addListener: (fn) => messageListeners.push(fn) },
      onDisconnect: { addListener: () => {} },
    });
    for (const fn of records.connectListeners) fn(port);
    if (message !== undefined) {
      const inRealm = vm.runInContext(`JSON.parse(${JSON.stringify(JSON.stringify(message))})`, sandbox);
      for (const fn of messageListeners) fn(inRealm, port);
    }
    const done = async () => {
      for (let i = 0; i < 200 && !posted.some((m) => m.kind === "result"); i++) {
        await new Promise((r) => setTimeout(r, 5));
      }
      return { posted, disconnected };
    };
    return { posted, done, listening: () => messageListeners.length > 0 };
  }
  return { records, call, connect, contentSender, popupSender, addonJson };
}

test("background: sender checks fail closed on id mismatch (must-fix #2 / attacker F7)", async () => {
  const bytes = await makeXpi(worksManifest, { "bg.js": "" });
  const { call, contentSender } = loadBackground({ bytes });
  const evilPopup = { id: "evil-ext", url: "moz-extension://evil-ext/src/popup/popup.html" };
  assert.equal((await call({ type: "listInstalled" }, evilPopup)).error.code, "forbidden-sender");
  assert.equal((await call({ type: "listInstalled" }, { url: "moz-extension://x/src/popup/popup.html" })).error.code, "forbidden-sender");
  const evilContent = { id: "evil-ext", url: contentSender.url };
  const res = await call({ type: "installAddon", identifier: "test-addon" }, evilContent);
  assert.equal(res.error.code, "forbidden-sender");
});

test("background: getAddonState reports installable from the AMO record", async () => {
  const bytes = await makeXpi(worksManifest, { "bg.js": "" });
  const { call, contentSender } = loadBackground({ bytes });
  const res = await call({ type: "getAddonState", identifier: "test-addon", locale: "en-US" }, contentSender);
  assert.equal(res.ok, true);
  assert.equal(res.addon.installable, true);
  assert.equal(res.addon.state, "not-installed");
  assert.equal(res.addon.fileSize, bytes.length, "content needs file.size for the 15 MB auto-analyze gate");
});

test("background: stock signed install saves VERIFIED BYTES as a blob, revokes after completion (must-fix #1)", async () => {
  const bytes = await makeXpi(worksManifest, { "bg.js": "browser.storage.local.get('k');" });
  const { records, call, contentSender } = loadBackground({ bytes });
  const res = await call(
    { type: "installAddon", identifier: "test-addon", locale: "en-US", converted: false },
    contentSender,
  );
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(res.method, "downloaded");
  assert.equal(res.filename, "ladybird-web-store-test-addon-1.0.0.xpi");
  assert.equal(res.sha256, sha256(bytes));
  assert.equal(records.downloads.length, 1);
  const opts = records.downloads[0];
  assert.ok(opts.url.startsWith("blob:"), `must save verified bytes, not the file URL: ${opts.url}`);
  assert.equal(opts.filename, res.filename);
  const saved = new Uint8Array(await records.blobs[0].arrayBuffer());
  assert.deepEqual(saved, bytes);
  const changedAt = records.events.indexOf("changed-complete:1");
  const revokeAt = records.events.findIndex((e) => e.startsWith("revoke:"));
  assert.ok(changedAt >= 0 && revokeAt > changedAt, `revoke must follow completion: ${records.events.join(",")}`);
});

test("background: patched path uses management.install with url+hash, no download", async () => {
  const bytes = await makeXpi(worksManifest, { "bg.js": "" });
  const { records, call, contentSender } = loadBackground({ bytes, patched: true });
  const res = await call({ type: "installAddon", identifier: "test-addon" }, contentSender);
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(res.method, "patched-install");
  assert.deepEqual(JSON.parse(JSON.stringify(records.patched)), [{ url: FILE_URL, hash: `sha256:${sha256(bytes)}` }]);
  assert.equal(records.downloads.length, 0);
});

test("background: patched user-cancel maps to a distinct message (judge 1 / attacker F2)", async () => {
  const bytes = await makeXpi(worksManifest, { "bg.js": "" });
  const { call, contentSender } = loadBackground({ bytes, patched: true, patchedError: "The user cancelled the installation" });
  const res = await call({ type: "installAddon", identifier: "test-addon" }, contentSender);
  assert.equal(res.ok, false);
  assert.equal(res.error.code, "install-cancelled");
  assert.match(res.error.message, /cancelled in Ladybird's prompt/i);
  // Lead round-4 decision: user-cancel IS retryable (the user may
  // change their mind and click again).
  assert.equal(res.error.retryable, true);
});

test("background: patched hash mismatch is not flattened to a generic error (attacker F2)", async () => {
  const bytes = await makeXpi(worksManifest, { "bg.js": "" });
  const { call, contentSender } = loadBackground({ bytes, patched: true, patchedError: "The hash of the downloaded package does not match the expected hash" });
  const res = await call({ type: "installAddon", identifier: "test-addon" }, contentSender);
  assert.equal(res.error.code, "hash-mismatch");
  assert.match(res.error.message, /hash did not match/);
});

test("background: patched unknown rejection keeps its message (attacker F2)", async () => {
  const bytes = await makeXpi(worksManifest, { "bg.js": "" });
  const { call, contentSender } = loadBackground({ bytes, patched: true, patchedError: "Another copy of Ladybird is using this profile." });
  const res = await call({ type: "installAddon", identifier: "test-addon" }, contentSender);
  assert.equal(res.error.code, "profile-busy");
  assert.match(res.error.message, /another copy/);
  assert.equal(res.error.retryable, true);
});

test("background: hash mismatch aborts before any download", async () => {
  const bytes = await makeXpi(worksManifest, { "bg.js": "" });
  const { records, call, contentSender } = loadBackground({ bytes, hashOverride: "0".repeat(64) });
  const res = await call({ type: "installAddon", identifier: "test-addon" }, contentSender);
  assert.equal(res.ok, false);
  assert.equal(res.error.code, "hash-mismatch");
  assert.equal(records.downloads.length, 0);
});

test("background: converted install is re-gated — refused for a working signed add-on", async () => {
  const bytes = await makeXpi(worksManifest, { "bg.js": "" });
  const { records, call, contentSender } = loadBackground({ bytes });
  const res = await call(
    { type: "installAddon", identifier: "test-addon", converted: true },
    contentSender,
  );
  assert.equal(res.ok, false, JSON.stringify(res));
  assert.equal(res.error.code, "no-conversion-needed");
  assert.equal(records.downloads.length, 0);
});

test("background: converted install proceeds for a partial add-on and strips signatures", async () => {
  const bytes = await makeXpi(partialManifest, {
    "bg.js": "browser.identity.getRedirectURL();",
    "META-INF/mozilla.sf": "fake sig",
  });
  const { records, call, contentSender } = loadBackground({ bytes });
  const res = await call(
    { type: "installAddon", identifier: "test-addon", converted: true },
    contentSender,
  );
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(res.method, "downloaded-converted");
  assert.equal(records.downloads.length, 1);
  assert.ok(records.downloads[0].url.startsWith("blob:"));
  const convertedBytes = new Uint8Array(await records.blobs[0].arrayBuffer());
  const entries = await readZip(convertedBytes, { inflate: nodeInflate });
  const names = entries.map((e) => e.name);
  assert.ok(!names.some((n) => n.startsWith("META-INF/")), names.join(","));
  const manifest = JSON.parse(dec(entries.find((e) => e.name === "manifest.json").data));
  assert.equal(manifest.background.scripts[0], "lws-ladybird-compat.js");
});

test("background: repeated analyzeAddon reuses the analysis cache (round-4 item 3)", async () => {
  const bytes = await makeXpi(partialManifest, { "bg.js": "browser.identity.getRedirectURL();" });
  const { records, call, contentSender } = loadBackground({ bytes });
  const first = await call({ type: "analyzeAddon", identifier: "test-addon", locale: "en-US" }, contentSender);
  assert.equal(first.ok, true, JSON.stringify(first));
  assert.equal(records.fileFetches, 1);
  const second = await call({ type: "analyzeAddon", identifier: "test-addon", locale: "en-US" }, contentSender);
  assert.equal(second.ok, true, JSON.stringify(second));
  assert.equal(second.report.verdict, first.report.verdict);
  assert.equal(records.fileFetches, 1, "second analysis must not re-download the XPI (cache key slug@version)");
});

test("background: stock install names the actual uniquified file, never overwrites (round-4)", async () => {
  const bytes = await makeXpi(worksManifest, { "bg.js": "" });
  const { records, call, contentSender } = loadBackground({ bytes, uniquifyDownloads: true });
  const res = await call(
    { type: "installAddon", identifier: "test-addon", locale: "en-US", converted: false },
    contentSender,
  );
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(records.downloads.length, 1);
  assert.equal(records.downloads[0].filename, "ladybird-web-store-test-addon-1.0.0.xpi", "requested name");
  assert.equal(records.downloads[0].conflictAction, "uniquify");
  assert.equal(res.filename, "ladybird-web-store-test-addon-1.0.0 (1).xpi", "response names the file that actually landed");
});

test("background: theme add-ons are gated out before any download", async () => {
  const bytes = await makeXpi(worksManifest, { "bg.js": "" });
  const { records, call, contentSender } = loadBackground({ bytes, type: "statictheme" });
  const state = await call({ type: "getAddonState", identifier: "test-addon" }, contentSender);
  assert.equal(state.addon.installable, false);
  const res = await call({ type: "installAddon", identifier: "test-addon" }, contentSender);
  assert.equal(res.error.code, "unsupported");
  assert.equal(records.downloads.length, 0);
});

// --- popup updates -------------------------------------------------------
const OLD_TEST_ADDON = { id: "test@example.com", name: "Test Addon", version: "0.9.0", enabled: true };

test("background: updateAddons on patched Ladybird hands the newer AMO file to management.install", async () => {
  const bytes = await makeXpi(worksManifest, { "bg.js": "" });
  const { records, call, popupSender } = loadBackground({ bytes, patched: true, installed: [OLD_TEST_ADDON] });
  const res = await call({ type: "updateAddons", ids: ["test@example.com"] }, popupSender);
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(res.method, "patched-install");
  assert.deepEqual(JSON.parse(JSON.stringify(res.results)), [
    { id: "test@example.com", status: "updated", fromVersion: "0.9.0", version: "1.0.0" },
  ]);
  assert.deepEqual(JSON.parse(JSON.stringify(records.patched)), [{ url: FILE_URL, hash: `sha256:${sha256(bytes)}` }]);
  assert.equal(records.downloads.length, 0);
});

test("background: updateAddons on stock Ladybird saves the verified newer file", async () => {
  const bytes = await makeXpi(worksManifest, { "bg.js": "" });
  const { records, call, popupSender } = loadBackground({ bytes, installed: [OLD_TEST_ADDON] });
  const res = await call({ type: "updateAddons", ids: ["test@example.com"] }, popupSender);
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(res.method, "downloaded");
  assert.equal(res.results[0].status, "saved");
  assert.equal(res.results[0].filename, "ladybird-web-store-test-addon-1.0.0.xpi");
  assert.equal(records.downloads.length, 1);
  assert.ok(records.downloads[0].url.startsWith("blob:"));
  assert.deepEqual(new Uint8Array(await records.blobs[0].arrayBuffer()), bytes);
});

test("background: updateAddons skips current, missing and mismatched add-ons without installing", async () => {
  const bytes = await makeXpi(worksManifest, { "bg.js": "" });
  const { records, call, popupSender } = loadBackground({
    bytes, patched: true,
    installed: [
      { ...OLD_TEST_ADDON, version: "1.0.0" },
      // AMO answers this lookup with test@example.com's record: never
      // install a different add-on's package over it.
      { id: "other@example.com", name: "Other", version: "0.1.0", enabled: true },
    ],
  });
  const res = await call({ type: "updateAddons", ids: ["test@example.com", "other@example.com", "absent@example.com"] }, popupSender);
  assert.equal(res.ok, true, JSON.stringify(res));
  const byId = Object.fromEntries(res.results.map((r) => [r.id, r.status]));
  assert.deepEqual(byId, { "test@example.com": "up-to-date", "other@example.com": "skipped", "absent@example.com": "skipped" });
  assert.equal(records.patched.length, 0);
  assert.equal(records.downloads.length, 0);
});

test("background: updateAddons reports a cancelled prompt per add-on", async () => {
  const bytes = await makeXpi(worksManifest, { "bg.js": "" });
  const { call, popupSender } = loadBackground({ bytes, patched: true, patchedError: "The user cancelled the installation", installed: [OLD_TEST_ADDON] });
  const res = await call({ type: "updateAddons", ids: ["test@example.com"] }, popupSender);
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(res.results[0].status, "failed");
  assert.equal(res.results[0].code, "install-cancelled");
  assert.match(res.results[0].message, /cancelled/i);
});

test("background: updateAddons is popup-only and runs one batch at a time", async () => {
  const bytes = await makeXpi(worksManifest, { "bg.js": "" });
  let release;
  const patchedGate = new Promise((r) => { release = r; });
  const { records, call, contentSender, popupSender } = loadBackground({ bytes, patched: true, installed: [OLD_TEST_ADDON], patchedGate });
  assert.equal((await call({ type: "updateAddons", ids: ["test@example.com"] }, contentSender)).error.code, "forbidden-sender");
  const first = call({ type: "updateAddons", ids: ["test@example.com"] }, popupSender);
  const second = await call({ type: "updateAddons", ids: ["test@example.com"] }, popupSender);
  assert.equal(second.ok, false);
  assert.equal(second.error.code, "update-in-progress");
  release();
  assert.equal((await first).results[0].status, "updated");
  assert.equal(records.patched.length, 1);
  const third = await call({ type: "updateAddons", ids: ["test@example.com"] }, popupSender);
  assert.equal(third.ok, true, "the lock is released after a batch");
});

// --- fast popup: local list first, cached AMO check ----------------------
test("background: listInstalled answers from Ladybird alone, with no AMO request", async () => {
  const bytes = await makeXpi(worksManifest, { "bg.js": "" });
  const { records, call, popupSender } = loadBackground({ bytes, installed: [OLD_TEST_ADDON] });
  const res = await call({ type: "listInstalled" }, popupSender);
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(records.apiFetches, 0, "opening the popup must not wait on AMO");
  assert.equal(res.checkedAt, null);
  assert.equal(res.stale, true, "never checked, so the popup should start a check");
  assert.equal(res.installed[0].version, "0.9.0");
  assert.equal(res.installed[0].updateAvailable, false);
});

test("background: checkUpdates looks up AMO once and later lists reuse the result", async () => {
  const bytes = await makeXpi(worksManifest, { "bg.js": "" });
  const { records, call, popupSender } = loadBackground({ bytes, installed: [OLD_TEST_ADDON] });
  const checked = await call({ type: "checkUpdates" }, popupSender);
  assert.equal(checked.ok, true, JSON.stringify(checked));
  assert.equal(records.apiFetches, 1);
  assert.equal(typeof checked.checkedAt, "number");
  assert.equal(checked.stale, false);
  assert.equal(checked.installed[0].updateAvailable, true);
  assert.equal(checked.installed[0].latestVersion, "1.0.0");

  const listed = await call({ type: "listInstalled" }, popupSender);
  assert.equal(records.apiFetches, 1, "a list after a check is served from the cache");
  assert.equal(listed.stale, false);
  assert.equal(listed.installed[0].updateAvailable, true);
  assert.equal(listed.installed[0].amoUrl, checked.installed[0].amoUrl);
});

test("background: checkUpdates is popup-only and shares one in-flight check", async () => {
  const bytes = await makeXpi(worksManifest, { "bg.js": "" });
  const { records, call, contentSender, popupSender } = loadBackground({ bytes, installed: [OLD_TEST_ADDON] });
  assert.equal((await call({ type: "checkUpdates" }, contentSender)).error.code, "forbidden-sender");
  const [a, b] = await Promise.all([
    call({ type: "checkUpdates" }, popupSender),
    call({ type: "checkUpdates" }, popupSender),
  ]);
  assert.equal(a.ok && b.ok, true);
  assert.equal(records.apiFetches, 1, "two popups checking at once trigger one lookup");
});

test("background: rows carry a safe Ladybird icon at once and AMO's icon after a check", async () => {
  const bytes = await makeXpi(worksManifest, { "bg.js": "" });
  const { call, popupSender } = loadBackground({
    bytes,
    installed: [
      {
        ...OLD_TEST_ADDON,
        icons: [
          { size: 16, url: "moz-extension://abc/i16.png" },
          { size: 48, url: "moz-extension://abc/i48.png" },
          { size: 128, url: "moz-extension://abc/i128.png" },
        ],
      },
      { id: "evil@example.com", name: "Evil", version: "1.0", enabled: true, icons: [{ size: 48, url: "javascript:alert(1)" }] },
      { id: "remote@example.com", name: "Remote", version: "1.0", enabled: true, icons: [{ size: 48, url: "https://tracker.example/i.png" }] },
    ],
  });
  const listed = await call({ type: "listInstalled" }, popupSender);
  const byId = Object.fromEntries(listed.installed.map((e) => [e.id, e]));
  assert.equal(byId["test@example.com"].iconUrl, "moz-extension://abc/i48.png", "smallest icon that is sharp at 2x");
  assert.equal(byId["test@example.com"].amoIconUrl, null, "no AMO icon before a check");
  assert.equal(byId["evil@example.com"].iconUrl, null);
  assert.equal(byId["remote@example.com"].iconUrl, null, "only the add-on's own moz-extension files");

  const checked = await call({ type: "checkUpdates" }, popupSender);
  const test1 = checked.installed.find((e) => e.id === "test@example.com");
  assert.equal(test1.amoIconUrl, "https://addons.mozilla.org/user-media/addon_icons/607/607454-64.png?modified=1");
  const evil = checked.installed.find((e) => e.id === "evil@example.com");
  assert.equal(evil.amoIconUrl, null, "AMO answered with another add-on's record, so no icon from it");
});

// --- one-click converted installs (patched Ladybird) ----------------------
const partialFiles = () => makeXpi(partialManifest, {
  "bg.js": "browser.identity.getRedirectURL();",
  "META-INF/mozilla.sf": "fake sig",
});

test("background: analyzeAddon says whether Ladybird allows unsigned installs", async () => {
  const bytes = await partialFiles();
  for (const [installPolicy, expected] of [[{ allowUnsigned: true }, true], [{ allowUnsigned: false }, false], [undefined, false]]) {
    const { call, contentSender } = loadBackground({ bytes, patched: true, installPolicy });
    const res = await call({ type: "analyzeAddon", identifier: "test-addon" }, contentSender);
    assert.equal(res.ok, true, JSON.stringify(res));
    assert.equal(res.allowUnsigned, expected, JSON.stringify(installPolicy));
  }
});

test("background: converted install on patched Ladybird saves the package then installs that download", async () => {
  const bytes = await partialFiles();
  const { records, call, contentSender } = loadBackground({ bytes, patched: true, installPolicy: { allowUnsigned: true } });
  const res = await call({ type: "installAddon", identifier: "test-addon", converted: true }, contentSender);
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(res.method, "patched-install-converted");
  assert.equal(records.downloads.length, 1);
  assert.ok(records.downloads[0].url.startsWith("blob:"));
  assert.deepEqual(JSON.parse(JSON.stringify(records.patched)), [{ downloadId: 1 }]);
  assert.equal(res.filename, "ladybird-web-store-test-addon-1.0.0-converted.xpi");
});

test("background: converted install is refused before any download when unsigned installs are off", async () => {
  const bytes = await partialFiles();
  const { records, call, contentSender } = loadBackground({ bytes, patched: true, installPolicy: { allowUnsigned: false } });
  const res = await call({ type: "installAddon", identifier: "test-addon", converted: true }, contentSender);
  assert.equal(res.ok, false);
  assert.equal(res.error.code, "unsigned-not-allowed");
  assert.match(res.error.message, /Allow unsigned extensions/);
  assert.equal(records.fileFetches, 0);
  assert.equal(records.downloads.length, 0);
  assert.equal(records.patched.length, 0);
});

test("background: a cancelled prompt for a converted install is reported as cancelled", async () => {
  const bytes = await partialFiles();
  const { call, contentSender } = loadBackground({
    bytes, patched: true, installPolicy: { allowUnsigned: true }, patchedError: "The user cancelled the installation",
  });
  const res = await call({ type: "installAddon", identifier: "test-addon", converted: true }, contentSender);
  assert.equal(res.ok, false);
  assert.equal(res.error.code, "install-cancelled");
});

// --- analysis with progress over a port -----------------------------------
test("background: the lws-analyze port streams download progress, then the result", async () => {
  const bytes = await partialFiles();
  const { connect, contentSender } = loadBackground({ bytes });
  const port = connect("lws-analyze", contentSender, { type: "analyzeAddon", identifier: "test-addon" });
  const { posted, disconnected } = await port.done();
  const progress = posted.filter((m) => m.kind === "progress");
  assert.ok(progress.length >= 2, JSON.stringify(posted));
  const downloads = progress.filter((m) => m.phase === "download");
  assert.ok(downloads.length >= 1);
  assert.equal(downloads.at(-1).received, bytes.length);
  assert.equal(downloads.at(-1).total, bytes.length);
  assert.ok(progress.some((m) => m.phase === "analyze"), "analyze phase announced");
  const result = posted.find((m) => m.kind === "result");
  assert.equal(result.response.ok, true);
  assert.equal(result.response.report.verdict, "partial");
  assert.equal(disconnected, true);
});

test("background: the lws-analyze port refuses other senders and messages", async () => {
  const bytes = await partialFiles();
  const { connect, records, popupSender, contentSender } = loadBackground({ bytes });
  const fromPopup = await connect("lws-analyze", popupSender, { type: "analyzeAddon", identifier: "test-addon" }).done();
  assert.equal(fromPopup.posted.at(-1).response.error.code, "forbidden-sender");
  const evil = await connect("lws-analyze", { id: "evil", url: contentSender.url }, { type: "analyzeAddon", identifier: "test-addon" }).done();
  assert.equal(evil.posted.at(-1).response.error.code, "forbidden-sender");
  const wrongType = await connect("lws-analyze", contentSender, { type: "installAddon", identifier: "test-addon" }).done();
  assert.equal(wrongType.posted.at(-1).response.error.code, "invalid-message");
  assert.equal(records.fileFetches, 0, "nothing was downloaded");
  assert.equal(connect("other-port", contentSender).listening(), false, "other ports are left alone");
});
