// Shared test adapters: Node zlib behind the same async inflate/deflate
// interface the browser background provides via Web Streams.
import { inflateRawSync, deflateRawSync } from "node:zlib";

import { createZip, crc32 } from "../extension/src/lib/zip.js";

export async function nodeInflate(bytes, { maxBytes } = {}) {
  // node:zlib rejects maxOutputLength: 0 outright (RangeError), but
  // zero-size deflated entries are real (the shipped uBlock XPI has
  // one: method 8, 0 bytes uncompressed, 2 compressed bytes). A cap
  // of 1 still fails loudly — via ERR_BUFFER_TOO_LARGE, which the
  // zip reader surfaces — for an entry that inflates to anything
  // the caller did not declare, and readZip's exact-size check
  // catches any mismatch that slips through.
  const cap = Math.max(1, maxBytes ?? 500 * 1024 * 1024);
  return new Uint8Array(
    inflateRawSync(Buffer.from(bytes), { maxOutputLength: cap }),
  );
}

export function nodeDeflate(data) {
  return new Uint8Array(deflateRawSync(Buffer.from(data), { level: 6 }));
}

export const zipOpts = { inflate: nodeInflate, deflate: nodeDeflate };

export async function makeZip(entries) {
  return createZip(
    entries.map((e) => ({
      name: e.name,
      data: typeof e.data === "string" ? new TextEncoder().encode(e.data) : e.data,
    })),
    { deflate: nodeDeflate },
  );
}

export async function makeXpi(manifest, files = {}) {
  const entries = [
    { name: "manifest.json", data: JSON.stringify(manifest) },
    ...Object.entries(files).map(([name, data]) => ({ name, data })),
  ];
  return makeZip(entries);
}

/**
 * Hand-rolled zip builder for shapes createZip cannot produce —
 * notably a method-8 (deflated) ZERO-SIZE entry like the real uBlock
 * XPI's web_accessible_resources/empty (createZip stores empty
 * entries). entries: [{name, data: string|Uint8Array, method?: 0|8}].
 * No data descriptors; fixed 1980 timestamps like createZip.
 */
export function makeRawZip(entries) {
  const encoder = new TextEncoder();
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const entry of entries) {
    const data = typeof entry.data === "string" ? encoder.encode(entry.data) : entry.data;
    const method = entry.method ?? 0;
    const payload = method === 8 ? new Uint8Array(deflateRawSync(Buffer.from(data))) : data;
    const nameBytes = encoder.encode(entry.name);
    const crc = crc32(data);
    const flags = 0x0800;
    const local = new Uint8Array(30);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, flags, true);
    lv.setUint16(8, method, true);
    lv.setUint16(10, 0, true);
    lv.setUint16(12, 0x21, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, payload.length, true);
    lv.setUint32(22, data.length, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true);
    locals.push(local, nameBytes, payload);
    const central = new Uint8Array(46);
    const cv = new DataView(central.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, flags, true);
    cv.setUint16(10, method, true);
    cv.setUint16(12, 0, true);
    cv.setUint16(14, 0x21, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, payload.length, true);
    cv.setUint32(24, data.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint32(42, offset, true);
    centrals.push(central, nameBytes);
    offset += local.length + nameBytes.length + payload.length;
  }
  const cdSize = centrals.reduce((n, c) => n + c.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, offset, true);
  const out = new Uint8Array(offset + cdSize + 22);
  let pos = 0;
  for (const chunk of [...locals, ...centrals, eocd]) {
    out.set(chunk, pos);
    pos += chunk.length;
  }
  return out;
}

export function enc(text) {
  return new TextEncoder().encode(text);
}

export function dec(bytes) {
  return new TextDecoder().decode(bytes);
}
