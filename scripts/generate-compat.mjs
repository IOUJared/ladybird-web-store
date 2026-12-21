// Generate the UNSUPPORTED map embedded in
// extension/src/compat/ladybird-compat.js from
// docs/research/ladybird-api-support.json, so member *kinds* come from
// the research table rather than ad-hoc name heuristics in the shim.
//
// Kind classification (from the table's naming conventions, checked
// against the probe appendix in ladybird-api-support.md):
//   - /^on[A-Z]/            -> "event"   (no-op event stub)
//   - /^[A-Z]/              -> "enum"    (empty enum object stub)
//   - otherwise             -> "function" (rejecting stub)
// Excluded, deliberately:
//   - pseudo-namespaces "events"/"types" (no browser.events object
//     exists in either Firefox or Ladybird; creating one would be wrong)
//   - devtools.inspectedWindow.tabId (a numeric property, not callable;
//     leaving it undefined matches an absent namespace member)
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const EXCLUDED_NAMESPACES = new Set(["events", "types"]);
const EXCLUDED_MEMBERS = new Set(["devtools.inspectedWindow.tabId"]);

export function buildCompatMap(research) {
  const map = {};
  for (const nsName of Object.keys(research.namespaces).sort()) {
    if (EXCLUDED_NAMESPACES.has(nsName)) continue;
    const ns = research.namespaces[nsName];
    const members = {};
    for (const member of Object.keys(ns.members ?? {}).sort()) {
      if (ns.members[member] !== "unsupported") continue;
      const full = `${nsName}.${member}`;
      if (EXCLUDED_MEMBERS.has(full)) continue;
      const leaf = member.split(".").pop();
      members[member] =
        /^on[A-Z]/.test(leaf) ? "event" : /^[A-Z]/.test(leaf) ? "enum" : "function";
    }
    if (Object.keys(members).length > 0) map[nsName] = members;
  }
  return map;
}

export function renderCompatFile(template, map) {
  const line = `  var UNSUPPORTED = ${JSON.stringify(map)};`;
  if (!/^ {2}var UNSUPPORTED = .*$/m.test(template)) {
    throw new Error("UNSUPPORTED line not found in compat shim template");
  }
  const replaced = template.replace(/^ {2}var UNSUPPORTED = .*$/m, line);
  return replaced;
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
  const root = join(dirname(fileURLToPath(import.meta.url)), "..");
  const research = JSON.parse(
    readFileSync(join(root, "docs/research/ladybird-api-support.json"), "utf8"),
  );
  const shimPath = join(root, "extension/src/compat/ladybird-compat.js");
  const template = readFileSync(shimPath, "utf8");
  const out = renderCompatFile(template, buildCompatMap(research));
  writeFileSync(shimPath, out);
  console.log(`wrote compat UNSUPPORTED map (${out.length} bytes)`);
}
