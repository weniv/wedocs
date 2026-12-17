// zip 묶기 (HWPX·DOCX 공용). 읽은 zip에서 고치지 않은 항목은 압축된 바이트를 그대로 옮겨 쓴다.
// 다시 압축하지 않으니 그림이 큰 문서(수십 MB의 BMP 등)도 바로 저장되고, 고치지 않은 항목은 원래 파일의 바이트 그대로 남는다.
// 고친 항목·새 항목만 fflate로 압축한다. 읽을 수 없는 zip(ZIP64·암호 등)이면 모든 항목을 새로 압축한다.
import { deflateSync } from "fflate";

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

export const crc32 = (data) => {
  let crc = 0xffffffff;
  for (let i = 0; i < data.length; i += 1) crc = CRC_TABLE[(crc ^ data[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
};

const u16 = (bytes, at) => bytes[at] | (bytes[at + 1] << 8);
const u32 = (bytes, at) => (bytes[at] | (bytes[at + 1] << 8) | (bytes[at + 2] << 16) | (bytes[at + 3] << 24)) >>> 0;

/**
 * zip의 항목 목록 (중앙 디렉터리). 읽을 수 없으면 null.
 * @returns {Map<string, { nameBytes: Uint8Array, flags: number, method: number, time: number, date: number, crc: number, compressedSize: number, size: number, data: Uint8Array }> | null}
 */
export const readZipEntries = (bytes) => {
  try {
    // 끝 레코드(EOCD)는 맨 끝 22바이트 + 주석(최대 65535) 안에 있다
    let end = -1;
    for (let at = bytes.length - 22; at >= Math.max(0, bytes.length - 22 - 65535); at -= 1) {
      if (u32(bytes, at) === 0x06054b50) {
        end = at;
        break;
      }
    }
    if (end < 0) return null;
    const count = u16(bytes, end + 10);
    const size = u32(bytes, end + 12);
    let at = u32(bytes, end + 16);
    if (count === 0xffff || size === 0xffffffff || at === 0xffffffff || at + size > end) return null; // ZIP64
    const decoder = new TextDecoder("utf-8");
    const entries = new Map();
    for (let i = 0; i < count; i += 1) {
      if (u32(bytes, at) !== 0x02014b50) return null;
      const flags = u16(bytes, at + 8);
      const method = u16(bytes, at + 10);
      const compressedSize = u32(bytes, at + 20);
      const sizeValue = u32(bytes, at + 24);
      const nameLength = u16(bytes, at + 28);
      const extraLength = u16(bytes, at + 30);
      const commentLength = u16(bytes, at + 32);
      const local = u32(bytes, at + 42);
      const nameBytes = bytes.slice(at + 46, at + 46 + nameLength);
      if (flags & 1 || (method !== 0 && method !== 8) || compressedSize === 0xffffffff || local === 0xffffffff) return null;
      if (u32(bytes, local) !== 0x04034b50) return null;
      const start = local + 30 + u16(bytes, local + 26) + u16(bytes, local + 28);
      if (start + compressedSize > bytes.length) return null;
      // fflate가 읽을 때와 같은 이름 (UTF-8 표시가 없으면 한 바이트씩)
      const name = flags & 0x800 ? decoder.decode(nameBytes) : String.fromCharCode(...nameBytes);
      entries.set(name, {
        nameBytes,
        flags,
        method,
        time: u16(bytes, at + 12),
        date: u16(bytes, at + 14),
        crc: u32(bytes, at + 16),
        compressedSize,
        size: sizeValue,
        data: bytes.subarray(start, start + compressedSize),
      });
      at += 46 + nameLength + extraLength + commentLength;
    }
    return entries;
  } catch {
    return null;
  }
};

const dosTime = (date) => ({
  time: (date.getHours() << 11) | (date.getMinutes() << 5) | Math.floor(date.getSeconds() / 2),
  date: ((Math.max(1980, date.getFullYear()) - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate(),
});

/**
 * zip을 묶는다. 차례는 files 그대로 (mimetype을 맨 앞에 두는 것은 부르는 쪽 몫).
 * @param {Array<[string, Uint8Array, { level?: number, raw?: object }]>} files raw: readZipEntries의 항목 (고치지 않은 항목이면 압축된 그대로 쓴다)
 * @returns {Uint8Array}
 */
export const writeZip = (files, { mtime = new Date() } = {}) => {
  const encoder = new TextEncoder();
  const now = dosTime(mtime);
  const records = files.map(([name, data, { level = 6, raw = null } = {}]) => {
    if (raw) {
      return { nameBytes: raw.nameBytes, flags: raw.flags & ~0x8, method: raw.method, time: raw.time, date: raw.date, crc: raw.crc, compressedSize: raw.compressedSize, size: raw.size, body: raw.data };
    }
    const nameBytes = encoder.encode(name);
    const utf8 = nameBytes.length !== name.length;
    const body = level === 0 ? data : deflateSync(data, { level });
    return { nameBytes, flags: utf8 ? 0x800 : 0, method: level === 0 ? 0 : 8, time: now.time, date: now.date, crc: crc32(data), compressedSize: body.length, size: data.length, body };
  });
  let total = 22;
  for (const record of records) total += 30 + 46 + record.nameBytes.length * 2 + record.body.length;
  if (total > 0xffffffff || records.length > 0xfffe) throw new Error("zip이 너무 커요.");
  const out = new Uint8Array(total);
  const view = new DataView(out.buffer);
  let at = 0;
  const header = (signature, record, central, offset) => {
    view.setUint32(at, signature, true);
    at += 4;
    if (central) {
      view.setUint16(at, 20, true); // 만든 판
      at += 2;
    }
    view.setUint16(at, 20, true); // 풀 때 필요한 판
    view.setUint16(at + 2, record.flags, true);
    view.setUint16(at + 4, record.method, true);
    view.setUint16(at + 6, record.time, true);
    view.setUint16(at + 8, record.date, true);
    view.setUint32(at + 10, record.crc, true);
    view.setUint32(at + 14, record.compressedSize, true);
    view.setUint32(at + 18, record.size, true);
    view.setUint16(at + 22, record.nameBytes.length, true);
    view.setUint16(at + 24, 0, true); // 덧붙임 길이
    at += 26;
    if (central) {
      // 주석 길이, 디스크, 안 속성, 바깥 속성, 지역 머리 자리
      view.setUint16(at, 0, true);
      view.setUint16(at + 2, 0, true);
      view.setUint16(at + 4, 0, true);
      view.setUint32(at + 6, 0, true);
      view.setUint32(at + 10, offset, true);
      at += 14;
    }
    out.set(record.nameBytes, at);
    at += record.nameBytes.length;
  };
  for (const record of records) {
    record.offset = at;
    header(0x04034b50, record, false);
    out.set(record.body, at);
    at += record.body.length;
  }
  const centralStart = at;
  for (const record of records) header(0x02014b50, record, true, record.offset);
  const centralSize = at - centralStart;
  view.setUint32(at, 0x06054b50, true);
  view.setUint16(at + 4, 0, true);
  view.setUint16(at + 6, 0, true);
  view.setUint16(at + 8, records.length, true);
  view.setUint16(at + 10, records.length, true);
  view.setUint32(at + 12, centralSize, true);
  view.setUint32(at + 16, centralStart, true);
  view.setUint16(at + 20, 0, true);
  at += 22;
  return out.subarray(0, at);
};

/**
 * 문서 묶기. entries는 fflate zipSync와 같은 모양 { 이름: [바이트, { level, store }] } (그 차례대로 묶는다).
 * loaded: 읽을 때의 바이트(이름 → 바이트), raw: 읽은 zip의 readZipEntries 결과.
 * 읽은 바이트를 그대로 들고 있는 항목은 압축된 그대로 옮긴다. store: 꼭 압축하지 않고 넣어야 하는 항목 (HWPX mimetype).
 */
export const zipDocument = (entries, { loaded = null, raw = null, mtime = new Date() } = {}) =>
  writeZip(
    Object.entries(entries).map(([name, [data, options = {}]]) => {
      const entry = raw?.get(name);
      const same = !!entry && loaded?.get(name) === data && entry.size === data.length && !(options.store && entry.method !== 0);
      return [name, data, { level: options.level ?? 6, raw: same ? entry : null }];
    }),
    { mtime }
  );
