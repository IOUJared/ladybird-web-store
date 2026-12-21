// Regenerate extension/src/lib/ladybird-api-support.js from
// docs/research/ladybird-api-support.json. Run after updating the
// research table; test/api-support.test.mjs fails if they drift.
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const research = JSON.parse(
  readFileSync(join(root, "docs/research/ladybird-api-support.json"), "utf8"),
);
const data = {
  namespaces: research.namespaces,
  permissions: research.permissions,
  manifestKeys: research.manifestKeys,
  addonTypes: research.addonTypes,
};
const out =
  "// Generated from docs/research/ladybird-api-support.json (Ladybird 2026.51.1 probe, R1).\n" +
  "// Do not edit by hand; regenerate with scripts/generate-api-support.mjs\n" +
  `export const LADYBIRD_API_SUPPORT = ${JSON.stringify(data)};\n`;
// Nested key order follows the research file, which is deterministic
// for a given source file; tests compare parsed values, not text.
writeFileSync(join(root, "extension/src/lib/ladybird-api-support.js"), out);
console.log(`wrote ladybird-api-support.js (${out.length} bytes)`);
