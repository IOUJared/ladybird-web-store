// Pure ZIP reader/writer (central-directory based). Inflation/deflation
// is injected by the caller as possibly-async functions (node:zlib in
// tests, DecompressionStream in
// the browser background), so this file has no environment dependencies.
//
// Hardening (untrusted XPIs are downloaded from the network):
//  - zip-slip: absolute paths, drive letters, backslashes, "." / ".."
//    segments, NUL/control characters and duplicate names are rejected.
//  - encrypted entries, unsupported methods, ZIP64 (sentinel sizes or
//    version-needed >= 45), multi-disk archives and archives with a
//    self-extracting prefix are rejected loudly instead of being guessed.
//  - entry-count, per-entry and total-uncompressed caps bound zip bombs;
//    declared sizes are checked before inflating and actual sizes after.
//  - local-header name/method must match the central directory, entry
//    data ranges must not overlap each other or the central directory,
//    and every entry's CRC-32 is verified.

export const MAX_ZIP_ENTRIES = 10000;
export const MAX_TOTAL_UNCOMPRESSED = 500 * 1024 * 1024;
export const MAX_ENTRY_UNCOMPRESSED = 200 * 1024 * 1024;

export class ZipError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "ZipError";
    this.code = code;
  }
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

export function crc32(bytes) {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) {
    crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

export function validateZipEntryName(name) {
  if (typeof name !== "string" || name.length === 0) return false;
  if (name.length > 4096) return false;
  if (name.includes("\\") || name.includes("\u0000")) return false;
  if (/[\u0000-\u001f\u007f]/.test(name)) return false;
  if (name.startsWith("/") || /^[A-Za-z]:/.test(name)) return false;
  const parts = name.split("/");
  for (const part of parts) {
    if (part === "..") return false;
  }
  // "." segments are rejected for files (but a trailing slash marks dirs).
  if (parts.some((p) => p === ".")) return false;
  // Empty segments (//, leading/trailing except dir marker) are suspicious.
  for (let i = 0; i < parts.length; i += 1) {
    const isLast = i === parts.length - 1;
    if (parts[i] === "" && !(isLast && name.endsWith("/"))) return false;
  }
  return true;
}

const view = (bytes) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

// Realm-agnostic Uint8Array check: cross-realm typed arrays (e.g. a
// TextEncoder from another vm realm) fail `instanceof Uint8Array`.
function isUint8Bytes(value) {
  return (
    ArrayBuffer.isView(value) &&
    !(value instanceof DataView) &&
    value.BYTES_PER_ELEMENT === 1
  );
}

function findEocd(bytes) {
  if (bytes.length < 22) throw new ZipError("truncated", "file is too small to be a zip");
  const min = Math.max(0, bytes.length - (65535 + 22));
  const v = view(bytes);
  for (let i = bytes.length - 22; i >= min; i -= 1) {
    if (v.getUint32(i, true) === 0x06054b50) return i;
  }
  throw new ZipError("no-eocd", "end of central directory not found");
}

/**
 * Parse zip metadata without inflating. Returns entries with
 * { name, method, crc, compressedSize, uncompressedSize, localOffset,
 *   flags, isDirectory }.
 */
export function parseZipCentralDirectory(bytes, { maxEntries = MAX_ZIP_ENTRIES } = {}) {
  if (!(bytes instanceof Uint8Array)) {
    throw new ZipError("bad-input", "zip input must be a Uint8Array");
  }
  const v = view(bytes);
  const eocd = findEocd(bytes);
  const disk = v.getUint16(eocd + 4, true);
  const cdDisk = v.getUint16(eocd + 6, true);
  const countDisk = v.getUint16(eocd + 8, true);
  const count = v.getUint16(eocd + 10, true);
  const cdSize = v.getUint32(eocd + 12, true);
  const cdOffset = v.getUint32(eocd + 16, true);
  const commentLen = v.getUint16(eocd + 20, true);
  if (eocd + 22 + commentLen !== bytes.length) {
    throw new ZipError("trailing-data", "unexpected data after end of central directory");
  }
  if (disk !== 0 || cdDisk !== 0 || countDisk !== count) {
    throw new ZipError("multi-disk", "multi-disk zip archives are not supported");
  }
  if (count === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    throw new ZipError("zip64", "ZIP64 archives are not supported");
  }
  if (count > maxEntries) {
    throw new ZipError("too-many-entries", `zip has more than ${maxEntries} entries`);
  }
  if (cdOffset + cdSize !== eocd) {
    throw new ZipError(
      "prefix-or-gap",
      "central directory is not immediately before the end record (prefixed archives are rejected)",
    );
  }
  if (cdOffset > bytes.length || cdSize > bytes.length) {
    throw new ZipError("truncated", "central directory lies outside the file");
  }

  const decoder = new TextDecoder("utf-8", { fatal: true });
  const entries = [];
  const seen = new Set();
  let totalDeclared = 0;
  let pos = cdOffset;
  const ranges = [];
  for (let i = 0; i < count; i += 1) {
    if (pos + 46 > cdOffset + cdSize) {
      throw new ZipError("truncated", "central directory entry is truncated");
    }
    if (v.getUint32(pos, true) !== 0x02014b50) {
      throw new ZipError("bad-central", "bad central directory signature");
    }
    const versionNeeded = v.getUint16(pos + 6, true);
    const flags = v.getUint16(pos + 8, true);
    const method = v.getUint16(pos + 10, true);
    const crc = v.getUint32(pos + 16, true);
    const compressedSize = v.getUint32(pos + 20, true);
    const uncompressedSize = v.getUint32(pos + 24, true);
    const nameLen = v.getUint16(pos + 28, true);
    const extraLen = v.getUint16(pos + 30, true);
    const commentLenEntry = v.getUint16(pos + 32, true);
    const diskStart = v.getUint16(pos + 34, true);
    const localOffset = v.getUint32(pos + 42, true);
    const nameStart = pos + 46;
    const nameEnd = nameStart + nameLen;
    if (nameEnd + extraLen + commentLenEntry > cdOffset + cdSize) {
      throw new ZipError("truncated", "central directory name is truncated");
    }
    // ZIP64 extra field (id 0x0001) or sentinel values: refuse loudly.
    let extraPos = nameEnd;
    const extraEnd = nameEnd + extraLen;
    while (extraPos + 4 <= extraEnd) {
      const id = v.getUint16(extraPos, true);
      const size = v.getUint16(extraPos + 2, true);
      if (id === 0x0001) throw new ZipError("zip64", "ZIP64 entries are not supported");
      extraPos += 4 + size;
    }
    if (
      versionNeeded >= 45 ||
      compressedSize === 0xffffffff ||
      uncompressedSize === 0xffffffff ||
      localOffset === 0xffffffff ||
      diskStart === 0xffff
    ) {
      throw new ZipError("zip64", "ZIP64 entries are not supported");
    }
    if (diskStart !== 0) {
      throw new ZipError("multi-disk", "multi-disk zip archives are not supported");
    }
    if (flags & 0x0001) throw new ZipError("encrypted", "encrypted zip entries are not supported");
    if (method !== 0 && method !== 8) {
      throw new ZipError("bad-method", `unsupported compression method ${method}`);
    }
    let name;
    try {
      name = decoder.decode(bytes.subarray(nameStart, nameEnd));
    } catch {
      throw new ZipError("bad-name", "entry name is not valid UTF-8");
    }
    if (!validateZipEntryName(name)) {
      throw new ZipError("zip-slip", `unsafe entry name: ${JSON.stringify(name)}`);
    }
    if (seen.has(name)) {
      throw new ZipError("duplicate", `duplicate entry name: ${name}`);
    }
    seen.add(name);
    const isDirectory = name.endsWith("/");
    if (isDirectory && (compressedSize !== 0 || uncompressedSize !== 0)) {
      throw new ZipError("bad-directory", `directory entry carries data: ${name}`);
    }
    if (uncompressedSize > MAX_ENTRY_UNCOMPRESSED) {
      throw new ZipError("entry-too-large", `entry ${name} exceeds the size cap`);
    }
    totalDeclared += uncompressedSize;
    if (totalDeclared > MAX_TOTAL_UNCOMPRESSED) {
      throw new ZipError("zip-bomb", "total uncompressed size exceeds the cap");
    }
    // Local header must agree with the central directory.
    if (localOffset + 30 > cdOffset) {
      throw new ZipError("bad-local", "local header lies inside the central directory");
    }
    if (v.getUint32(localOffset, true) !== 0x04034b50) {
      throw new ZipError("bad-local", `bad local header signature for ${name}`);
    }
    const lMethod = v.getUint16(localOffset + 8, true);
    const lFlags = v.getUint16(localOffset + 6, true);
    const lNameLen = v.getUint16(localOffset + 26, true);
    const lExtraLen = v.getUint16(localOffset + 28, true);
    if (lMethod !== method) {
      throw new ZipError("local-mismatch", `local/central method mismatch for ${name}`);
    }
    // Round-1 attacker F12: cross-check local crc/sizes against the
    // central directory whenever bit 3 (data descriptor) is clear.
    // With bit 3 set the local fields may legitimately be zero and the
    // data descriptor after the data carries the real values.
    const lFlagsForSizes = v.getUint16(localOffset + 6, true);
    if ((lFlagsForSizes & 0x0008) === 0) {
      const lCrc = v.getUint32(localOffset + 14, true);
      const lCompressed = v.getUint32(localOffset + 18, true);
      const lUncompressed = v.getUint32(localOffset + 22, true);
      if (lCrc !== crc || lCompressed !== compressedSize || lUncompressed !== uncompressedSize) {
        throw new ZipError(
          "local-mismatch",
          `local/central crc or size mismatch for ${name}`,
        );
      }
    }
    if (lFlags & 0x0001) throw new ZipError("encrypted", "encrypted zip entries are not supported");
    const lNameEnd = localOffset + 30 + lNameLen;
    if (lNameEnd > bytes.length) throw new ZipError("truncated", "local name is truncated");
    let lName;
    try {
      lName = decoder.decode(bytes.subarray(localOffset + 30, lNameEnd));
    } catch {
      throw new ZipError("bad-name", "local entry name is not valid UTF-8");
    }
    if (lName !== name) {
      throw new ZipError("local-mismatch", `local/central name mismatch for ${name}`);
    }
    const dataStart = lNameEnd + lExtraLen;
    const dataEnd = dataStart + compressedSize;
    if (dataEnd > cdOffset) {
      throw new ZipError("truncated", `entry data for ${name} lies outside the file`);
    }
    if (!isDirectory) ranges.push([dataStart, dataEnd, name]);
    entries.push({
      name,
      method,
      flags,
      crc,
      compressedSize,
      uncompressedSize,
      localOffset,
      dataStart,
      isDirectory,
    });
    pos = nameEnd + extraLen + commentLenEntry;
  }
  if (pos !== cdOffset + cdSize) {
    throw new ZipError("bad-central", "central directory size mismatch");
  }
  // Entry data ranges must not overlap each other.
  ranges.sort((a, b) => a[0] - b[0]);
  for (let i = 1; i < ranges.length; i += 1) {
    if (ranges[i][0] < ranges[i - 1][1]) {
      throw new ZipError("overlap", `entry data overlaps: ${ranges[i][2]}`);
    }
  }
  return entries;
}

/**
 * Read and inflate every entry. `inflate(bytes, {maxBytes})` must return
 * (or resolve to) a Uint8Array and throw if the output would exceed
 * maxBytes. Async because browsers only expose streaming inflation.
 */
export async function readZip(bytes, { inflate, maxTotalUncompressed = MAX_TOTAL_UNCOMPRESSED } = {}) {
  if (typeof inflate !== "function") {
    throw new ZipError("bad-input", "readZip requires an inflate function");
  }
  const meta = parseZipCentralDirectory(bytes);
  const out = [];
  let total = 0;
  for (const entry of meta) {
    if (entry.isDirectory) {
      out.push({ name: entry.name, data: new Uint8Array(0), isDirectory: true });
      continue;
    }
    const compressed = bytes.subarray(entry.dataStart, entry.dataStart + entry.compressedSize);
    let data;
    if (entry.method === 0) {
      data = new Uint8Array(compressed);
    } else {
      data = await inflate(compressed, { maxBytes: entry.uncompressedSize });
      if (!isUint8Bytes(data)) {
        throw new ZipError("bad-inflate", `inflater returned non-bytes for ${entry.name}`);
      }
    }
    if (data.length !== entry.uncompressedSize) {
      throw new ZipError(
        "size-mismatch",
        `entry ${entry.name} inflated to ${data.length} bytes, expected ${entry.uncompressedSize}`,
      );
    }
    total += data.length;
    if (total > maxTotalUncompressed) {
      throw new ZipError("zip-bomb", "total uncompressed size exceeds the cap");
    }
    if (crc32(data) !== entry.crc) {
      throw new ZipError("crc-mismatch", `CRC mismatch for ${entry.name}`);
    }
    out.push({ name: entry.name, data, isDirectory: false });
  }
  return out;
}

const DOS_DATE = 0x21; // 1980-01-01
const DOS_TIME = 0;

/**
 * Write a zip. entries: [{name, data:Uint8Array}] (directories inferred
 * from trailing "/"). `deflate(data)` may return a Uint8Array or a
 * Promise<Uint8Array>; without it
 * everything is stored. Output is deterministic (fixed timestamps,
 * original entry order).
 */
export async function createZip(entries, { deflate } = {}) {
  if (!Array.isArray(entries)) throw new ZipError("bad-input", "entries must be an array");
  if (entries.length > MAX_ZIP_ENTRIES) {
    throw new ZipError("too-many-entries", "too many entries to write");
  }
  const encoder = new TextEncoder();
  const seen = new Set();
  const locals = [];
  const centrals = [];
  let offset = 0;
  let total = 0;
  for (const entry of entries) {
    const { name, data } = entry;
    if (!validateZipEntryName(name)) {
      throw new ZipError("zip-slip", `unsafe entry name: ${JSON.stringify(name)}`);
    }
    if (seen.has(name)) throw new ZipError("duplicate", `duplicate entry name: ${name}`);
    seen.add(name);
    if (!isUint8Bytes(data)) {
      throw new ZipError("bad-input", `entry ${name} data must be Uint8Array`);
    }
    const isDirectory = name.endsWith("/");
    if (isDirectory && data.length !== 0) {
      throw new ZipError("bad-directory", `directory entry carries data: ${name}`);
    }
    total += data.length;
    if (total > MAX_TOTAL_UNCOMPRESSED) {
      throw new ZipError("zip-bomb", "total uncompressed size exceeds the cap");
    }
    const nameBytes = encoder.encode(name);
    if (nameBytes.length > 65535) throw new ZipError("bad-name", "entry name too long");
    const method = !isDirectory && deflate && data.length > 0 ? 8 : 0;
    const payload = method === 8 ? await deflate(data) : data;
    if (!isUint8Bytes(payload)) {
      throw new ZipError("bad-input", `deflater returned non-bytes for ${name}`);
    }
    const crc = crc32(data);
    const flags = 0x0800; // UTF-8 names
    const local = new Uint8Array(30);
    const lv = view(local);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, flags, true);
    lv.setUint16(8, method, true);
    lv.setUint16(10, DOS_TIME, true);
    lv.setUint16(12, DOS_DATE, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, payload.length, true);
    lv.setUint32(22, data.length, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true);
    locals.push(local, nameBytes, payload);

    const central = new Uint8Array(46);
    const cv = view(central);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, flags, true);
    cv.setUint16(10, method, true);
    cv.setUint16(12, DOS_TIME, true);
    cv.setUint16(14, DOS_DATE, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, payload.length, true);
    cv.setUint32(24, data.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint32(42, offset, true);
    centrals.push(central, nameBytes);

    offset += local.length + nameBytes.length + payload.length;
  }
  const cdStart = offset;
  let cdSize = 0;
  for (const part of centrals) cdSize += part.length;
  const eocd = new Uint8Array(22);
  const ev = view(eocd);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, cdStart, true);
  const out = new Uint8Array(cdStart + cdSize + 22);
  let pos = 0;
  for (const part of [...locals, ...centrals, eocd]) {
    out.set(part, pos);
    pos += part.length;
  }
  return out;
}
