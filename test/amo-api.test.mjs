import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import {
  gateAddon,
  parseApiAddon,
  pickLocalized,
} from "../extension/src/lib/amo-api.js";

const fixtures = join(dirname(fileURLToPath(import.meta.url)), "fixtures/amo");
const load = (name) => JSON.parse(readFileSync(join(fixtures, name), "utf8"));

test("amo-api: uBlock fixture maps to a gated-installable addon", () => {
  const addon = parseApiAddon(load("api-addon-ublock-origin.json"), { locale: "en-US" });
  assert.equal(addon.id, 607454);
  assert.equal(addon.slug, "ublock-origin");
  assert.equal(addon.guid, "uBlock0@raymondhill.net");
  assert.equal(addon.type, "extension");
  assert.equal(addon.name, "uBlock Origin");
  assert.equal(addon.currentVersion.version, "1.78.0");
  assert.equal(addon.currentVersion.compatibilityFirefox.min, "128.0");
  assert.match(addon.currentVersion.file.hash, /^sha256:[0-9a-f]{64}$/);
  assert.equal(addon.currentVersion.file.size, 4637675);
  assert.deepEqual(gateAddon(addon), { installable: true, reason: null });
});

test("amo-api: by-guid fixture is identical", () => {
  const a = parseApiAddon(load("api-addon-ublock-origin.json"));
  const b = parseApiAddon(load("api-addon-by-guid.json"));
  assert.equal(a.guid, b.guid);
  assert.equal(a.currentVersion.file.url, b.currentVersion.file.url);
});

test("amo-api: theme fixture is gated out as not supported", () => {
  const addon = parseApiAddon(load("api-addon-theme.json"));
  assert.equal(addon.type, "statictheme");
  const gate = gateAddon(addon);
  assert.equal(gate.installable, false);
  assert.match(gate.reason, /themes/i);
});

test("amo-api: Android-only (no firefox compatibility) is gated out", () => {
  const json = load("api-addon-ublock-origin.json");
  json.current_version.compatibility = { android: { min: "56.0", max: "*" } };
  const gate = gateAddon(parseApiAddon(json));
  assert.equal(gate.installable, false);
  assert.match(gate.reason, /not available for Firefox/);
});

test("amo-api: disabled add-ons are gated out", () => {
  const json = load("api-addon-ublock-origin.json");
  json.is_disabled = true;
  assert.equal(gateAddon(parseApiAddon(json)).installable, false);
});

test("amo-api: locale picking falls back deterministically", () => {
  const name = { ar: "Arabic", de: "Deutscher Name", "en-US": "English Name" };
  assert.equal(pickLocalized(name, "de"), "Deutscher Name");
  assert.equal(pickLocalized(name, "fr-FR"), "English Name");
  assert.equal(pickLocalized(name, "de-AT"), "Deutscher Name"); // language prefix
  assert.equal(pickLocalized({ zz: "Only" }, "de"), "Only");
  assert.equal(pickLocalized("plain", "de"), "plain");
  assert.equal(pickLocalized(null, "de"), null);
  assert.equal(pickLocalized({ de: 42 }, "de"), null);
});

test("amo-api: hostile fields are rejected, prototype pollution is inert", () => {
  const base = load("api-addon-ublock-origin.json");

  const evilUrl = structuredClone(base);
  evilUrl.current_version.file.url = "https://evil.example/x.xpi";
  assert.throws(() => parseApiAddon(evilUrl), /allowed download hosts/);

  const badHash = structuredClone(base);
  badHash.current_version.file.hash = "md5:deadbeef";
  assert.throws(() => parseApiAddon(badHash), /hash is malformed/);

  const huge = structuredClone(base);
  huge.current_version.file.size = 999_999_999_999;
  assert.throws(() => parseApiAddon(huge), /exceeds the limit/);

  const badId = structuredClone(base);
  badId.id = "607454; DROP";
  assert.throws(() => parseApiAddon(badId));

  const polluted = JSON.parse('{"__proto__":{"polluted":true},"en-US":"Safe"}');
  assert.equal(pickLocalized(polluted, "en-US"), "Safe");
  assert.equal({}.polluted, undefined);

  assert.throws(() => parseApiAddon(null));
  assert.throws(() => parseApiAddon([1, 2, 3]));
  assert.throws(() => parseApiAddon(load("api-404.json")));
});

test("amo-api: iconUrl prefers the 64 px AMO icon and drops anything off AMO", () => {
  const base = load("api-addon-ublock-origin.json");
  const icon64 = "https://addons.mozilla.org/user-media/addon_icons/607/607454-64.png?modified=1";
  const withIcons = { ...base, icon_url: "https://addons.mozilla.org/user-media/addon_icons/607/607454-32.png", icons: { 32: "https://addons.mozilla.org/user-media/addon_icons/607/607454-32.png", 64: icon64 } };
  assert.equal(parseApiAddon(withIcons, { locale: "en-US" }).iconUrl, icon64);
  const onlyIconUrl = { ...base, icons: undefined, icon_url: icon64 };
  assert.equal(parseApiAddon(onlyIconUrl, { locale: "en-US" }).iconUrl, icon64);
  const hostile = { ...base, icons: { 64: "https://evil.example/x.png" }, icon_url: "javascript:alert(1)" };
  assert.equal(parseApiAddon(hostile, { locale: "en-US" }).iconUrl, null);
});
