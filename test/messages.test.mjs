import assert from "node:assert/strict";
import { test } from "node:test";

import { validateMessage } from "../extension/src/lib/messages.js";

test("messages: valid messages normalize", () => {
  assert.deepEqual(validateMessage({ type: "getAddonState", identifier: "ublock-origin", locale: "de" }), {
    ok: true, type: "getAddonState", payload: { identifier: "ublock-origin", locale: "de" },
  });
  assert.deepEqual(validateMessage({ type: "installAddon", identifier: "ublock-origin" }), {
    ok: true, type: "installAddon", payload: { identifier: "ublock-origin", locale: null, converted: false },
  });
  assert.equal(validateMessage({ type: "installAddon", identifier: "x", converted: true }).payload.converted, true);
  assert.deepEqual(validateMessage({ type: "listInstalled" }), { ok: true, type: "listInstalled", payload: {} });
  assert.equal(validateMessage({ type: "analyzeAddon", identifier: "uBlock0@raymondhill.net" }).ok, true);
});

test("messages: hostile shapes are rejected without throwing", () => {
  const hostile = [
    null, undefined, 42, "getAddonState", [], ["getAddonState"],
    {}, { type: 42 }, { type: "unknownType" },
    { type: "getAddonState" }, // missing identifier
    { type: "getAddonState", identifier: "../../etc/passwd" },
    { type: "getAddonState", identifier: "x", locale: "en-US; rm -rf" },
    { type: "getAddonState", identifier: "x", evil: true },
    { type: "installAddon", identifier: "x", converted: "yes" },
    { type: "installAddon", identifier: "x", converted: 1 },
    { type: "listInstalled", identifier: "x" },
    { type: "getAddonState", identifier: "x".repeat(400) },
    { type: "lwsE2eReport", slug: "x", state: "rendered" }, // e2e type is not a release message
  ];
  for (const message of hostile) {
    const result = validateMessage(message);
    assert.equal(result.ok, false, JSON.stringify(message));
    assert.equal(typeof result.error, "string");
  }
});

test("messages: extra fields smuggled beside valid ones are rejected", () => {
  assert.equal(
    validateMessage({ type: "getAddonState", identifier: "x", manaul: true }).ok,
    false,
  );
  assert.equal(
    validateMessage({ type: "installAddon", identifier: "x", url: "https://evil.example/x.xpi" }).ok,
    false,
  );
});

test("messages: updateAddons takes a bounded, de-duplicated list of add-on ids", () => {
  assert.deepEqual(validateMessage({ type: "updateAddons", ids: ["uBlock0@raymondhill.net", "{446900e4-71c2-419f-a6a7-df9c091e268b}", "uBlock0@raymondhill.net"] }), {
    ok: true, type: "updateAddons", payload: { ids: ["uBlock0@raymondhill.net", "{446900e4-71c2-419f-a6a7-df9c091e268b}"] },
  });
  const hostile = [
    { type: "updateAddons" },
    { type: "updateAddons", ids: [] },
    { type: "updateAddons", ids: "uBlock0@raymondhill.net" },
    { type: "updateAddons", ids: [42] },
    { type: "updateAddons", ids: ["../../etc/passwd"] },
    { type: "updateAddons", ids: Array.from({ length: 101 }, (_, i) => `a${i}@example.com`) },
    { type: "updateAddons", ids: ["a@example.com"], identifier: "x" },
  ];
  for (const message of hostile) {
    const result = validateMessage(message);
    assert.equal(result.ok, false, JSON.stringify(message).slice(0, 80));
  }
});

test("messages: checkUpdates takes no fields", () => {
  assert.deepEqual(validateMessage({ type: "checkUpdates" }), { ok: true, type: "checkUpdates", payload: {} });
  assert.equal(validateMessage({ type: "checkUpdates", force: true }).ok, false);
});
