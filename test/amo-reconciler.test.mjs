import assert from "node:assert/strict";
import { test } from "node:test";

import {
  reconcileDetailRoot,
  removeStaleCardButton,
} from "../extension/src/lib/amo-dom.js";

// Minimal fake-DOM nodes with the surface the reconciler uses.
// This is the round-1 attacker F3 repro shape: same mount node
// reused across pushState navigations A -> B -> A.
function root(slug, mount) {
  const node = {
    dataset: { lwsSlug: slug },
    removed: false,
    classList: { contains: (c) => c === "lws-root" },
    remove() {
      this.removed = true;
      const i = mount.children.indexOf(this);
      if (i >= 0) mount.children.splice(i, 1); // real DOM remove() detaches
    },
  };
  return node;
}

test("reconciler: SPA navigation tears down stale detail roots (attacker F3 regression)", () => {
  const mount = { children: [] };
  const a1 = root("addon-a", mount);
  mount.children.push(a1);
  assert.equal(reconcileDetailRoot(mount, "addon-a"), a1);
  assert.equal(a1.removed, false);

  // Nav A -> B on the SAME mount node: A's root must be removed.
  const b = root("addon-b", mount);
  mount.children.push(b);
  assert.equal(reconcileDetailRoot(mount, "addon-b"), b);
  assert.equal(a1.removed, true);
  assert.equal(b.removed, false);

  // Nav back B -> A with a fresh A root plus a duplicate: exactly
  // one live root survives.
  const a2 = root("addon-a", mount);
  const aDup = root("addon-a", mount);
  mount.children.push(a2, aDup);
  const keep = reconcileDetailRoot(mount, "addon-a");
  assert.equal(keep, a2);
  assert.equal(aDup.removed, true);
  assert.equal(b.removed, true);
  const live = mount.children.filter((c) => !c.removed && c.classList.contains("lws-root"));
  assert.equal(live.length, 1);
  assert.equal(live[0].dataset.lwsSlug, "addon-a");
});

test("reconciler: real-DOM HTMLCollection-shaped children (array-like, not Array) work", () => {
  // Regression from e2e run 1: an Array.isArray(children) guard made
  // the reconciler bail on real DOMs and stack duplicate buttons.
  const mount = { children: [] };
  const stale = root("old-slug", mount);
  mount.children.push(stale);
  const arrayLike = { 0: stale, length: 1, [Symbol.iterator]: function* () { yield stale; } };
  const keep = reconcileDetailRoot({ children: arrayLike }, "new-slug");
  assert.equal(keep, null);
  assert.equal(stale.removed, true);
});

test("reconciler: reused listing card drops the previous slug's button (attacker F3 cards)", () => {
  function contentsWith(slug) {
    const wrap = {
      removed: false,
      remove() { this.removed = true; },
    };
    const btn = {
      dataset: { lwsSlug: slug },
      closest: () => wrap,
    };
    return { wrap, btn, contents: { querySelector: () => btn } };
  }
  const current = contentsWith("darkreader");
  assert.equal(removeStaleCardButton(current.contents, "darkreader"), "current");
  assert.equal(current.wrap.removed, false);

  const stale = contentsWith("ublock-origin");
  assert.equal(removeStaleCardButton(stale.contents, "darkreader"), "removed");
  assert.equal(stale.wrap.removed, true);

  assert.equal(removeStaleCardButton({ querySelector: () => null }, "x"), "none");
});
