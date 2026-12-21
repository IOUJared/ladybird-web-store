import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const shim = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), "../extension/src/compat/ladybird-compat.js"),
  "utf8",
);

function loadShim(globals) {
  const sandbox = { console, Promise, Error, Object, ...globals };
  vm.createContext(sandbox);
  vm.runInContext(shim, sandbox);
  return sandbox;
}

test("compat: existing members are never overwritten", () => {
  const query = () => "real";
  const sandbox = loadShim({
    browser: { tabs: { query } },
    chrome: { tabs: { query } },
  });
  assert.equal(sandbox.browser.tabs.query, query);
  // A pre-existing (even fake) identity namespace is left alone per-member.
  const keep = () => "kept";
  const s2 = loadShim({ browser: { identity: { getRedirectURL: keep } }, chrome: {} });
  assert.equal(s2.browser.identity.getRedirectURL, keep);
  assert.equal(typeof s2.browser.identity.launchWebAuthFlow, "function");
});

test("compat: unsupported functions reject with the spec error", async () => {
  const sandbox = loadShim({ browser: {}, chrome: {} });
  await assert.rejects(
    sandbox.browser.identity.launchWebAuthFlow({}),
    (e) => e instanceof Error && e.message === "identity.launchWebAuthFlow is not supported in Ladybird yet",
  );
  await assert.rejects(sandbox.browser.tabGroups.create({}), /tabGroups\.create is not supported/);
});

test("compat: chrome-style callbacks fire with lastError set, then restored", () => {
  const runtime = { lastError: null };
  const sandbox = loadShim({ browser: { runtime }, chrome: { runtime } });
  let seen = "not-called";
  let seenError = null;
  const ret = sandbox.chrome.downloads.pause(1, () => {
    seen = "called";
    seenError = runtime.lastError;
  });
  assert.equal(ret, undefined);
  assert.equal(seen, "called");
  assert.equal(seenError.message, "downloads.pause is not supported in Ladybird yet");
  assert.equal(runtime.lastError, null);
});

test("compat: on* members become no-op events", () => {
  const sandbox = loadShim({ browser: { bookmarks: { getTree: () => [] } }, chrome: {} });
  const ev = sandbox.browser.bookmarks.onCreated;
  assert.equal(ev.hasListener(() => {}), false);
  assert.equal(ev.hasListeners(), false);
  ev.addListener(() => {});
  ev.removeListener(() => {});
  assert.equal(typeof sandbox.browser.bookmarks.getTree, "function");
});

test("compat: chrome/browser aliasing only when one is missing", () => {
  const only = loadShim({ browser: { storage: { local: {} } } });
  assert.equal(only.chrome, only.browser);
  assert.equal(typeof only.chrome.identity.getRedirectURL, "function");

  const both = loadShim({ browser: {}, chrome: {} });
  assert.notEqual(both.browser, both.chrome);
  assert.equal(typeof both.browser.find.find, "function");
  assert.equal(typeof both.chrome.find.find, "function");
});

test("compat: frozen API objects do not break the shim or the host", () => {
  const frozen = Object.freeze({ tabs: Object.freeze({ query: () => 1 }) });
  const sandbox = loadShim({ browser: frozen, chrome: {} });
  // identity could not be added to the frozen browser object; no throw.
  assert.equal(sandbox.browser.tabs.query(), 1);
  assert.equal(typeof sandbox.chrome.identity.getRedirectURL, "function");
});

test("compat: nested unsupported members get soft stubs (attacker F13 regression)", async () => {
  const sandbox = loadShim({ browser: {}, chrome: {} });
  const elements = sandbox.browser.devtools.panels.elements;
  assert.equal(typeof elements, "object");
  assert.equal(typeof elements.createSidebarPane, "function");
  await assert.rejects(elements.createSidebarPane(), /elements\.createSidebarPane is not supported/);
  assert.equal(typeof elements.onSelectionChanged.addListener, "function");
  // Enum-kind member: frozen empty object, not a function.
  assert.equal(typeof sandbox.browser.tabGroups.Color, "object");
  assert.equal(Object.isFrozen(sandbox.browser.tabGroups.Color), true);
});

test("compat: chrome-callback lastError is observable on Ladybird's getter-only runtime (R3-F1 / round-4 item 1)", () => {
  // Faithful model of the installed Ladybird descriptor:
  // {get, enumerable:true, configurable:true}, NO setter, backed by
  // a closure variable that starts null (ExtensionAPI.js). A plain
  // assignment silently does nothing against this shape — which is
  // why the round-3 shim failed live in Ladybird while its
  // plain-writable fake passed here.
  function getterOnlyHolder(sharedGet) {
    const holder = {};
    Object.defineProperty(holder, "lastError", { get: sharedGet, enumerable: true, configurable: true });
    return holder;
  }
  function makeRoot() {
    let internal = null;
    const get = () => (internal === null ? undefined : internal);
    return {
      runtime: getterOnlyHolder(get),
      extension: getterOnlyHolder(get),
      get,
    };
  }
  const browserRoot = makeRoot();
  const chromeRoot = makeRoot();
  const sandbox = loadShim({
    browser: { runtime: browserRoot.runtime, extension: browserRoot.extension },
    chrome: { runtime: chromeRoot.runtime, extension: chromeRoot.extension },
  });
  // Sanity: assignment really does not stick against this fake, as
  // in Ladybird (strict mode throws; sloppy mode silently no-ops —
  // either way the value cannot be set this way).
  assert.throws(() => { browserRoot.runtime.lastError = new Error("must not stick"); }, TypeError);
  assert.equal(browserRoot.runtime.lastError, undefined);

  let seen = null;
  const ret = sandbox.chrome.identity.launchWebAuthFlow({}, () => {
    seen = {
      chromeRuntime: chromeRoot.runtime.lastError,
      browserRuntime: browserRoot.runtime.lastError,
      chromeExtension: chromeRoot.extension.lastError,
    };
  });
  assert.equal(ret, undefined);
  assert.equal(seen.chromeRuntime.message, "identity.launchWebAuthFlow is not supported in Ladybird yet");
  assert.equal(seen.browserRuntime.message, "identity.launchWebAuthFlow is not supported in Ladybird yet");
  assert.equal(seen.chromeExtension.message, "identity.launchWebAuthFlow is not supported in Ladybird yet");
  // Restored afterwards: the original getter (identity preserved)
  // is back and reads undefined again, on both roots.
  for (const root of [browserRoot, chromeRoot]) {
    assert.equal(root.runtime.lastError, undefined);
    const desc = Object.getOwnPropertyDescriptor(root.runtime, "lastError");
    assert.equal(desc.get, root.get);
    assert.equal(desc.set, undefined);
    assert.equal(desc.configurable, true);
  }
});

test("compat: lastError shadow is restored even when the caller's callback throws", () => {
  const runtime = {};
  const get = () => undefined;
  Object.defineProperty(runtime, "lastError", { get, enumerable: true, configurable: true });
  const sandbox = loadShim({ browser: { runtime }, chrome: { runtime } });
  sandbox.chrome.downloads.pause(1, () => { throw new Error("caller boom"); });
  assert.equal(runtime.lastError, undefined);
  assert.equal(Object.getOwnPropertyDescriptor(runtime, "lastError").get, get);
});

test("compat: double-install is a no-op", () => {
  const sandbox = loadShim({ browser: {}, chrome: {} });
  const before = sandbox.browser.identity.getRedirectURL;
  vm.runInContext(shim, sandbox);
  assert.equal(sandbox.browser.identity.getRedirectURL, before);
});
