import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { findCardLinks, findDetailMount } from "../extension/src/lib/amo-dom.js";
import { parseAmoUrl, slugFromCardHref } from "../extension/src/lib/amo-url.js";

const fixtures = join(dirname(fileURLToPath(import.meta.url)), "fixtures/amo");
const read = (name) => readFileSync(join(fixtures, name), "utf8");
const count = (html, needle) => html.split(needle).length - 1;

test("fixtures: detail pages carry exactly one CTA + download link with research hooks", () => {
  for (const name of ["detail-ublock-origin.html", "detail-theme.html", "detail-de.html", "detail-dom-ladybird.html"]) {
    const html = read(name);
    assert.equal(count(html, "GetFirefoxButton-button"), 1, name);
    assert.equal(count(html, "InstallButtonWrapper-download-link"), 1, name);
    assert.match(html, /class="Addon [^"]*" data-site-identifier="\d+"/, name);
  }
  // Theme pages show the theme CTA text; matching is by class, never text.
  assert.match(read("detail-theme.html"), /Download Firefox and get the theme/);
  assert.match(read("detail-de.html"), /Laden Sie Firefox herunter/);
});

test("fixtures: banner only on listing pages, cards have no install button", () => {
  const bannerCount = (html) => (html.match(/GetFirefoxBanner(?=["'\s>])/g) ?? []).length;
  assert.equal(bannerCount(read("home.html")), 1);
  assert.equal(bannerCount(read("search-results.html")), 1);
  assert.equal(count(read("detail-ublock-origin.html"), "GetFirefoxBanner"), 0);
  for (const name of ["home.html", "search-results.html"]) {
    const html = read(name);
    assert.equal(count(html, "GetFirefoxButton-button"), 0, name);
    assert.ok(count(html, "SearchResult-link") >= 1, name);
  }
});

test("fixtures: card hrefs in search results parse to slugs", () => {
  const html = read("search-results.html");
  const hrefs = [...html.matchAll(/<a class="SearchResult-link" href="([^"]+)"/g)].map((m) => m[1]);
  assert.ok(hrefs.length >= 1);
  for (const href of hrefs.slice(0, 20)) {
    assert.ok(slugFromCardHref(href), href);
  }
});

test("amo-dom: finders pick the research hooks from a fake document", () => {
  const cta = { parentElement: { id: "wrapper" } };
  const mount = { id: "install" };
  const doc = {
    querySelector(sel) {
      return {
        ".GetFirefoxButton-button": cta,
        ".Addon-install": mount,
        ".InstallButtonWrapper": { id: "wrapper2" },
        ".InstallButtonWrapper-download-link": { id: "dl" },
      }[sel] ?? null;
    },
    querySelectorAll(sel) {
      return sel === "a.SearchResult-link" ? [{ href: "/en-US/firefox/addon/x/" }] : [];
    },
  };
  const found = findDetailMount(doc);
  assert.equal(found.mount, mount);
  assert.equal(found.cta, cta);
  assert.equal(findCardLinks(doc).length, 1);
  // Fallbacks: wrapper when no .Addon-install, CTA parent when neither.
  const doc2 = { ...doc, querySelector: (s) => (s === ".GetFirefoxButton-button" ? cta : null) };
  assert.equal(findDetailMount(doc2).mount, cta.parentElement);
});

test("fixtures: detail page URLs parse through amo-url", () => {
  assert.equal(parseAmoUrl("https://addons.mozilla.org/en-US/firefox/addon/ublock-origin/").slug, "ublock-origin");
  assert.equal(parseAmoUrl("https://addons.mozilla.org/en-US/firefox/addon/dark-space-theme/").slug, "dark-space-theme");
  assert.equal(parseAmoUrl("https://addons.mozilla.org/de/firefox/addon/ublock-origin/").locale, "de");
});
