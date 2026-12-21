import assert from "node:assert/strict";
import { test } from "node:test";

import { compareVersions, isNewerVersion } from "../extension/src/lib/versions.js";

test("versions: numeric segment comparison", () => {
  assert.equal(compareVersions("1.78.0", "1.78.0"), 0);
  assert.equal(compareVersions("1.79.0", "1.78.0"), 1);
  assert.equal(compareVersions("1.9.0", "1.78.0"), -1);
  assert.equal(compareVersions("2.0", "1.999.999"), 1);
});

test("versions: missing segments are zero, * is unbounded", () => {
  assert.equal(compareVersions("1.2", "1.2.0.0"), 0);
  assert.equal(compareVersions("128.*", "128.999"), 1);
  assert.equal(compareVersions("*", "9999.0"), 1);
  assert.equal(compareVersions("162.*", "162.0"), 1);
});

test("versions: suffixes compare after the number", () => {
  // Round-1 attacker F4 (Firefox toolkit semantics): a string part
  // that exists sorts LESS than one that doesn't. This test asserted
  // the inverted order in round 1 and failed against the fix.
  assert.equal(compareVersions("1.0a1", "1.0"), -1);
  assert.equal(compareVersions("1.0a2", "1.0a10"), -1);
});

test("versions: prerelease ordering matches Firefox (attacker F4 regression)", () => {
  assert.equal(compareVersions("1.6a", "1.6"), -1);
  assert.equal(compareVersions("1.6", "1.6a"), 1);
  assert.equal(compareVersions("1.0", "1.0b1"), 1);
  assert.equal(compareVersions("1.0b1", "1.0"), -1);
  assert.equal(compareVersions("1.1pre1", "1.1pre10"), -1);
  assert.equal(compareVersions("1.1a", "1.1aa"), -1);
  // Update detection direction: release offered over installed beta,
  // beta NOT offered over installed release.
  assert.equal(isNewerVersion("1.6", "1.6a"), true);
  assert.equal(isNewerVersion("1.6a", "1.6"), false);
});

test("versions: hostile input is rejected", () => {
  for (const bad of ["", "a.b", "1..2", "1/2", "1\\2", " 1.0", "1.0 ", null, 42, "x".repeat(65), "1.2.3.4.5.6.7.8.9.10.11.12.13"]) {
    assert.throws(() => compareVersions(bad, "1.0"), TypeError, JSON.stringify(bad));
  }
  assert.equal(isNewerVersion("2.0", "1.0"), true);
  assert.equal(isNewerVersion("1.0", "2.0"), false);
});
