// Pure AMO DOM finders: they take a document-like object and only call
// querySelector/querySelectorAll, so tests can drive them with a fake
// document and the content script with the real one. Selectors are the
// research-verified AMO hooks (docs/research/amo.md): class-based,
// never text-based.

export function findDetailMount(doc) {
  const cta = doc.querySelector(".GetFirefoxButton-button");
  const install = doc.querySelector(".Addon-install");
  const wrapper = doc.querySelector(".InstallButtonWrapper");
  return {
    mount: install ?? wrapper ?? cta?.parentElement ?? null,
    cta,
    downloadLink: doc.querySelector(".InstallButtonWrapper-download-link"),
  };
}

export function findCardLinks(doc) {
  return [...doc.querySelectorAll("a.SearchResult-link")];
}

/**
 * SPA reconciler for the detail mount (round-1 attacker F3). AMO's
 * React router reuses the .Addon-install node across add-on->add-on
 * navigations; the old code inserted a fresh .lws-root per slug and
 * removed none, accumulating live buttons for stale slugs.
 * reconcileDetailRoot(mount, slug) removes every .lws-root child
 * except the first one already tagged with `slug`, and returns that
 * surviving root (or null when a fresh render is needed).
 */
export function reconcileDetailRoot(mount, slug) {
  if (!mount || !mount.children) return null;
  // Real DOM children is an HTMLCollection (array-like, NOT an Array);
  // spreading handles both that and plain arrays in tests.
  const roots = [...mount.children].filter((c) => c?.classList?.contains("lws-root"));
  const keep = roots.find((c) => c.dataset?.lwsSlug === slug) ?? null;
  for (const root of roots) {
    if (root !== keep) root.remove?.();
  }
  return keep;
}

/**
 * Same bug pattern for listing cards: a reused .SearchResult-contents
 * node keeps the previous slug's button (and click closure).
 * Returns "current" when an existing button already targets `slug`,
 * "removed" when a stale button/wrap was removed, and "none" when
 * there was no button. Buttons are tagged via dataset.lwsSlug by the
 * content script; untagged legacy buttons count as stale.
 */
export function removeStaleCardButton(contents, slug) {
  const btn = contents?.querySelector?.(".lws-card-btn");
  if (!btn) return "none";
  if (btn.dataset?.lwsSlug === slug) return "current";
  const wrap = btn.closest?.(".lws-card-wrap") ?? btn;
  wrap.remove?.();
  return "removed";
}
