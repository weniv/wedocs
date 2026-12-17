// 한컴 한글이 열지 못하는 짜임을 저장 전에 바로잡는다.
//
// 칸이 하나도 없는 표 줄(<hp:tr/> 또는 <hp:tr></hp:tr>): 위·아래 칸을 세로로 합쳐 한 줄이 모두 위 칸에 덮이면
// rhwp는 그 줄을 빈 tr로 내보낸다. wedocs(rhwp)는 그대로 그리지만 한글 2022는 "파일을 읽거나 저장하는데
// 오류가 있습니다"를 띄우고 열지 않는다(2026-11-23 계약서, 표 하나만 남겨 가르며 한글로 확인).
// 빈 줄을 지우고 rowCnt를 줄이며, 그 줄을 가로지르던 병합 칸의 rowSpan을 하나 줄이고(칸 높이는 이미 합친 값),
// 아래 칸의 rowAddr와 cellzone 행 주소를 하나씩 당긴다. 보이는 모양은 같다.
// 고친 표의 그 자리만 글자 단위로 바꾸고 나머지 XML·zip 항목은 바이트 그대로 둔다.
import { unzipSync } from "fflate";
import { readZipEntries, zipDocument } from "../common/zip.js";

const TOKEN = /<hp:tbl\b[^>]*>|<\/hp:tbl>|<hp:tr>|<hp:tr\/>|<\/hp:tr>|<hp:tc\b[^>]*>|<\/hp:tc>/g;
const STORED = /\.(png|jpe?g|gif|zip)$/i;

/** 이 표(tbl 문자열) 바로 아래 항목의 [시작, 끝) 범위. kind: "tr" | "tc" */
const directRanges = (tbl, kind) => {
  const ranges = [];
  let depth = 0, start = null;
  for (const m of tbl.matchAll(TOKEN)) {
    const t = m[0];
    if (t.startsWith("<hp:tbl")) depth += 1;
    else if (t === "</hp:tbl>") depth -= 1;
    else if (depth !== 1) continue;
    else if (kind === "tr" && t === "<hp:tr/>") ranges.push([m.index, m.index + t.length]);
    else if (kind === "tr" && t === "<hp:tr>") start = m.index;
    else if (kind === "tr" && t === "</hp:tr>") ranges.push([start, m.index + t.length]);
    else if (kind === "tc" && t.startsWith("<hp:tc")) start = m.index;
    else if (kind === "tc" && t === "</hp:tc>") ranges.push([start, m.index + t.length]);
  }
  return ranges;
};

/** removed 줄을 뺀 뒤 칸 주소·병합과 cellzone을 고친다 */
const shiftCells = (tbl, removed) => {
  for (const [a, b] of directRanges(tbl, "tc").reverse()) {
    const cell = tbl.slice(a, b);
    // 칸 자신의 cellAddr·cellSpan은 칸의 subList(안쪽 표 포함)가 끝난 뒤에 있다
    const at = cell.lastIndexOf("</hp:subList>");
    if (at < 0) continue;
    let tail = cell.slice(at);
    const addr = /<hp:cellAddr colAddr="(\d+)" rowAddr="(\d+)"\/>/.exec(tail);
    const span = /<hp:cellSpan colSpan="(\d+)" rowSpan="(\d+)"\/>/.exec(tail);
    if (!addr || !span) continue;
    const row = Number(addr[2]), rows = Number(span[2]);
    if (row > removed) tail = tail.replace(addr[0], `<hp:cellAddr colAddr="${addr[1]}" rowAddr="${row - 1}"/>`);
    else if (row < removed && removed < row + rows) tail = tail.replace(span[0], `<hp:cellSpan colSpan="${span[1]}" rowSpan="${rows - 1}"/>`);
    tbl = tbl.slice(0, a) + cell.slice(0, at) + tail + tbl.slice(b);
  }
  const firstRow = tbl.indexOf("<hp:tr");
  const head = tbl.slice(0, firstRow).replace(
    /(<hp:cellzone startRowAddr=")(\d+)(" startColAddr="\d+" endRowAddr=")(\d+)"/g,
    (_, p1, s, p3, e) => {
      // 지운 줄 아래는 한 줄씩 당기고, 지운 줄에서 끝나던 영역은 그 위 줄에서 끝나게 한다
      const start = Number(s), end = Number(e);
      const nextStart = start > removed ? start - 1 : start;
      const nextEnd = end >= removed ? Math.max(nextStart, end - 1) : end;
      return `${p1}${nextStart}${p3}${nextEnd}"`;
    },
  );
  return head + tbl.slice(firstRow);
};

const fixTable = (tbl, report) => {
  const rows = directRanges(tbl, "tr");
  const empty = rows.map(([a, b], index) => (tbl.slice(a, b).includes("<hp:tc") ? -1 : index)).filter((index) => index >= 0);
  if (!empty.length) return tbl;
  const id = /\bid="([^"]*)"/.exec(tbl)?.[1] ?? "";
  for (const index of empty.reverse()) {
    const [a, b] = rows[index];
    tbl = shiftCells(tbl.slice(0, a) + tbl.slice(b), index);
    tbl = tbl.replace(/rowCnt="(\d+)"/, (_, n) => `rowCnt="${Number(n) - 1}"`);
    report.push({ table: id, row: index });
  }
  return tbl;
};

/** 구역 XML 문자열에서 빈 표 줄을 없앤다. { xml, removed: [{ table, row }] } */
export const removeEmptyTableRows = (xml) => {
  const removed = [];
  if (!xml.includes("<hp:tr/>") && !xml.includes("<hp:tr></hp:tr>")) return { xml, removed };
  const stack = [], tables = [];
  for (const m of xml.matchAll(/<hp:tbl\b[^>]*>|<\/hp:tbl>/g)) {
    if (m[0].startsWith("</")) tables.push([stack.pop(), m.index + m[0].length]);
    else stack.push(m.index);
  }
  // 뒤쪽(안쪽 포함) 표부터 고치면 앞쪽 위치가 흔들리지 않는다
  tables.sort((x, y) => y[0] - x[0]);
  for (const [a, b] of tables) {
    const before = xml.slice(a, b);
    const after = fixTable(before, removed);
    if (after !== before) xml = xml.slice(0, a) + after + xml.slice(b);
  }
  return { xml, removed };
};

const decoder = new TextDecoder();
const encoder = new TextEncoder();

/** HWPX 바이트를 한글이 열 수 있게 고친다. 고칠 것이 없으면 같은 바이트를 돌려준다. */
export const hancomSafeBytes = (bytes) => {
  const input = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let files;
  try { files = unzipSync(input); } catch { return { bytes: input, removed: [] }; }
  const removed = [];
  const changed = new Map();
  for (const [name, data] of Object.entries(files)) {
    if (!/^Contents\/section\d+\.xml$/.test(name)) continue;
    const result = removeEmptyTableRows(decoder.decode(data));
    if (!result.removed.length) continue;
    changed.set(name, encoder.encode(result.xml));
    removed.push(...result.removed.map((item) => ({ ...item, section: name })));
  }
  if (!changed.size) return { bytes: input, removed };
  const loaded = new Map(Object.entries(files));
  const entries = {};
  if (files.mimetype) entries.mimetype = [files.mimetype, { level: 0, store: true }];
  for (const [name, data] of Object.entries(files)) {
    if (name === "mimetype") continue;
    entries[name] = [changed.get(name) ?? data, { level: STORED.test(name) ? 0 : 6 }];
  }
  return { bytes: zipDocument(entries, { loaded, raw: readZipEntries(input) }), removed };
};
