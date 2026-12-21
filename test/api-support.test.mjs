import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { LADYBIRD_API_SUPPORT } from "../extension/src/lib/ladybird-api-support.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

test("api-support: bundled JS matches the research JSON (no drift)", () => {
  const research = JSON.parse(
    readFileSync(join(root, "docs/research/ladybird-api-support.json"), "utf8"),
  );
  assert.deepEqual(LADYBIRD_API_SUPPORT.namespaces, research.namespaces);
  assert.deepEqual(LADYBIRD_API_SUPPORT.permissions, research.permissions);
  assert.deepEqual(LADYBIRD_API_SUPPORT.manifestKeys, research.manifestKeys);
  assert.deepEqual(LADYBIRD_API_SUPPORT.addonTypes, research.addonTypes);
});

test("api-support: key research facts are present for the analyzer", () => {
  assert.equal(LADYBIRD_API_SUPPORT.namespaces.identity.status, "unsupported");
  assert.equal(LADYBIRD_API_SUPPORT.namespaces.tabs.members.captureVisibleTab, "unsupported");
  assert.equal(LADYBIRD_API_SUPPORT.namespaces.storage.status, "supported");
  assert.equal(LADYBIRD_API_SUPPORT.permissions.browsingData, "unsupported");
  assert.equal(LADYBIRD_API_SUPPORT.manifestKeys.theme, "unsupported");
});
