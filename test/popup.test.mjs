import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const popupSource = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), "../extension/src/popup/popup.js"),
  "utf8",
).replace(/\/\/ LWS-E2E-BEGIN[\s\S]*?\/\/ LWS-E2E-END\n?/, "");

class FakeEl {
  constructor(tag) {
    this.tagName = tag;
    this.children = [];
    this._text = "";
    this.className = "";
    this.hidden = false;
    this.href = "";
    this.target = "";
    this.rel = "";
    this.listeners = {};
    this.style = {};
    this.src = "";
    this.alt = "";
    this.removed = false;
  }
  remove() { this.removed = true; this.parent?.children.splice(this.parent.children.indexOf(this), 1); }
  set textContent(value) {
    this._text = String(value);
    if (value === "") this.children = [];
  }
  get textContent() {
    return this._text + this.children.map((c) => c.textContent).join("");
  }
  append(...nodes) {
    for (const n of nodes) {
      if (typeof n === "string") this.children.push({ textContent: n });
      else { n.parent = this; this.children.push(n); }
    }
  }
  addEventListener(type, fn) { this.listeners[type] = fn; }
}

function loadPopup(sendMessage, { tabsCreate = async () => ({}), clipboard = [], closed = [] } = {}) {
  const byId = {
    list: new FakeEl("ul"),
    summary: new FakeEl("p"),
    "check-updates": new FakeEl("button"),
    "update-all": new FakeEl("button"),
    "manage-extensions": new FakeEl("button"),
  };
  const document = {
    createElement: (tag) => new FakeEl(tag),
    getElementById: (id) => byId[id] ?? null,
  };
  const sandbox = {
    console,
    document,
    Date,
    navigator: { clipboard: { writeText: async (text) => { clipboard.push(text); } } },
    browser: { runtime: { sendMessage }, tabs: { create: tabsCreate } },
    close: () => closed.push(true),
  };
  vm.createContext(sandbox);
  vm.runInContext(popupSource, sandbox);
  return byId;
}

const tick = async () => {
  for (let i = 0; i < 10; i += 1) await new Promise((r) => setImmediate(r));
};
const settle = async () => { await tick(); await tick(); await tick(); };

function findAll(el, className, out = []) {
  if (typeof el?.className === "string" && el.className.split(" ").includes(className)) out.push(el);
  for (const child of el?.children ?? []) findAll(child, className, out);
  return out;
}
const items = (byId) => findAll(byId.list, "lws-item");
const click = async (el) => { await el.listeners.click({ currentTarget: el }); await settle(); };

const UBLOCK_OLD = {
  id: "uBlock0@raymondhill.net", name: "uBlock Origin", version: "1.60.0",
  enabled: true, updateAvailable: true, latestVersion: "1.78.0",
  amoUrl: "https://addons.mozilla.org/en-US/firefox/addon/ublock-origin/",
};
const DARK_OLD = {
  id: "addon@darkreader.org", name: "Dark Reader", version: "4.9.0",
  enabled: true, updateAvailable: true, latestVersion: "4.9.99",
  amoUrl: "https://addons.mozilla.org/en-US/firefox/addon/darkreader/",
};
const CURRENT = {
  id: "other@example.com", name: "Other", version: "2.0",
  enabled: false, updateAvailable: false, latestVersion: "2.0", amoUrl: null,
};

// A fake background: listInstalled is local and instant; checkUpdates is
// the AMO round-trip. `stale` says whether the popup should check by itself.
function fakeBackground({ installed, stale = false, checkedAt = Date.now(), afterCheck = null, updateResponse = {} }) {
  const sent = [];
  let current = installed;
  let at = checkedAt;
  const sendMessage = async (message) => {
    sent.push(JSON.parse(JSON.stringify(message)));
    if (message.type === "listInstalled") return { ok: true, installed: current, checkedAt: at, stale };
    if (message.type === "checkUpdates") {
      if (afterCheck) current = afterCheck;
      at = Date.now();
      stale = false;
      return { ok: true, installed: current, checkedAt: at, stale: false };
    }
    if (message.type === "updateAddons") {
      const res = typeof updateResponse === "function" ? updateResponse(message) : updateResponse;
      if (res.after) current = res.after;
      return res;
    }
    return { ok: false, error: { message: "unexpected" } };
  };
  return { sent, sendMessage, types: () => sent.map((m) => m.type) };
}

test("popup: draws the local list at once and only checks AMO when the cache is stale", async () => {
  const fresh = fakeBackground({ installed: [UBLOCK_OLD, CURRENT] });
  const byId = loadPopup(fresh.sendMessage);
  await settle();
  assert.deepEqual(fresh.types(), ["listInstalled"], "a fresh cache needs no AMO check on open");
  assert.equal(items(byId).length, 2);
  assert.match(items(byId)[0].textContent, /uBlock Origin/);
  assert.match(items(byId)[0].textContent, /1\.60\.0 → 1\.78\.0/);
  assert.match(items(byId)[1].textContent, /disabled/);

  const stale = fakeBackground({ installed: [CURRENT], stale: true, checkedAt: null, afterCheck: [CURRENT] });
  const byId2 = loadPopup(stale.sendMessage);
  await settle();
  assert.deepEqual(stale.types(), ["listInstalled", "checkUpdates"]);
  assert.match(byId2.summary.textContent, /up to date/i);
});

test("popup: summarises available updates; Update all keeps its space when there are none", async () => {
  const bg = fakeBackground({ installed: [UBLOCK_OLD, DARK_OLD, CURRENT] });
  const byId = loadPopup(bg.sendMessage);
  await settle();
  assert.match(byId.summary.textContent, /2 updates available/);
  assert.equal(byId["update-all"].hidden, false);
  assert.equal(byId["update-all"].textContent, "Update all");
  assert.equal(findAll(byId.list, "lws-update-btn").length, 2, "one Update button per out-of-date add-on");

  const none = fakeBackground({ installed: [CURRENT] });
  const byId2 = loadPopup(none.sendMessage);
  await settle();
  assert.equal(byId2["update-all"].hidden, true);
});

test("popup: Check for updates forces an AMO check and re-enables itself", async () => {
  const bg = fakeBackground({ installed: [UBLOCK_OLD], afterCheck: [{ ...UBLOCK_OLD, version: "1.78.0", updateAvailable: false }] });
  const byId = loadPopup(bg.sendMessage);
  await settle();
  await click(byId["check-updates"]);
  assert.deepEqual(bg.types(), ["listInstalled", "checkUpdates"]);
  assert.match(byId.summary.textContent, /up to date/i);
  assert.equal(byId["check-updates"].disabled, false);
});

test("popup: Update on one add-on sends only its id and shows the result in its row", async () => {
  const bg = fakeBackground({
    installed: [UBLOCK_OLD, DARK_OLD],
    updateResponse: {
      ok: true, method: "patched-install",
      results: [{ id: UBLOCK_OLD.id, status: "updated", fromVersion: "1.60.0", version: "1.78.0" }],
      after: [{ ...UBLOCK_OLD, version: "1.78.0", updateAvailable: false }, DARK_OLD],
    },
  });
  const byId = loadPopup(bg.sendMessage);
  await settle();
  await click(findAll(byId.list, "lws-update-btn")[0]);
  assert.deepEqual(bg.sent.find((m) => m.type === "updateAddons"), { type: "updateAddons", ids: [UBLOCK_OLD.id] });
  assert.match(items(byId)[0].textContent, /Updated to v1\.78\.0/);
  assert.match(byId.summary.textContent, /1 update available/);
});

test("popup: Update all sends every out-of-date id; stock saves explain the last step", async () => {
  const bg = fakeBackground({
    installed: [UBLOCK_OLD, DARK_OLD, CURRENT],
    updateResponse: {
      ok: true, method: "downloaded",
      results: [
        { id: UBLOCK_OLD.id, status: "saved", version: "1.78.0", filename: "ladybird-web-store-ublock-origin-1.78.0.xpi" },
        { id: DARK_OLD.id, status: "failed", code: "hash-mismatch", message: "Download failed: the package hash did not match AMO's record. Nothing was installed." },
      ],
    },
  });
  const byId = loadPopup(bg.sendMessage);
  await settle();
  await click(byId["update-all"]);
  assert.deepEqual(bg.sent.find((m) => m.type === "updateAddons"), { type: "updateAddons", ids: [UBLOCK_OLD.id, DARK_OLD.id] });
  const ublock = items(byId).find((c) => c.textContent.includes("uBlock Origin")).textContent;
  assert.match(ublock, /ladybird-web-store-ublock-origin-1\.78\.0\.xpi/);
  assert.match(byId.summary.textContent, /Install from file/);
  const dark = items(byId).find((c) => c.textContent.includes("Dark Reader")).textContent;
  assert.match(dark, /hash did not match/);
});

test("popup: a background refusal is shown and the buttons come back", async () => {
  const bg = fakeBackground({
    installed: [UBLOCK_OLD],
    updateResponse: { ok: false, error: { code: "update-in-progress", message: "An update is already running." } },
  });
  const byId = loadPopup(bg.sendMessage);
  await settle();
  await click(byId["update-all"]);
  assert.match(byId.summary.textContent, /already running/);
  assert.equal(byId["update-all"].disabled, false);
  assert.equal(byId["check-updates"].disabled, false);
});

test("popup: empty and error states render inside the list area", async () => {
  const empty = loadPopup(async (m) => (m.type === "listInstalled" ? { ok: true, installed: [], checkedAt: Date.now(), stale: false } : { ok: true, installed: [] }));
  await settle();
  assert.match(empty.list.textContent, /No other extensions are installed/);
  assert.equal(items(empty).length, 0);

  const failing = loadPopup(async () => ({ ok: false, error: { message: "boom" } }));
  await settle();
  assert.match(failing.list.textContent, /boom/);
});

test("popup: remote names are rendered as text, never markup", async () => {
  const bg = fakeBackground({ installed: [{ ...CURRENT, name: "<img src=x onerror=alert(1)>" }] });
  const byId = loadPopup(bg.sendMessage);
  await settle();
  assert.match(items(byId)[0].textContent, /<img src=x/);
});

test("popup: shows the add-on's own icon, falls back to AMO's, then to the letter", async () => {
  const bg = fakeBackground({
    installed: [
      { ...CURRENT, id: "a@x", name: "Alpha", iconUrl: "moz-extension://a/icon.png", amoIconUrl: "https://addons.mozilla.org/user-media/addon_icons/1/1-64.png" },
      { ...CURRENT, id: "b@x", name: "Beta", iconUrl: null, amoIconUrl: null },
    ],
  });
  const byId = loadPopup(bg.sendMessage);
  await settle();
  const [alpha, beta] = items(byId);
  const img = findAll(alpha, "lws-icon")[0];
  assert.ok(img, "an <img> for an add-on with an icon");
  assert.equal(img.tagName, "img");
  assert.equal(img.src, "moz-extension://a/icon.png");
  assert.equal(img.alt, "");
  assert.match(findAll(alpha, "lws-avatar")[0].textContent, /A/, "the letter stays underneath");
  img.listeners.error();
  assert.equal(img.src, "https://addons.mozilla.org/user-media/addon_icons/1/1-64.png", "first failure tries AMO's icon");
  img.listeners.error();
  assert.equal(img.removed, true, "second failure leaves just the letter");
  assert.equal(findAll(beta, "lws-icon").length, 0, "no icon URLs: letter only");
});

test("popup: AMO's icon is used directly when Ladybird gives none", async () => {
  const bg = fakeBackground({
    installed: [{ ...CURRENT, iconUrl: null, amoIconUrl: "https://addons.mozilla.org/user-media/addon_icons/1/1-64.png" }],
  });
  const byId = loadPopup(bg.sendMessage);
  await settle();
  const img = findAll(items(byId)[0], "lws-icon")[0];
  assert.equal(img.src, "https://addons.mozilla.org/user-media/addon_icons/1/1-64.png");
  img.listeners.error();
  assert.equal(img.removed, true);
});

test("popup: Manage extensions opens about:extensions in a new tab and closes the popup", async () => {
  const opened = [];
  const clipboard = [];
  const closed = [];
  const bg = fakeBackground({ installed: [CURRENT] });
  const byId = loadPopup(bg.sendMessage, { tabsCreate: async (props) => { opened.push(JSON.parse(JSON.stringify(props))); return { id: 5 }; }, clipboard, closed });
  await settle();
  assert.equal(byId["manage-extensions"].textContent, "", "label comes from the HTML");
  await click(byId["manage-extensions"]);
  assert.deepEqual(opened, [{ url: "about:extensions" }]);
  assert.equal(closed.length, 1);
  assert.deepEqual(clipboard, [], "nothing to paste when the tab opened");
});

test("popup: on a Ladybird that refuses about:extensions, the address is copied instead", async () => {
  const clipboard = [];
  const closed = [];
  const bg = fakeBackground({ installed: [CURRENT] });
  const byId = loadPopup(bg.sendMessage, {
    tabsCreate: async () => { throw new Error("The extension may not open about:extensions"); },
    clipboard, closed,
  });
  await settle();
  await click(byId["manage-extensions"]);
  assert.deepEqual(clipboard, ["about:extensions"]);
  assert.equal(closed.length, 0);
  assert.match(byId["manage-extensions"].textContent, /Copied/);
});
