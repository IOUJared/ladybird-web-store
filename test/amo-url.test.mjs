import assert from "node:assert/strict";
import { test } from "node:test";

import {
  buildApiUrl,
  parseAmoUrl,
  slugFromCardHref,
  validateAddonIdentifier,
  validateDownloadUrl,
  validateGuid,
  validateSlug,
  xpiFilename,
} from "../extension/src/lib/amo-url.js";

test("amo-url: detail pages across locales and apps", () => {
  assert.deepEqual(parseAmoUrl("https://addons.mozilla.org/en-US/firefox/addon/ublock-origin/"), {
    kind: "detail", locale: "en-US", app: "firefox", slug: "ublock-origin", subpage: null,
  });
  const de = parseAmoUrl("https://addons.mozilla.org/de/firefox/addon/ublock-origin/reviews/?score=5");
  assert.equal(de.kind, "detail");
  assert.equal(de.locale, "de");
  assert.equal(de.subpage, "reviews");
  const android = parseAmoUrl("https://addons.mozilla.org/en-US/android/addon/google-search-fixer/");
  assert.equal(android.kind, "detail");
  assert.equal(android.app, "android");
  const zh = parseAmoUrl("https://addons.mozilla.org/zh-TW/firefox/addon/some-addon/");
  assert.equal(zh.locale, "zh-TW");
});

test("amo-url: unicode slugs survive, encoded separators do not", () => {
  const parsed = parseAmoUrl("https://addons.mozilla.org/en-US/firefox/addon/fran%C3%A7ais-language-pack/");
  assert.equal(parsed.slug, "français-language-pack");
  assert.equal(parseAmoUrl("https://addons.mozilla.org/en-US/firefox/addon/a%2Fb/"), null);
  assert.equal(parseAmoUrl("https://addons.mozilla.org/en-US/firefox/addon/a%5Cb/"), null);
  // The URL parser itself resolves %2e%2e dot segments away before we
  // see the path; either way it must never yield a slug of "..".
  const dotSeg = parseAmoUrl("https://addons.mozilla.org/en-US/firefox/addon/%2e%2e/");
  assert.ok(dotSeg === null || dotSeg.slug !== "..", JSON.stringify(dotSeg));
  assert.equal(parseAmoUrl("https://addons.mozilla.org/en-US/firefox/addon/a%252Fb/"), null); // double-encoded
});

test("amo-url: lookalike hosts, userinfo, ports and http are rejected", () => {
  assert.equal(parseAmoUrl("https://addons.mozilla.org.evil.example/en-US/firefox/addon/x/"), null);
  assert.equal(parseAmoUrl("https://user@addons.mozilla.org/en-US/firefox/addon/x/"), null);
  assert.equal(parseAmoUrl("https://addons.mozilla.org:8443/en-US/firefox/addon/x/"), null);
  assert.equal(parseAmoUrl("http://addons.mozilla.org/en-US/firefox/addon/x/"), null);
  assert.equal(parseAmoUrl("not a url"), null);
  assert.equal(parseAmoUrl(null), null);
  assert.equal(parseAmoUrl(42), null);
});

test("amo-url: non-detail pages", () => {
  assert.equal(parseAmoUrl("https://addons.mozilla.org/en-US/firefox/search/?q=x").kind, "search");
  assert.equal(parseAmoUrl("https://addons.mozilla.org/en-US/firefox/").kind, "listing");
  assert.equal(parseAmoUrl("https://addons.mozilla.org/en-US/firefox/extensions/").kind, "listing");
  assert.equal(parseAmoUrl("https://addons.mozilla.org/").kind, "other");
});

test("amo-url: card hrefs resolve to slugs only for detail links", () => {
  assert.equal(slugFromCardHref("/en-US/firefox/addon/darkreader/"), "darkreader");
  assert.equal(slugFromCardHref("https://addons.mozilla.org/de/firefox/addon/x/versions/"), "x");
  assert.equal(slugFromCardHref("/en-US/firefox/search/?q=x"), null);
  assert.equal(slugFromCardHref("https://evil.example/en-US/firefox/addon/x/"), null);
  assert.equal(slugFromCardHref("/en-US/firefox/addon/%2e%2e%2fetc/"), null);
});

test("identifiers: slug / guid / numeric id validation", () => {
  assert.equal(validateSlug("ublock-origin"), "ublock-origin");
  assert.equal(validateSlug("../etc/passwd"), null);
  assert.equal(validateSlug("a/b"), null);
  assert.equal(validateSlug(""), null);
  assert.equal(validateSlug(" x"), null);
  assert.equal(validateSlug("x".repeat(201)), null);
  assert.equal(validateGuid("uBlock0@raymondhill.net"), "uBlock0@raymondhill.net");
  assert.equal(validateGuid("{4899c639-fe57-43b5-911b-3e0079d0dd4d}"), "{4899c639-fe57-43b5-911b-3e0079d0dd4d}");
  assert.equal(validateGuid("langpack-en-GB@firefox.mozilla.org"), "langpack-en-GB@firefox.mozilla.org");
  assert.equal(validateGuid("x@unpacked-extension"), null);
  assert.equal(validateGuid("no-at-sign"), null);
  assert.equal(validateGuid("{not-a-uuid}"), null);
  assert.equal(validateAddonIdentifier("607454"), "607454");
  assert.equal(validateAddonIdentifier("../../api/v5/users/me"), null);
  assert.equal(validateAddonIdentifier("a".repeat(301)), null);
});

test("buildApiUrl: fixed base, encoded identifier, validated lang", () => {
  assert.equal(
    buildApiUrl("ublock-origin"),
    "https://addons.mozilla.org/api/v5/addons/addon/ublock-origin/",
  );
  assert.equal(
    buildApiUrl("uBlock0@raymondhill.net", { lang: "de" }),
    "https://addons.mozilla.org/api/v5/addons/addon/uBlock0%40raymondhill.net/?lang=de",
  );
  assert.equal(buildApiUrl("../../etc"), null);
  assert.match(buildApiUrl("x", { lang: "de;DROP" }), /\?lang=de|addons\/addon\/x\/$/);
  assert.equal(buildApiUrl("x", { lang: "de;DROP" }).includes("DROP"), false);
});

test("validateDownloadUrl: AMO file URLs only", () => {
  const good = "https://addons.mozilla.org/firefox/downloads/file/5440433/ublock_origin-1.78.0.xpi";
  assert.equal(validateDownloadUrl(good), good);
  const cdn = "https://addons.cdn.mozilla.net/firefox/downloads/file/1/a-1.0.xpi";
  assert.equal(validateDownloadUrl(cdn), cdn);
  for (const bad of [
    "https://evil.example/firefox/downloads/file/1/a.xpi",
    "http://addons.mozilla.org/firefox/downloads/file/1/a.xpi",
    "https://addons.mozilla.org/firefox/downloads/file/1/a.xpi?x=1",
    "https://addons.mozilla.org/firefox/downloads/file/1/a.exe",
    "https://user@addons.mozilla.org/firefox/downloads/file/1/a.xpi",
    "https://addons.mozilla.org/firefox/downloads/file/abc/a.xpi",
    "https://addons.mozilla.org/other/a.xpi",
    "",
    null,
  ]) {
    assert.equal(validateDownloadUrl(bad), null, String(bad));
  }
});

test("xpiFilename: flat and sanitized (no directories, no traversal)", () => {
  assert.equal(xpiFilename("ublock-origin", "1.78.0"), "ladybird-web-store-ublock-origin-1.78.0.xpi");
  const hostile = xpiFilename("../../etc/passwd", "1/../../x");
  assert.equal(hostile.includes("/"), false);
  assert.equal(hostile.includes(".."), false);
  assert.match(xpiFilename("français-pack", "2.0", { converted: true }), /-converted\.xpi$/);
});

test("amo-url: validateIconUrl only accepts AMO-hosted add-on icons", async () => {
  const { validateIconUrl } = await import("../extension/src/lib/amo-url.js");
  const good = "https://addons.mozilla.org/user-media/addon_icons/839/839767-64.png?modified=b06fa7ed";
  assert.equal(validateIconUrl(good), good);
  assert.equal(
    validateIconUrl("https://addons.cdn.mozilla.net/user-media/addon_icons/1/1-64.png"),
    "https://addons.cdn.mozilla.net/user-media/addon_icons/1/1-64.png",
  );
  for (const bad of [
    null, 42, "",
    "http://addons.mozilla.org/user-media/addon_icons/1/1-64.png",
    "https://evil.example/user-media/addon_icons/1/1-64.png",
    "https://addons.mozilla.org.evil.example/user-media/addon_icons/1/1-64.png",
    "https://user:pw@addons.mozilla.org/user-media/addon_icons/1/1-64.png",
    "https://addons.mozilla.org:8443/user-media/addon_icons/1/1-64.png",
    "https://addons.mozilla.org/firefox/downloads/file/1/x.xpi",
    "https://addons.mozilla.org/user-media/addon_icons/../../api/v5/x",
    "javascript:alert(1)",
    `https://addons.mozilla.org/user-media/addon_icons/${"a".repeat(3000)}.png`,
  ]) {
    assert.equal(validateIconUrl(bad), null, String(bad).slice(0, 80));
  }
});
