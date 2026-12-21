// Pure Firefox-style version comparison. No DOM, no browser.*, no Node APIs.
// Hardening: strict input bounds so hostile version strings from a page or
// an API response cannot cause unbounded work or throw non-TypeErrors.

const MAX_VERSION_LENGTH = 64;
const MAX_SEGMENTS = 12;

export function assertValidVersion(version) {
  if (typeof version !== "string") {
    throw new TypeError("version must be a string");
  }
  if (version.length === 0 || version.length > MAX_VERSION_LENGTH) {
    throw new TypeError("version length out of range");
  }
  // Control characters, whitespace and path separators are never valid here.
  if (/[\s\u0000-\u001f\u007f/\\]/.test(version)) {
    throw new TypeError("version contains forbidden characters");
  }
  const segments = version.split(".");
  if (segments.length > MAX_SEGMENTS) {
    throw new TypeError("version has too many segments");
  }
  for (const segment of segments) {
    if (segment === "*") continue;
    // Round-2 attacker F6: toolkit segments may be negative ("1.-1")
    // or carry build metadata ("1.0+"). Allow an optional sign before
    // the digits and a trailing "+..." suffix (ignored for ordering).
    if (!/^[+-]?\d+[A-Za-z0-9+\-]*$/.test(segment)) {
      // A segment may be like "0a1" or "1pre2"; leading digits required.
      throw new TypeError(`invalid version segment: ${segment}`);
    }
  }
  return version;
}

const STAR_NUM = null; // "*" compares greater than any finite BigInt
function parseSegment(segment) {
  if (segment === "*") return { num: STAR_NUM, suffix: "", suffixNum: 0n };
  // Build metadata after "+" does not affect ordering ("1.0+" == "1.0").
  const clean = segment.split("+")[0];
  const match = /^([+-]?\d+)([A-Za-z-]*)(\d*)$/.exec(clean);
  // BigInt: huge segments must not lose precision (round-2 F6:
  // "99999999999999999999" vs "...98" compared equal as floats).
  if (!match) return { num: 0n, suffix: clean, suffixNum: 0n };
  return {
    num: BigInt(match[1]),
    suffix: match[2] ?? "",
    suffixNum: match[3] ? BigInt(match[3]) : 0n,
  };
}
function compareNums(a, b) {
  if (a === STAR_NUM && b === STAR_NUM) return 0;
  if (a === STAR_NUM) return 1;
  if (b === STAR_NUM) return -1;
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Compare two Firefox-style version strings.
 * Returns -1, 0 or 1. "*" segments compare greater than any number
 * (Firefox "max version" semantics). Missing trailing segments are 0.
 * Toolkit semantics (MDN): within a segment a string part that EXISTS
 * sorts LESS than one that does not ("1.6a" < "1.6", "1.0b1" < "1.0");
 * when both have suffixes they compare lexicographically, then by the
 * trailing number. (Round-1 attacker F4: this was inverted.)
 */
export function compareVersions(a, b) {
  assertValidVersion(a);
  assertValidVersion(b);
  const pa = a.split(".").map(parseSegment);
  const pb = b.split(".").map(parseSegment);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i += 1) {
    const sa = pa[i] ?? { num: 0n, suffix: "", suffixNum: 0n };
    const sb = pb[i] ?? { num: 0n, suffix: "", suffixNum: 0n };
    const numCmp = compareNums(sa.num, sb.num);
    if (numCmp !== 0) return numCmp;
    if (sa.suffix !== sb.suffix) {
      if (sa.suffix === "") return 1; // no string part > string part exists
      if (sb.suffix === "") return -1;
      return sa.suffix < sb.suffix ? -1 : 1;
    }
    if (sa.suffixNum !== sb.suffixNum) return sa.suffixNum < sb.suffixNum ? -1 : 1;
  }
  return 0;
}

export function isNewerVersion(candidate, current) {
  return compareVersions(candidate, current) > 0;
}
