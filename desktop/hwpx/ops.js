// AI(MCP)와 앱이 함께 쓰는 문서 편집 명령.
//
// 명령은 HwpxDocument를 직접 고치고 사람이 읽을 결과 글을 돌려준다. 앱에 열린 문서는 화면이 이 명령을 그 자리에서
// 실행하고 고친 곳을 보여 준다(renderer의 AI 편집), 열려 있지 않은 문서는 MCP 서버가 파일에 실행한다. 둘이 같은 코드다.
//
// 자리 가리키기: 본문 맨 위 문단과 표를 차례로 "블록"이라 부르고 1부터 번호를 매긴다 (read_document가 보여 주는 [번호]).
// 표는 따로 "표 1, 표 2 …"로도 부른다. 칸은 행·열 1부터.
import { child, cloneNode, elements, findAll } from "../common/xml.js";
import { OpError, prepareFieldValues } from "../common/commands.js";
import { checkParagraphLook, checkTextLook } from "../common/formatInput.js";
import { manyMessage, notFoundMessage } from "../common/findHints.js";
import { borderReading, columnRatio, describeCellBorder, everyCell, paddingUnits, planCellBorders, resolveCells } from "../common/cells.js";
import { acceptsTableRowValues, prepareTableRows, validateTableRowCells } from "../common/tableRows.js";
import { collectTableReading, prepareTableReading, tableCellInRows, tableParagraphLines } from "../common/tableReading.js";
import { findTextRanges, sliceTextContext } from "../common/textSearch.js";
import {
  cellAt,
  cellParagraphs,
  cellSubList,
  dropLayout,
  firstTextCharPr,
  inlineText,
  lastCharPr,
  makeParagraph,
  paragraphItems,
  blockLikeText,
  paragraphTables,
  paragraphText,
  paragraphTextBoxes,
  rebuildParagraph,
  tableGrid,
  tableOnlyTables,
  textToItems,
} from "./text.js";
import { markdownInline, markdownToBlocks } from "../common/markdown.js";
import { imageInfo } from "../common/image.js";
import { makePicture, pictureSize, patchPicture, pictureLayout } from "./picture.js";
import { checkPictureArgs, collectWithTrail, pictureNumber, planZOrder } from "../common/pictures.js";

export { OpError };

// ── 블록 ──────────────────────────────────────────────────────────────

/** 본문의 블록들: [{ index, section, p, kind: "paragraph"|"table", tbl? }] */
export const listBlocks = (doc) => {
  const blocks = [];
  doc.sections.forEach((section, sectionIndex) => {
    for (const p of elements(section.xml.root, "hp:p")) {
      const tables = tableOnlyTables(p);
      if (tables) for (const tbl of tables) blocks.push({ index: blocks.length + 1, section: sectionIndex, p, kind: "table", tbl });
      else blocks.push({ index: blocks.length + 1, section: sectionIndex, p, kind: "paragraph" });
    }
  });
  return blocks;
};

/** 본문 맨 위의 표들 (글과 함께 있는 표도 차례대로) */
export const listTables = (doc) => {
  const tables = [];
  for (const block of listBlocks(doc)) {
    if (block.kind === "table") tables.push({ number: tables.length + 1, block: block.index, tbl: block.tbl, p: block.p });
    else for (const tbl of paragraphTables(block.p)) tables.push({ number: tables.length + 1, block: block.index, tbl, p: block.p });
  }
  return tables;
};

const blockAt = (doc, index) => {
  const blocks = listBlocks(doc);
  const block = blocks[Number(index) - 1];
  if (!block) throw new OpError(`블록 ${index}이(가) 없어요. 블록은 1~${blocks.length}번이에요 (read_document로 확인).`);
  return { block, blocks };
};

/** block으로 좁혔는데 그 블록이 없을 때의 오류 글 */
const missingBlock = (doc, index) => `블록 ${index}이(가) 없어요. 블록은 1~${listBlocks(doc).length}번이에요 (read_document로 확인).`;

/** 표 칸 안에 든 표들 (칸 차례, 한 단계만). 안쪽 표 번호 "1-2"의 2가 이 차례다 */
const innerTables = (tbl) => tableGrid(tbl).rows.flatMap((row) => row.cells.flatMap((cell) => cellParagraphs(cell.tc).flatMap((p) => paragraphTables(p))));

/** 표 번호 → 표. 안쪽 표는 "1-2"(표 1의 둘째 안쪽 표), "1-2-1"처럼 */
const tableAt = (doc, number) => {
  const tables = listTables(doc);
  const id = String(number ?? "").trim();
  if (!/^\d+(-\d+)*$/.test(id)) throw new OpError(`표 번호는 1, 2 … 또는 안쪽 표면 '1-2'처럼 주세요 (받은 것: ${id || "없음"}).`);
  const [top, ...path] = id.split("-").map(Number);
  const table = tables[top - 1];
  if (!table) throw new OpError(tables.length ? `표 ${top}이(가) 없어요. 표는 1~${tables.length}번이에요.` : "이 문서에는 표가 없어요.");
  let tbl = table.tbl;
  let at = String(top);
  for (const k of path) {
    const inner = innerTables(tbl);
    if (!inner[k - 1]) throw new OpError(`표 ${at}에 안쪽 표 ${k}이(가) 없어요${inner.length ? ` (안쪽 표는 ${at}-1~${at}-${inner.length})` : " (안쪽 표가 없어요)"}.`);
    tbl = inner[k - 1];
    at = `${at}-${k}`;
  }
  return path.length ? { ...table, tbl, number: id } : table;
};

const sectionOf = (doc, block) => doc.sections[block.section].xml.root;

// ── 용지 ──────────────────────────────────────────────────────────────

/** 구역의 용지 크기·여백 (HWPUNIT) */
export const pageOf = (sectionRoot) => {
  const secPr = findAll(sectionRoot, "hp:secPr")[0];
  const pagePr = child(secPr, "hp:pagePr");
  const margin = child(pagePr, "hp:margin");
  const n = (value, fallback) => (Number.isFinite(Number(value)) ? Number(value) : fallback);
  let width = n(pagePr?.attrs.width, 59528);
  let height = n(pagePr?.attrs.height, 84186);
  // landscape="NARROWLY"는 가로 방향 (너비·높이를 바꿔 쓴다)
  if (pagePr?.attrs.landscape === "NARROWLY") [width, height] = [height, width];
  return {
    width,
    height,
    left: n(margin?.attrs.left, 8504),
    right: n(margin?.attrs.right, 8504),
    top: n(margin?.attrs.top, 5668),
    bottom: n(margin?.attrs.bottom, 4252),
    header: n(margin?.attrs.header, 4252),
    footer: n(margin?.attrs.footer, 4252),
    gutter: n(margin?.attrs.gutter, 0),
  };
};
export const bodyWidth = (page) => page.width - page.left - page.right - page.gutter;

// ── 글 모양 고르기 ─────────────────────────────────────────────────────

/** 가장 많이 쓴 글자 모양 (본문 글자) */
const commonCharPr = (doc) => {
  const counts = new Map();
  for (const section of doc.sections) {
    for (const p of findAll(section.xml.root, "hp:p")) {
      for (const item of paragraphItems(p)) {
        if (item.type === "text") counts.set(item.charPr, (counts.get(item.charPr) || 0) + item.text.length);
      }
    }
  }
  let best = null;
  for (const [id, count] of counts) if (!best || count > best[1]) best = [id, count];
  return best ? best[0] : "0";
};

/** 새 문단이 물려받을 문단 모양. '문단 앞에서 쪽 나눔'은 그 문단만의 것이라 뺀다 (넣은 문단마다 새 쪽이 되지 않게) */
const sameWithoutBreak = (doc, paraPr) => (doc.header.paraPr(paraPr)?.pageBreakBefore ? String(doc.header.ensureParaPr(paraPr, { pageBreakBefore: false })) : paraPr);

/** 본문 문단의 모양 (스타일 "바탕글"/"본문"이나 가장 많이 쓴 모양) */
const CENTERED = new Set(["CENTER", "RIGHT"]);
const bodyFormat = (doc) => {
  const normal = doc.header.style(0);
  const charPr = commonCharPr(doc);
  const paragraphs = listBlocks(doc).filter((block) => block.kind === "paragraph" && paragraphText(block.p).trim());
  // 가장 많이 쓴 글자 모양을 쓰는 문단의 문단 모양
  // 가운데·오른쪽 정렬 문단은 본보기로 쓰지 않는다 (새 본문이 정렬을 물려받지 않게)
  const sample = paragraphs.find((block) => firstTextCharPr(block.p) === charPr && !CENTERED.has(doc.header.paraPr(block.p.attrs.paraPrIDRef)?.align));
  return {
    paraPr: sameWithoutBreak(doc, sample?.p.attrs.paraPrIDRef ?? String(normal?.paraPr ?? 0)),
    style: sample?.p.attrs.styleIDRef ?? "0",
    charPr,
  };
};

/** 문단들에서 글자를 가장 많이 쓴 글자 모양 */
const dominantCharPr = (paragraphs) => {
  const counts = new Map();
  for (const p of paragraphs) for (const item of paragraphItems(p)) if (item.type === "text") counts.set(item.charPr, (counts.get(item.charPr) || 0) + item.text.length);
  let best = null;
  for (const [id, count] of counts) if (!best || count > best[1]) best = [id, count];
  return best ? best[0] : null;
};

const BULLET = /^\s*([•·○◦●\-–□■▪◇◆※▶▷]|\d{1,2}[.)]|[가-하][.)])\s+/;

/**
 * 문서에 이미 있는 제목·목록 모양. 새로 넣는 제목·목록이 문서와 같은 모양을 쓰게 한다.
 * headings: 굵거나 본문보다 큰 짧은 문단을 글자 크기 큰 차례로 (1단계 = 가장 큼)
 * bullets: 목록 기호로 시작하는 문단의 기호와 모양
 */
const documentLooks = (doc) => {
  const body = bodyFormat(doc);
  const bodySize = doc.header.charPr(body.charPr)?.size || 10;
  const bySize = new Map();
  const bullets = [];
  for (const block of listBlocks(doc)) {
    if (block.kind !== "paragraph") continue;
    const text = paragraphText(block.p).trim();
    if (!text) continue;
    const format = formatOfParagraph(doc, block.p);
    const look = doc.header.charPr(format.charPr);
    const bullet = text.match(BULLET);
    if (bullet && !/^\d|^[가-하]/.test(bullet[1])) {
      bullets.push({ marker: bullet[1], format });
      continue;
    }
    if (!look || text.length > 60) continue;
    if (look.size > bodySize || (look.bold && !doc.header.charPr(body.charPr)?.bold)) {
      if (!bySize.has(look.size)) bySize.set(look.size, format);
    }
  }
  const headings = [...bySize.entries()].sort((a, b) => b[0] - a[0]).map(([size, format]) => ({ size, format }));
  return { body, headings, bullets };
};

const formatOfParagraph = (doc, p) => ({ paraPr: sameWithoutBreak(doc, p.attrs.paraPrIDRef ?? "0"), style: p.attrs.styleIDRef ?? "0", charPr: firstTextCharPr(p) });

/** 토막 줄(굵게·기울임 등) → 문단 항목. 글자 모양은 바탕 모양을 고쳐 만든다 */
const runsToItems = (doc, runs, baseCharPr) =>
  runs.flatMap((run) => {
    const patch = {};
    if (run.bold) patch.bold = true;
    if (run.italic) patch.italic = true;
    if (run.strike) patch.strike = true;
    if (run.underline) patch.underline = true;
    if (run.code) patch.font = "굴림체";
    const charPr = Object.keys(patch).length ? String(doc.header.ensureCharPr(baseCharPr, patch)) : String(baseCharPr);
    return textToItems(run.text, charPr);
  });

// ── 표 만들기 ─────────────────────────────────────────────────────────

let tableSerial = 0;
const newObjectId = () => String(1_000_000_000 + ((Date.now() % 1_000_000_000) + (tableSerial += 7919)) % 1_000_000_000);

const cellXml = ({ row, col, width, height = 282, borderFill, paragraphs, vertAlign = "CENTER", header = false }) => ({
  name: "hp:tc",
  attrs: { name: "", header: header ? "1" : "0", hasMargin: "0", protect: "0", editable: "0", dirty: "0", borderFillIDRef: String(borderFill) },
  children: [
    {
      name: "hp:subList",
      attrs: { id: "", textDirection: "HORIZONTAL", lineWrap: "BREAK", vertAlign, linkListIDRef: "0", linkListNextIDRef: "0", textWidth: "0", textHeight: "0", hasTextRef: "0", hasNumRef: "0" },
      children: paragraphs,
    },
    { name: "hp:cellAddr", attrs: { colAddr: String(col), rowAddr: String(row) }, children: [] },
    { name: "hp:cellSpan", attrs: { colSpan: "1", rowSpan: "1" }, children: [] },
    { name: "hp:cellSz", attrs: { width: String(width), height: String(height) }, children: [] },
    { name: "hp:cellMargin", attrs: { left: "510", right: "510", top: "141", bottom: "141" }, children: [] },
  ],
});

/**
 * 새 표 문단. rows: 칸마다 토막 줄 [[runs]] (첫 행이 머리 행이면 header: true)
 */
const buildTableParagraph = (doc, { rows, header = true, width, format, align = [], widths: ratio }) => {
  const colCount = Math.max(1, ...rows.map((row) => row.length));
  const borderFill = doc.header.ensureBorderFill({ border: "SOLID", width: "0.12 mm" });
  // 머리 행: 옅은 회색 바탕 (흑백 인쇄에도 무난하게)
  const headerFill = header ? doc.header.ensureBorderFill({ border: "SOLID", width: "0.12 mm", fill: "#EDEDED" }) : borderFill;
  const tableWidth = Math.max(2000, width - 566);
  // 열 너비는 글 길이에 맞춘다 (가장 긴 칸 기준, 너무 좁거나 넓지 않게)
  const lengthOf = (runs) => Math.max(...splitRunsByLine(runs || []).map((line) => line.reduce((sum, run) => sum + [...run.text].reduce((n, ch) => n + (ch.charCodeAt(0) > 0x2e80 ? 2 : 1), 0), 0)), 0);
  const weights = ratio ? columnRatio(ratio, colCount) : Array.from({ length: colCount }, (_, col) => Math.min(60, Math.max(8, ...rows.map((row) => lengthOf(row[col])))));
  const total = weights.reduce((sum, value) => sum + value, 0);
  const widths = weights.map((value) => Math.floor((tableWidth * value) / total));
  widths[colCount - 1] = tableWidth - widths.slice(0, -1).reduce((sum, value) => sum + value, 0);
  const centerPara = String(doc.header.ensureParaPr(format.paraPr, { align: "CENTER", indent: 0, left: 0, right: 0, prev: 0, next: 0 }));
  const bodyPara = String(doc.header.ensureParaPr(format.paraPr, { indent: 0, left: 0, right: 0, prev: 0, next: 0 }));
  const rightPara = String(doc.header.ensureParaPr(format.paraPr, { align: "RIGHT", indent: 0, left: 0, right: 0, prev: 0, next: 0 }));
  const trs = rows.map((cells, rowIndex) => {
    const isHeader = header && rowIndex === 0;
    const tcs = [];
    for (let col = 0; col < colCount; col += 1) {
      const runs = cells[col] || [];
      const base = isHeader ? String(doc.header.ensureCharPr(format.charPr, { bold: true })) : format.charPr;
      const alignment = isHeader ? "center" : align[col];
      const paraPr = alignment === "center" ? centerPara : alignment === "right" ? rightPara : bodyPara;
      const lines = splitRunsByLine(runs);
      const paragraphs = lines.map((line) => makeParagraph({ paraPr, style: format.style, charPr: base, items: runsToItems(doc, line, base) }));
      tcs.push(
        cellXml({
          row: rowIndex,
          col,
          width: widths[col],
          borderFill: isHeader ? headerFill : borderFill,
          paragraphs,
          header: isHeader,
        })
      );
    }
    return { name: "hp:tr", attrs: {}, children: tcs };
  });
  const tbl = {
    name: "hp:tbl",
    attrs: {
      id: newObjectId(),
      zOrder: "0",
      numberingType: "TABLE",
      textWrap: "TOP_AND_BOTTOM",
      textFlow: "BOTH_SIDES",
      lock: "0",
      dropcapstyle: "None",
      pageBreak: "CELL",
      repeatHeader: header ? "1" : "0",
      rowCnt: String(rows.length),
      colCnt: String(colCount),
      cellSpacing: "0",
      borderFillIDRef: String(borderFill),
      noAdjust: "0",
    },
    children: [
      { name: "hp:sz", attrs: { width: String(tableWidth), widthRelTo: "ABSOLUTE", height: String(282 * rows.length), heightRelTo: "ABSOLUTE", protect: "0" }, children: [] },
      {
        name: "hp:pos",
        attrs: { treatAsChar: "0", affectLSpacing: "0", flowWithText: "1", allowOverlap: "0", holdAnchorAndSO: "0", vertRelTo: "PARA", horzRelTo: "PARA", vertAlign: "TOP", horzAlign: "LEFT", vertOffset: "0", horzOffset: "0" },
        children: [],
      },
      { name: "hp:outMargin", attrs: { left: "283", right: "283", top: "283", bottom: "283" }, children: [] },
      { name: "hp:inMargin", attrs: { left: "510", right: "510", top: "141", bottom: "141" }, children: [] },
      ...trs,
    ],
  };
  return makeParagraph({ paraPr: bodyPara, style: format.style, charPr: format.charPr, items: [{ type: "object", el: tbl, charPr: format.charPr }] });
};

/** 토막 줄을 줄 바꿈(\n)마다 나눈다 (칸 안의 줄은 문단으로) */
const splitRunsByLine = (runs) => {
  const lines = [[]];
  for (const run of runs) {
    const parts = run.text.split("\n");
    parts.forEach((part, index) => {
      if (index > 0) lines.push([]);
      if (part) lines[lines.length - 1].push({ ...run, text: part });
    });
  }
  return lines;
};

// ── 설계도 → 문단 ─────────────────────────────────────────────────────

const HEADING_GROW = { 1: 6, 2: 4, 3: 2, 4: 1, 5: 0, 6: 0 };

/**
 * 마크다운 설계도들 → 문단(hp:p)들
 * @param {object} format 본문 문단 모양 { paraPr, style, charPr }
 */
const blocksToParagraphs = (doc, blocks, { format, width, headingFont = null, looks = null }) => {
  const out = [];
  const body = doc.header.charPr(format.charPr);
  const bodySize = body?.size || 10;
  for (const block of blocks) {
    switch (block.kind) {
      case "heading": {
        const level = Math.min(6, block.level || 1);
        // 한글은 표 다음 문단의 '문단 위'를 그리지 않아 제목이 표에 붙는다. 표의 아래 바깥 여백으로 띄운다
        const above = blocks[blocks.indexOf(block) - 1]?.kind === "table" ? findAll(out.at(-1), "hp:outMargin")[0] : null;
        if (above) above.attrs.bottom = "1000";
        // # → 문서의 가장 큰 제목 모양, ## → 그다음 … (문서에 단계가 모자라면 가장 작은 제목 모양)
        const existing = looks?.headings.length ? looks.headings[Math.min(looks.headings.length - 1, level - 1)] : null;
        if (existing) {
          out.push(makeParagraph({ paraPr: existing.format.paraPr, style: existing.format.style, charPr: existing.format.charPr, items: runsToItems(doc, block.runs, existing.format.charPr) }));
          break;
        }
        const charPr = String(doc.header.ensureCharPr(format.charPr, { bold: true, size: bodySize + HEADING_GROW[level], ...(headingFont ? { font: headingFont } : {}) }));
        const paraPr = String(doc.header.ensureParaPr(format.paraPr, { prev: level <= 2 ? 1200 : 800, next: 400, indent: 0, keepWithNext: true }));
        out.push(makeParagraph({ paraPr, style: format.style, charPr, items: runsToItems(doc, block.runs, charPr) }));
        break;
      }
      case "list": {
        const level = Math.min(3, block.level || 0);
        const sample = !block.ordered && level === 0 ? looks?.bullets[0] : null;
        if (sample) {
          // 문서의 목록 기호와 모양을 따른다
          const items = [...textToItems(`${sample.marker} `, sample.format.charPr), ...runsToItems(doc, block.runs, sample.format.charPr)];
          out.push(makeParagraph({ paraPr: sample.format.paraPr, style: sample.format.style, charPr: sample.format.charPr, items }));
          break;
        }
        const paraPr = String(doc.header.ensureParaPr(format.paraPr, { left: 1200 + level * 1600, indent: -1200 }));
        const items = [...textToItems(`${block.marker} `, format.charPr), ...runsToItems(doc, block.runs, format.charPr)];
        out.push(makeParagraph({ paraPr, style: format.style, charPr: format.charPr, items }));
        break;
      }
      case "quote": {
        const paraPr = String(doc.header.ensureParaPr(format.paraPr, { left: 2000 }));
        const charPr = String(doc.header.ensureCharPr(format.charPr, { color: "#555555" }));
        out.push(makeParagraph({ paraPr, style: format.style, charPr, items: runsToItems(doc, block.runs, charPr) }));
        break;
      }
      case "code": {
        const charPr = String(doc.header.ensureCharPr(format.charPr, { font: "굴림체", size: Math.max(8, bodySize - 1) }));
        const paraPr = String(doc.header.ensureParaPr(format.paraPr, { align: "LEFT", left: 800, lineSpacing: 130 }));
        for (const line of block.text.split("\n")) out.push(makeParagraph({ paraPr, style: format.style, charPr, items: textToItems(line, charPr) }));
        break;
      }
      case "table":
        out.push(buildTableParagraph(doc, { rows: [block.header, ...block.rows], header: true, width, format, align: block.align || [] }));
        break;
      case "pageBreak":
        out.push(makeParagraph({ paraPr: format.paraPr, style: format.style, charPr: format.charPr, pageBreak: true }));
        break;
      case "rule":
        out.push(makeParagraph({ paraPr: format.paraPr, style: format.style, charPr: format.charPr }));
        break;
      default:
        out.push(makeParagraph({ paraPr: format.paraPr, style: format.style, charPr: format.charPr, items: runsToItems(doc, block.runs || [], format.charPr) }));
    }
  }
  // 쪽 나누기 다음 문단이 쪽을 나눈다 (한글은 문단의 pageBreak 속성으로 나눈다)
  for (let i = 0; i < out.length; i += 1) {
    if (out[i].attrs.pageBreak === "1" && !paragraphText(out[i]) && out[i + 1]) {
      out[i + 1].attrs.pageBreak = "1";
      out.splice(i, 1);
      i -= 1;
    }
  }
  return out;
};

/** 구역이 표로 끝나면 뒤에 빈 문단을 둔다 (표 뒤에 글을 이어 쓸 자리) */
const ensureTrailingParagraph = (root, format) => {
  const paragraphs = elements(root, "hp:p");
  const last = paragraphs[paragraphs.length - 1];
  if (last && tableOnlyTables(last)) root.children.push(makeParagraph({ paraPr: format.paraPr, style: format.style, charPr: format.charPr }));
};

// ── 읽기 ──────────────────────────────────────────────────────────────

const clip = (text, max) => (text.length > max ? `${text.slice(0, max)}…` : text);

/** 누름틀(필드) 목록: [{ id, name, direction, text, block }] */
export const listFields = (doc) => {
  const fields = [];
  const blocks = listBlocks(doc);
  const inheritedLocks = new WeakSet();
  const scanLocks = (node, active) => {
    if (!node || typeof node !== "object" || !node.name) return;
    // 표 칸·글상자의 문단은 별도 흐름이다. 바깥 잠금은 물려받되 안쪽 잠금은 밖으로 새지 않는다.
    const locks = node.name === "hp:subList" ? new Set(active) : active;
    if (node.name === "hp:fieldBegin") {
      if (locks.size) inheritedLocks.add(node);
      if (/^(?:0|false)$/i.test(node.attrs.editable || "")) locks.add(node.attrs.id);
    } else if (node.name === "hp:fieldEnd") locks.delete(node.attrs.beginIDRef);
    for (const item of node.children || []) scanLocks(item, locks);
  };
  for (const section of doc.sections) scanLocks(section.xml.root, new Set());
  const visitParagraph = (p, blockIndex, where) => {
    const items = paragraphItems(p);
    items.forEach((item, index) => {
      if (item.type !== "object" || item.el.name !== "hp:ctrl") return;
      const begin = child(item.el, "hp:fieldBegin");
      if (!begin) return;
      const endIndex = items.findIndex((other, at) => at > index && other.type === "object" && child(other.el, "hp:fieldEnd")?.attrs.beginIDRef === begin.attrs.id);
      const between = items.slice(index + 1, endIndex < 0 ? items.length : endIndex);
      const params = child(begin, "hp:parameters");
      const direction = elements(params, "hp:stringParam").find((param) => param.attrs.name === "Direction");
      fields.push({
        id: begin.attrs.id,
        type: begin.attrs.type || "",
        readOnly: begin.attrs.type !== "CLICK_HERE" || /^(?:0|false)$/i.test(begin.attrs.editable || "") || inheritedLocks.has(begin),
        readOnlyReason: begin.attrs.type !== "CLICK_HERE" ? "클릭하여 입력하는 누름틀이 아니에요" : inheritedLocks.has(begin) ? "상위 필드에서 입력을 잠갔어요" : "문서에서 입력을 잠갔어요",
        name: begin.attrs.name || "",
        direction: direction ? direction.children.filter((text) => typeof text === "string").join("") : "",
        text: between.map((other) => (other.type === "text" ? other.text : other.type === "inline" ? inlineText(other.el) : "")).join(""),
        block: blockIndex,
        where,
        p,
        begin,
      });
    });
    for (const tbl of paragraphTables(p)) visitTable(tbl, blockIndex, where);
    paragraphTextBoxes(p).forEach((subList, index) => {
      for (const inner of elements(subList, "hp:p")) visitParagraph(inner, blockIndex, `${where ? `${where} ` : ""}글상자${index + 1}`);
    });
  };
  const visitTable = (tbl, blockIndex, where) => {
    for (const row of tableGrid(tbl).rows) for (const cell of row.cells) for (const inner of cell.paragraphs) visitParagraph(inner, blockIndex, `${where ? `${where} ` : ""}칸(${cell.row + 1},${cell.col + 1})`);
  };
  // 표만 든 문단은 표마다 블록이 따로라 그 블록의 표만 돈다 (같은 누름틀을 두 번 세지 않게)
  for (const block of blocks) {
    if (block.kind === "table") visitTable(block.tbl, block.index, "");
    else visitParagraph(block.p, block.index, "");
  }
  return fields;
};

const charSummary = (doc, charPrId, bodyId) => {
  if (String(charPrId) === String(bodyId)) return "";
  const style = doc.header.charPr(charPrId);
  if (!style) return "";
  const parts = [];
  if (style.size !== doc.header.charPr(bodyId)?.size) parts.push(`${style.size}pt`);
  if (style.bold) parts.push("굵게");
  if (style.italic) parts.push("기울임");
  if (style.underline) parts.push("밑줄");
  if (style.textColor && style.textColor.toUpperCase() !== "#000000") parts.push(style.textColor);
  return parts.join(" ");
};

const ALIGN_NAMES = { CENTER: "가운데", RIGHT: "오른쪽", LEFT: "왼쪽", DISTRIBUTE: "배분" };

/** 표를 글로 (행마다 한 줄, 칸은 | 로) */
const tableLines = (tbl, { indent = "    ", maxCell = 200, id = null } = {}) => {
  const grid = tableGrid(tbl);
  const lines = [];
  let inner = 0;
  for (const row of grid.rows) {
    const cells = row.cells.map((cell) => {
      const text = cellParagraphs(cell.tc)
        .map((p) => {
          const own = paragraphText(p);
          const nested = paragraphTables(p).map((table) => {
            inner += 1;
            return `[안쪽 표 ${id !== null ? `${id}-${inner} ` : ""}${tableGrid(table).rowCount}×${tableGrid(table).colCount}]`;
          });
          return [own, ...nested].filter(Boolean).join(" ");
        })
        .join(" / ");
      const span = cell.rowSpan > 1 || cell.colSpan > 1 ? ` (합침 ${cell.rowSpan}×${cell.colSpan})` : "";
      const shown = clip(text, maxCell);
      const hidden = shown.length < text.length ? (text.match(/\[안쪽 표 [^\]]+\]/g) || []).filter((label) => !shown.includes(label)) : [];
      return `(${cell.row + 1},${cell.col + 1})${span} ${[shown, ...hidden].join(" ") || "(빈 칸)"}`;
    });
    lines.push(`${indent}${cells.join(" | ")}`);
  }
  return lines;
};

/**
 * 표 하나를 칸 글 전체로 읽는다 (read_document에서 칸 글이 길어 잘렸을 때). 칸 안 문단은 한 줄씩, 안쪽 표도 풀어 보인다.
 * @param {{ table: number }} options
 */
const tableReading = (doc, args) => {
  const { table, include_format: includeFormat = false } = args;
  const found = tableAt(doc, table);
  const grid = tableGrid(found.tbl), range = prepareTableReading(args, grid.rowCount);
  const tableId = String(table).trim().split("-").map(Number).join("-");
  const visit = function* (tbl, indent, id, selectedRows = null) {
    let count = 0;
    const borders = includeFormat ? borderReading(new Map(tableGrid(tbl).rows.flatMap((row) => row.cells.map((cell) => [cell.tc, describeCellBorder(doc.header.borderFill(cell.tc.attrs.borderFillIDRef))])))) : null;
    if (borders?.common) yield `${indent}(이 표 칸은 대개 ${borders.common}. 다른 칸에만 테두리를 적어요)`;
    for (const row of tableGrid(tbl).rows) {
      for (const cell of row.cells) {
        const selected = !selectedRows || tableCellInRows(cell, selectedRows);
        const paragraphs = cellParagraphs(cell.tc);
        const meaningful = selected && paragraphs.some(p => paragraphText(p).trim() || paragraphTables(p).length);
        if (selected) {
          const span = cell.rowSpan > 1 || cell.colSpan > 1 ? ` (합침 ${cell.rowSpan}×${cell.colSpan})` : "";
          const first = paragraphs[0];
          const cp = first && doc.header.charPr(dominantCharPr(paragraphs) ?? firstTextCharPr(first));
          const pp = first && doc.header.paraPr(first.attrs.paraPrIDRef ?? "0");
          const border = borders ? borders.of(cell.tc) : "";
          const format = includeFormat ? ` [${cp?.size ?? 10}pt, 정렬 ${(pp?.align || "JUSTIFY").toLowerCase()}, 세로 ${(child(cell.tc, "hp:subList")?.attrs.vertAlign || "CENTER").toLowerCase()}${border ? `, ${border}` : ""}]` : "";
          yield `${indent}(${cell.row + 1},${cell.col + 1})${span}${format}`;
          if (!meaningful) yield `${indent}  (빈 칸)`;
        }
        for (const p of paragraphs) {
          if (selected && meaningful) for (const line of tableParagraphLines(paragraphText(p))) yield `${indent}  ${line}`;
          for (const inner of paragraphTables(p)) {
            count += 1;
            if (selected) {
              const innerGrid = tableGrid(inner);
              yield `${indent}  [안쪽 표 ${id}-${count} (${innerGrid.rowCount}행 × ${innerGrid.colCount}열)]`;
              yield* visit(inner, `${indent}    `, `${id}-${count}`);
            }
          }
        }
      }
    }
  };
  const lines = function* () {
    yield `표 ${tableId} (${grid.rowCount}행 × ${grid.colCount}열, 블록 ${found.block}) — 칸마다 (행,열) 다음 줄부터 칸 안 문단이 한 줄씩`;
    yield* visit(found.tbl, "", tableId, range);
  };
  return { lines: lines(), table: tableId, range };
};

/** 원본 전체 읽기와 페이지 읽기는 같은 줄 생성기를 사용한다. */
export const readTable = (doc, args) => [...tableReading(doc, args).lines].join("\n");
export const readTablePage = (doc, args) => {
  const reading = tableReading(doc, args);
  return { ...collectTableReading(reading.lines, reading.range), table: reading.table, ...reading.range };
};

/**
 * 문서를 블록 번호와 함께 읽는다.
 * @param {{ from?: number, to?: number, maxChars?: number }} options
 */
export const readDocument = (doc, { from = 1, to = Infinity, maxChars = 60000 } = {}) => {
  const blocks = listBlocks(doc);
  const tables = listTables(doc);
  const bodyId = commonCharPr(doc);
  const lines = [];
  let tableNumber = 0;
  const tableNumberOf = new Map(tables.map((table) => [table.tbl, table.number]));
  for (const block of blocks) {
    if (block.kind === "table") tableNumber = tableNumberOf.get(block.tbl);
    if (block.index < from || block.index > to) continue;
    if (block.kind === "table") {
      const grid = tableGrid(block.tbl);
      lines.push(`[${block.index}] 표 ${tableNumber} (${grid.rowCount}행 × ${grid.colCount}열)`);
      lines.push(...tableLines(block.tbl, { id: tableNumber }));
      continue;
    }
    const p = block.p;
    const text = paragraphText(p);
    const style = doc.header.style(p.attrs.styleIDRef ?? 0);
    const para = doc.header.paraPr(p.attrs.paraPrIDRef ?? 0);
    const notes = [];
    if (style && style.id !== 0) notes.push(style.name);
    const look = charSummary(doc, firstTextCharPr(p), bodyId);
    if (look) notes.push(look);
    if (para && ALIGN_NAMES[para.align]) notes.push(ALIGN_NAMES[para.align]);
    if (p.attrs.pageBreak === "1") notes.push("쪽 나눔");
    const label = notes.length ? `(${notes.join(", ")}) ` : "";
    lines.push(`[${block.index}] ${label}${text.replace(/\n/g, "⏎") || "(빈 문단)"}`);
    paragraphTextBoxes(p).forEach((subList, index) => {
      const boxText = elements(subList, "hp:p").map((inner) => blockLikeText(inner)).filter(Boolean).join(" / ");
      if (boxText) lines.push(`    글상자${index + 1}: ${boxText.replace(/\n/g, "⏎")}`);
    });
    for (const tbl of paragraphTables(p)) {
      const number = tableNumberOf.get(tbl);
      const grid = tableGrid(tbl);
      lines.push(`    표 ${number} (${grid.rowCount}행 × ${grid.colCount}열, 이 문단 안)`);
      lines.push(...tableLines(tbl, { indent: "      ", id: number }));
    }
  }
  let text = lines.join("\n");
  if (text.length > maxChars) text = `${text.slice(0, maxChars)}\n… (길어서 잘랐어요. from·to로 나눠 읽어 주세요)`;
  return text;
};

/** 점검(common/docRules.js)이 읽는 모양: 문단 글과 표의 칸 글을 블록 차례대로 */
export const documentOutline = (doc) => {
  const out = [];
  const numbers = new Map(listTables(doc).map((table) => [table.tbl, table.number]));
  const pushTable = (block, tbl) => out.push({ kind: "table", block, table: numbers.get(tbl),
    caption: elements(child(child(tbl, "hp:caption"), "hp:subList"), "hp:p").map(paragraphText).join(" "), cells: tableGrid(tbl).rows.flatMap((row) => row.cells.map((cell) => ({
    row: cell.row, col: cell.col, rowSpan: cell.rowSpan, colSpan: cell.colSpan, text: cell.paragraphs.map(paragraphText).join("\n"), nested: cell.paragraphs.some((p) => paragraphTables(p).length > 0) }))) });
  for (const block of listBlocks(doc)) {
    if (block.kind === "table") { pushTable(block.index, block.tbl); continue; }
    out.push({ kind: "text", block: block.index, text: paragraphText(block.p) });
    for (const tbl of paragraphTables(block.p)) pushTable(block.index, tbl);
  }
  return out;
};

/** 문서 개요: 블록·표·누름틀 수, 용지, 스타일 */
export const documentInfo = (doc) => {
  const blocks = listBlocks(doc);
  const tables = listTables(doc);
  const fields = listFields(doc);
  const page = pageOf(doc.sections[0].xml.root);
  const mm = (unit) => Math.round((unit / 7200) * 25.4);
  const images = doc.sections.reduce((count, section) => count + findAll(section.xml.root, "hp:pic").length, 0);
  // 한글 문서는 복사해 쌓인 스타일(… 사본3)이 수백 개라, 본문에 쓰인 스타일을 많이 쓴 차례로 보이고 나머지는 수만 알린다
  const used = new Map();
  for (const section of doc.sections) {
    for (const p of findAll(section.xml.root, "hp:p")) used.set(p.attrs.styleIDRef ?? "0", (used.get(p.attrs.styleIDRef ?? "0") || 0) + 1);
  }
  const styles = doc.header.styles().filter((style) => style.type === "PARA");
  const usedStyles = styles
    .filter((style) => used.has(String(style.id)))
    .sort((a, b) => used.get(String(b.id)) - used.get(String(a.id)))
    .map((style) => `${style.name} ${used.get(String(style.id))}`);
  const unused = styles.length - usedStyles.length;
  return [
    `제목: ${doc.title || "(없음)"}`,
    `구역 ${doc.sections.length}개 · 블록 ${blocks.length}개 · 표 ${tables.length}개 · 그림 ${images}개 · 누름틀 ${fields.length}개`,
    `용지: ${mm(page.width)}×${mm(page.height)}mm, 여백 왼쪽 ${mm(page.left)} 오른쪽 ${mm(page.right)} 위 ${mm(page.top)} 아래 ${mm(page.bottom)}mm`,
    `글자 수: ${doc.text().replace(/\s/g, "").length}자`,
    `쓰인 문단 스타일 (문단 수): ${usedStyles.join(", ") || "(없음)"}${unused > 0 ? ` · 쓰이지 않은 스타일 ${unused}개` : ""}`,
  ].join("\n");
};

// ── 찾기·바꾸기 ───────────────────────────────────────────────────────

/** 문단 하나(와 그 안의 표 칸)를 차례로: visit(p, where) */
const eachParagraph = (block, visit) => {
  const walkTable = (tbl, where) => {
    for (const row of tableGrid(tbl).rows) {
      for (const cell of row.cells) for (const inner of cell.paragraphs) walkParagraph(inner, `${where ? `${where} ` : ""}칸(${cell.row + 1},${cell.col + 1})`);
    }
  };
  const walkParagraph = (p, where) => {
    visit(p, where);
    for (const tbl of paragraphTables(p)) walkTable(tbl, where);
    // 글상자 안 문단 (양식 제목·안내문이 글상자에 든 문서가 많다)
    paragraphTextBoxes(p).forEach((subList, index) => {
      for (const inner of elements(subList, "hp:p")) walkParagraph(inner, `${where ? `${where} ` : ""}글상자${index + 1}`);
    });
  };
  // 표만 든 문단은 표마다 블록이 따로라(같은 문단을 나눠 쓴다) 그 블록의 표 하나만 돈다. 문단을 또 돌면 같은 글을 두 번 찾는다
  if (block.kind === "table") walkTable(block.tbl, "");
  else walkParagraph(block.p, "");
};

const normalizeQuery = (text) => String(text ?? "");

/** 글자 자리 → 항목 위치 표 (글 항목만, 줄 바꿈·탭은 한 글자) */
const textMap = (items) => {
  const map = [];
  let text = "";
  items.forEach((item, itemIndex) => {
    if (item.type === "text") {
      for (let offset = 0; offset < item.text.length; offset += 1) map.push({ itemIndex, offset });
      text += item.text;
    } else if (item.type === "inline") {
      const value = inlineText(item.el);
      if (value) {
        map.push({ itemIndex, offset: 0, whole: true });
        text += value;
      }
    }
  });
  return { text, map };
};

/**
 * 문단에서 [start, end) 글자를 새 항목으로 바꾼다 (start === end면 그 자리에 넣는다).
 * 새 글은 바뀐 첫 글자의 모양을 따른다. 범위 안의 보이지 않는 개체(필드 표시 등)는 남긴다.
 */
const replaceRange = (p, items, map, start, end, makeItems) => {
  const startPos = map[start];
  const endPos = end > start ? map[end - 1] : null;
  const lastText = [...items].reverse().find((item) => item.type === "text");
  const charPr = startPos ? items[startPos.itemIndex].charPr : lastText?.charPr ?? lastCharPr(p);
  const next = [];
  let inserted = false;
  const insert = () => {
    if (inserted) return;
    next.push(...makeItems(charPr));
    inserted = true;
  };
  const first = startPos?.itemIndex ?? Infinity;
  const last = endPos ? endPos.itemIndex : first;
  items.forEach((item, index) => {
    if (index < first || index > last) {
      next.push(item);
      return;
    }
    if (item.type === "text") {
      const from = index === first ? startPos.offset : 0;
      const to = endPos ? (index === last ? endPos.offset + 1 : item.text.length) : from;
      const head = item.text.slice(0, from);
      const tail = item.text.slice(to);
      if (head) next.push({ ...item, text: head });
      if (index === first) insert();
      if (tail) next.push({ ...item, text: tail });
    } else if (item.type === "inline" && endPos && inlineText(item.el)) {
      if (index === first) insert();
    } else {
      if (index === first) insert();
      next.push(item);
    }
  });
  insert();
  rebuildParagraph(p, next, { emptyCharPr: charPr });
  return true;
};

/**
 * 글 찾기. 표 칸 안도 찾는다.
 * @returns {Array<{ block, where, before, match, after }>}
 */
export const findText = (doc, query, { limit = 50 } = {}) => {
  const needle = normalizeQuery(query);
  if (!needle) throw new OpError("찾을 글을 주세요.");
  const results = [];
  for (const block of listBlocks(doc)) {
    eachParagraph(block, (p, where) => {
      const text = paragraphText(p);
      for (const { at, end } of findTextRanges(text, needle, { limit: limit - results.length })) {
        results.push({ block: block.index, where, before: sliceTextContext(text, Math.max(0, at - 30), at), match: text.slice(at, end), after: sliceTextContext(text, end, end + 30) });
      }
    });
    if (results.length >= limit) break;
  }
  return results;
};

/**
 * 글 바꾸기. 바꾼 글은 원래 글의 글자 모양을 그대로 쓴다.
 * @param {{ find: string, replace: string, all?: boolean, block?: number, matchCase?: boolean }} options
 * @returns {{ count: number, blocks: number[] }}
 */
export const replaceText = (doc, { find, replace = "", all = false, block: onlyBlock, matchCase = false }) => {
  const needle = normalizeQuery(find);
  if (!needle) throw new OpError("바꿀 글(find)을 주세요.");
  const targets = [];
  const searched = [];
  for (const block of listBlocks(doc)) {
    if (onlyBlock && block.index !== Number(onlyBlock)) continue;
    eachParagraph(block, (p, where) => {
      const text = paragraphText(p);
      searched.push({ block: block.index, where, text });
      for (const { at, end } of findTextRanges(text, needle, { matchCase })) {
        targets.push({ block: block.index, p, at, end, where, text });
      }
    });
  }
  if (!targets.length) throw new OpError(onlyBlock && !searched.length ? missingBlock(doc, onlyBlock) : notFoundMessage(needle, searched, { block: onlyBlock }));
  if (targets.length > 1 && !all) throw new OpError(manyMessage(needle, targets));
  // 같은 문단 안에서는 뒤에서부터 바꾼다 (앞 자리가 밀리지 않게)
  const byParagraph = new Map();
  for (const target of targets) {
    if (!byParagraph.has(target.p)) byParagraph.set(target.p, []);
    byParagraph.get(target.p).push(target);
  }
  for (const [p, list] of byParagraph) {
    for (const target of list.sort((a, b) => b.at - a.at)) {
      const items = paragraphItems(p);
      const { text, map } = textMap(items);
      // 앞뒤로 같은 글자는 그대로 두고 달라진 가운데만 바꾼다 (굵게 등 글자마다 다른 모양을 지킨다)
      const original = text.slice(target.at, target.end);
      const next = String(replace);
      let head = 0;
      while (head < original.length && head < next.length && original[head] === next[head]) head += 1;
      let tail = 0;
      while (tail < original.length - head && tail < next.length - head && original[original.length - 1 - tail] === next[next.length - 1 - tail]) tail += 1;
      const middle = next.slice(head, next.length - tail);
      replaceRange(p, items, map, target.at + head, target.end - tail, (charPr) => textToItems(middle, charPr));
    }
  }
  // 바뀐 문단 (결과 글에 보여 AI가 다시 읽지 않고 확인하게): 문단마다 첫 자리
  const changed = [...byParagraph].map(([p, list]) => ({ block: list[0].block, where: list[0].where, text: paragraphText(p), at: Math.min(...list.map((target) => target.at)) }));
  return { count: targets.length, blocks: [...new Set(targets.map((target) => target.block))], changed };
};

// ── 문단 고치기 ───────────────────────────────────────────────────────

/** 문단 글을 통째로 바꾼다. 구역 설정 같은 보이지 않는 조각과 첫 글자 모양은 남긴다. 마크다운 **굵게** 등을 쓸 수 있다 */
export const setParagraphText = (doc, { block: index, text }) => {
  const { block } = blockAt(doc, index);
  if (block.kind === "table") throw new OpError(`블록 ${index}은(는) 표예요. 표 칸은 set_table_cells로 고쳐 주세요.`);
  const p = block.p;
  const items = paragraphItems(p);
  const charPr = firstTextCharPr(p);
  const kept = items.filter((item) => item.type === "object" && ["hp:secPr", "hp:ctrl"].includes(item.el.name) && !child(item.el, "hp:fieldBegin") && !child(item.el, "hp:fieldEnd"));
  rebuildParagraph(p, [...kept, ...runsToItems(doc, markdownInline(text), charPr)], { emptyCharPr: charPr });
  return { blocks: [block.index] };
};

/**
 * 블록 뒤(after) 또는 앞(before)에 마크다운 내용을 넣는다. after: 0이면 맨 앞.
 * like: 이 블록(문단)의 모양을 본문 모양으로 쓴다 (없으면 넣는 자리 앞 문단, 그것도 없으면 문서 본문 모양)
 */
export const insertContent = (doc, { after, before, markdown, like, plain = false }) => {
  const blocks = listBlocks(doc);
  let anchor = null;
  let position = "after";
  if (before !== undefined && before !== null) {
    anchor = blocks[Number(before) - 1];
    position = "before";
    if (!anchor) throw new OpError(`블록 ${before}이(가) 없어요.`);
  } else if (after !== undefined && after !== null && Number(after) > 0) {
    anchor = blocks[Number(after) - 1];
    if (!anchor) throw new OpError(`블록 ${after}이(가) 없어요. 블록은 1~${blocks.length}번이에요.`);
  } else if (Number(after) === 0) {
    anchor = blocks[0];
    position = "before";
  } else {
    anchor = blocks[blocks.length - 1];
  }
  const specs = markdownToBlocks(markdown, { plain });
  if (!specs.length) throw new OpError("넣을 내용(markdown)이 비었어요.");
  let format;
  if (like) {
    const sample = blocks[Number(like) - 1];
    if (!sample) throw new OpError(`like 블록 ${like}이(가) 없어요.`);
    format = sample.kind === "paragraph" ? formatOfParagraph(doc, sample.p) : bodyFormat(doc);
  } else if (anchor && anchor.kind === "paragraph" && paragraphText(anchor.p).trim() && position === "after") {
    format = { ...bodyFormat(doc), ...formatOfParagraph(doc, anchor.p) };
    // 앞 문단이 제목처럼 크거나 굵으면 본문 모양을 쓴다
    const anchorLook = doc.header.charPr(format.charPr);
    const bodyLook = doc.header.charPr(bodyFormat(doc).charPr);
    if (anchorLook && bodyLook && (anchorLook.size > bodyLook.size || (anchorLook.bold && !bodyLook.bold))) format = bodyFormat(doc);
    else if (CENTERED.has(doc.header.paraPr(format.paraPr)?.align)) format = bodyFormat(doc);
  } else format = bodyFormat(doc);
  const root = anchor ? sectionOf(doc, anchor) : doc.sections[0].xml.root;
  const page = pageOf(root);
  const paragraphs = blocksToParagraphs(doc, specs, { format, width: bodyWidth(page), looks: like ? null : documentLooks(doc) });
  // 구역 설정(secPr)이 든 첫 문단 앞에는 넣지 않는다 (용지 설정이 문서 맨 앞 문단에 있어야 한다)
  let at = anchor ? root.children.indexOf(anchor.p) : root.children.length;
  if (position === "after") {
    // 같은 문단에 든 표가 여러 개인 블록이면 문단 뒤에 넣는다
    at += 1;
  } else if (anchor && findAll(anchor.p, "hp:secPr").length) {
    // 맨 앞 문단에 넣기: 용지 설정 문단의 글이 비었으면 그 뒤에, 아니면 그 문단의 글을 새 내용 뒤로 미룬다
    at = moveSectionSettingsFirst(root, anchor.p, paragraphs);
  }
  root.children.splice(at, 0, ...paragraphs);
  ensureTrailingParagraph(root, bodyFormat(doc));
  const after2 = listBlocks(doc);
  const indices = after2.filter((block) => paragraphs.includes(block.p)).map((block) => block.index);
  return { blocks: indices, count: paragraphs.length };
};

/**
 * 문서 맨 앞에 넣을 때: 첫 문단이 품은 용지 설정·단 설정을 새 첫 문단으로 옮긴다.
 * @returns {number} 새 문단을 넣을 자리
 */
const moveSectionSettingsFirst = (root, firstP, paragraphs) => {
  const items = paragraphItems(firstP);
  const settings = items.filter((item) => item.type === "object" && (item.el.name === "hp:secPr" || (item.el.name === "hp:ctrl" && child(item.el, "hp:colPr"))));
  const rest = items.filter((item) => !settings.includes(item));
  const target = paragraphs[0];
  rebuildParagraph(target, [...settings, ...paragraphItems(target)], { emptyCharPr: lastCharPr(target) });
  rebuildParagraph(firstP, rest, { emptyCharPr: lastCharPr(firstP), keepLayout: false });
  return root.children.indexOf(firstP);
};

/** 블록 지우기 (from~to). 용지 설정이 든 첫 문단은 글만 지운다 */
export const deleteBlocks = (doc, { from, to = from }) => {
  const blocks = listBlocks(doc);
  const start = Number(from);
  const end = Number(to);
  if (!(start >= 1 && end >= start && end <= blocks.length)) throw new OpError(`지울 블록 범위가 잘못됐어요 (1~${blocks.length}).`);
  const targets = blocks.slice(start - 1, end);
  const removedParagraphs = new Set();
  for (const block of targets) {
    const root = sectionOf(doc, block);
    if (block.kind === "table" && tableOnlyTables(block.p)?.length > 1) {
      // 한 문단에 표가 여럿이면 그 표만 뺀다
      const items = paragraphItems(block.p).filter((item) => item.el !== block.tbl);
      rebuildParagraph(block.p, items);
      continue;
    }
    if (removedParagraphs.has(block.p)) continue;
    if (findAll(block.p, "hp:secPr").length) {
      const settings = paragraphItems(block.p).filter((item) => item.type === "object" && (item.el.name === "hp:secPr" || (item.el.name === "hp:ctrl" && child(item.el, "hp:colPr"))));
      rebuildParagraph(block.p, settings);
      continue;
    }
    root.children.splice(root.children.indexOf(block.p), 1);
    removedParagraphs.add(block.p);
  }
  // 구역에 문단이 하나도 없으면 빈 문단 하나를 남긴다
  for (const section of doc.sections) {
    if (!elements(section.xml.root, "hp:p").length) section.xml.root.children.push(makeParagraph());
  }
  return { count: targets.length };
};

// ── 표 ───────────────────────────────────────────────────────────────

/** 칸 글을 바꾼다. 칸의 첫 문단 모양(글자·문단)을 그대로 쓰고, 줄(\n)마다 문단 하나 */
const writeCell = (doc, tc, text) => {
  const paragraphs = cellParagraphs(tc);
  const first = paragraphs[0];
  const format = first ? { ...formatOfParagraph(doc, first), charPr: dominantCharPr(paragraphs) ?? firstTextCharPr(first) } : { paraPr: "0", style: "0", charPr: "0" };
  // 칸 글은 글 그대로 넣는다 (양식 값의 * ~ _ 같은 글자를 마크다운으로 바꾸지 않게)
  const lines = String(text ?? "").replace(/\r\n?/g, "\n").split("\n").map((line) => (line ? [{ text: line }] : []));
  const subList = cellSubList(tc);
  const fresh = lines.map((line, index) => {
    const p = index === 0 && first ? first : cloneNode(first || makeParagraph(format));
    // 둘째 줄부터는 첫 문단을 복사해 만든다: 복사본의 줄 배치는 그 문단 것이 아니니 뺀다 (첫 줄과 견줘 지키지 않게)
    if (index > 0) dropLayout(p);
    const kept = paragraphItems(p).filter((item) => item.type === "object" && ["hp:secPr", "hp:ctrl"].includes(item.el.name) && index === 0 && !child(item.el, "hp:fieldBegin") && !child(item.el, "hp:fieldEnd"));
    rebuildParagraph(p, [...kept, ...runsToItems(doc, line, format.charPr)], { emptyCharPr: format.charPr });
    if (index > 0) p.attrs.pageBreak = "0";
    return p;
  });
  subList.children = [...subList.children.filter((item) => typeof item !== "string" && item.name !== "hp:p"), ...fresh];
};

/**
 * 표 칸 여러 개를 고친다.
 * @param {{ table: number, cells: Array<{ row: number, col: number, text: string }> }} options 행·열 1부터
 */
export const setTableCells = (doc, { table: number, cells }) => {
  const table = tableAt(doc, number);
  const grid = tableGrid(table.tbl);
  // 모두 풀어 본 뒤에 쓴다 (없는 칸·같은 칸 두 번이면 하나도 고치지 않는다)
  const { targets, notes } = resolveCells(cells, (row, col) => cellAt(table.tbl, row, col), { number, rowCount: grid.rowCount, colCount: grid.colCount });
  for (const { cell, text, format } of targets) {
    if (text !== undefined) writeCell(doc, cell.tc, text);
    if (!format) continue;
    if (format.vertical_align) cellSubList(cell.tc).attrs.vertAlign = format.vertical_align.toUpperCase();
    if (format.padding_mm) setCellMargin(table.tbl, cell.tc, paddingUnits(format.padding_mm));
    const look = {};
    if (format.size !== undefined) look.size = format.size;
    if (format.bold !== undefined) look.bold = format.bold;
    if (format.font !== undefined) look.font = format.font;
    // 테두리·배경만 바꾸면 칸 글의 줄 배치는 그대로 둔다 (아래 planCellBorders)
    if (!["size", "bold", "font", "align", "line_spacing", "vertical_align", "padding_mm"].some((key) => format[key] !== undefined)) continue;
    for (const p of cellParagraphs(cell.tc)) {
      if (Object.keys(look).length) {
        const items = paragraphItems(p).map((item) => ({ ...item, charPr: String(doc.header.ensureCharPr(item.charPr, look)) }));
        rebuildParagraph(p, items, { emptyCharPr: String(doc.header.ensureCharPr(firstTextCharPr(p), look)) });
      }
      const patch = {};
      if (format.align) patch.align = format.align.toUpperCase();
      if (format.line_spacing !== undefined) patch.lineSpacing = format.line_spacing;
      if (Object.keys(patch).length) p.attrs.paraPrIDRef = String(doc.header.ensureParaPr(p.attrs.paraPrIDRef ?? "0", patch));
      dropLayout(p);
    }
  }
  // 칸 테두리·배경: 칸이 가리키는 테두리/배경(borderFill)에서 준 변만 바꾼 것을 새로 가리킨다 (같은 것이 있으면 그것을 쓴다)
  const borders = planCellBorders(targets, (row, col) => cellAt(table.tbl, row, col));
  for (const plan of borders.plans.values()) {
    const tc = plan.cell.tc;
    tc.attrs.borderFillIDRef = String(doc.header.ensureBorderFillWith(tc.attrs.borderFillIDRef ?? "1", { sides: plan.sides, fill: plan.fill }));
  }
  return { blocks: [table.block], count: targets.length, notes: [...notes, ...borders.notes] };
};

/** 표의 모든 칸에 같은 서식 (format_table) */
export const formatTable = (doc, { table: number, format }) => {
  if (format === undefined) throw new OpError("format에 바꿀 칸 서식을 주세요.");
  const cells = everyCell(tableGrid(tableAt(doc, number).tbl), format);
  if (!cells.length) throw new OpError(`표 ${number}에는 바꿀 선이 없어요 (칸이 하나뿐인 표에는 inner 선이 없어요).`);
  return setTableCells(doc, { table: number, cells });
};

// 한글 기본 칸 안 여백 (HWPUNIT)
const DEFAULT_CELL_MARGIN = { left: 510, right: 510, top: 141, bottom: 141 };

/** 칸 안 여백을 칸 것으로 정한다 (hasMargin). 주지 않은 쪽은 지금 보이는 여백(칸 것, 없으면 표 것)을 그대로 쓴다 */
const setCellMargin = (tbl, tc, units) => {
  const tableMargin = child(tbl, "hp:inMargin")?.attrs || DEFAULT_CELL_MARGIN;
  let margin = child(tc, "hp:cellMargin");
  const own = tc.attrs.hasMargin === "1" && margin ? margin.attrs : {};
  const current = (side) => {
    const value = Number(own[side]);
    if (Number.isFinite(value) && value >= 0 && value <= 2147483647) return value;
    const fallback = Number(tableMargin[side]);
    return Number.isFinite(fallback) && fallback >= 0 && fallback <= 2147483647 ? fallback : DEFAULT_CELL_MARGIN[side];
  };
  const next = Object.fromEntries(["left", "right", "top", "bottom"].map((side) => [side, String(units[side] ?? current(side))]));
  if (!margin) {
    margin = { name: "hp:cellMargin", attrs: {}, children: [] };
    // 한글의 칸 안 차례: subList, cellAddr, cellSpan, cellSz, cellMargin
    tc.children.push(margin);
  }
  margin.attrs = { ...margin.attrs, ...next };
  tc.attrs.hasMargin = "1";
  // 칸 글 너비가 바뀌니 한글이 줄 배치를 다시 계산하게 한다
  for (const p of cellParagraphs(tc)) dropLayout(p);
};

/**
 * 표에 행을 넣는다. after_row 행(1부터, 0이면 맨 위)을 본떠 만든다. rows: 새 행의 칸 글 [["a","b"], …]
 */
export const insertTableRows = (doc, { table: number, after_row: afterRow, rows = [], count }) => {
  const table = tableAt(doc, number);
  const grid = tableGrid(table.tbl);
  const total = grid.rows.length;
  const { after, newCount } = prepareTableRows({ afterRow, rows, count, total });
  // 합친 칸이 이 자리를 가로지르면 넣을 수 없다
  const crossing = grid.rows.some((row) => row.cells.some((cell) => cell.rowSpan > 1 && cell.row < after && cell.row + cell.rowSpan > after));
  if (crossing) throw new OpError(`표 ${number}의 ${after}행 아래는 세로로 합친 칸 속이라 행을 넣을 수 없어요. 다른 자리를 골라 주세요.`);
  // 본뜰 행: 세로로 합친 칸이 없고 칸들이 모든 열을 덮는 행. 넣는 자리에서 가까운 행부터 찾는다
  const complete = (row) => row.cells.every((cell) => cell.rowSpan === 1) && row.cells.reduce((sum, cell) => sum + cell.colSpan, 0) === grid.colCount;
  const near = after === 0 ? 0 : after - 1;
  const order = grid.rows.map((row, index) => ({ row, index })).sort((a, b) => Math.abs(a.index - near) - Math.abs(b.index - near) || b.index - a.index);
  const model = (order.find(({ row }) => complete(row) && acceptsTableRowValues(rows, row)) || order.find(({ row }) => complete(row)))?.row;
  if (!model) throw new OpError(`표 ${number}에는 본뜰 수 있는 행(합친 칸 없이 모든 열을 덮는 행)이 없어요.`);
  validateTableRowCells(rows, model, grid.colCount, newCount);
  const newRows = [];
  for (let index = 0; index < newCount; index += 1) {
    const tr = cloneNode(model.tr);
    // 본뜬 행의 줄 배치는 새 칸 글의 것이 아니니 뺀다 (한글이 다시 계산)
    for (const p of findAll(tr, "hp:p")) dropLayout(p);
    const tcs = elements(tr, "hp:tc");
    tcs.forEach((tc, at) => {
      child(tc, "hp:cellSpan").attrs.rowSpan = "1";
      tc.attrs.header = "0";
      // 칸 글은 표의 열 차례(합친 칸은 그 첫 열)에 맞춘다
      writeCell(doc, tc, rows[index]?.[model.cells[at].col] ?? "");
    });
    newRows.push(tr);
  }
  const trs = elements(table.tbl, "hp:tr");
  const insertAt = after === 0 ? table.tbl.children.indexOf(trs[0]) : table.tbl.children.indexOf(trs[after - 1]) + 1;
  table.tbl.children.splice(insertAt, 0, ...newRows);
  renumberTable(table.tbl);
  return { blocks: [table.block], count: newCount };
};

/** 표의 행 지우기 (1부터, from~to) */
export const deleteTableRows = (doc, { table: number, from, to = from }) => {
  const table = tableAt(doc, number);
  const trs = elements(table.tbl, "hp:tr");
  const start = Number(from);
  const end = Number(to);
  if (!(start >= 1 && end >= start && end <= trs.length)) throw new OpError(`지울 행 범위가 잘못됐어요 (1~${trs.length}).`);
  if (end - start + 1 >= trs.length) throw new OpError("표의 모든 행을 지울 수는 없어요. 표를 지우려면 delete_blocks를 써 주세요.");
  const grid = tableGrid(table.tbl);
  const crossing = grid.rows.some((row) => row.cells.some((cell) => cell.rowSpan > 1 && (cell.row < start - 1 ? cell.row + cell.rowSpan > start - 1 : cell.row <= end - 1 && cell.row + cell.rowSpan > end)));
  if (crossing) throw new OpError("세로로 합친 칸이 걸쳐 있어 그 행들만 지울 수 없어요.");
  const remove = new Set(trs.slice(start - 1, end));
  table.tbl.children = table.tbl.children.filter((item) => !remove.has(item));
  renumberTable(table.tbl);
  return { blocks: [table.block], count: end - start + 1 };
};

/** 행을 넣거나 뺀 뒤 칸 주소(rowAddr)와 행 수를 맞춘다 */
const renumberTable = (tbl) => {
  const trs = elements(tbl, "hp:tr");
  trs.forEach((tr, rowIndex) => {
    for (const tc of elements(tr, "hp:tc")) {
      const addr = child(tc, "hp:cellAddr");
      if (addr) addr.attrs.rowAddr = String(rowIndex);
    }
  });
  tbl.attrs.rowCnt = String(trs.length);
  // 세로로 합친 칸이 있으면 rowAddr은 행 순서와 같다 (한글도 행마다 그 행에서 시작하는 칸만 둔다)
};

/** 새 표 넣기 */
export const insertTable = (doc, { after, rows, header = true, widths, first = false }) => {
  if (!Array.isArray(rows) || !rows.length) throw new OpError("rows에 표 내용을 주세요: [[\"구분\", \"내용\"], [\"…\", \"…\"]].");
  const blocks = listBlocks(doc);
  const anchor = after ? blocks[Number(after) - 1] : blocks[blocks.length - 1];
  if (after && !anchor) throw new OpError(`블록 ${after}이(가) 없어요.`);
  const root = first ? doc.sections[0].xml.root : anchor ? sectionOf(doc, anchor) : doc.sections[0].xml.root;
  const format = bodyFormat(doc);
  const p = buildTableParagraph(doc, { rows: rows.map((row) => row.map((cell) => markdownInline(String(cell ?? "")))), header, width: bodyWidth(pageOf(root)), format, widths });
  let at = anchor ? root.children.indexOf(anchor.p) + 1 : root.children.length;
  // first: 문서 맨 앞에. 용지 설정이 든 첫 문단이면 그 설정을 새 표 문단으로 옮긴다
  if (first && blocks.length) at = findAll(blocks[0].p, "hp:secPr").length ? moveSectionSettingsFirst(root, blocks[0].p, [p]) : root.children.indexOf(blocks[0].p);
  root.children.splice(at, 0, p);
  ensureTrailingParagraph(root, format);
  const index = listBlocks(doc).find((block) => block.p === p)?.index;
  return { blocks: [index], table: listTables(doc).find((table) => table.p === p)?.number };
};

/**
 * 표를 쪽 경계에서 나누지 않게 한다 (디자인 조각). withNext는 Word 문서에서만 쓴다.
 * 한글은 표만 다음 쪽으로 넘기고 뒤의 빈 줄은 앞쪽에 남기므로, 다음 내용이 붙지 않게 아래 바깥 여백도 조금 준다.
 */
export const keepTable = (doc, { table: number }) => {
  const { tbl } = tableAt(doc, number), outer = child(tbl, "hp:outMargin");
  tbl.attrs.pageBreak = "NONE";
  if (outer) outer.attrs.bottom = "600";
};

/** 표와 그 아래 글 사이를 띄운다 (띠 제목). 한글은 표 다음 문단의 '문단 위'를 좁게 그리므로 표의 바깥 여백으로 둔다 */
export const spaceBelowTable = (doc, { table: number }) => {
  const outer = child(tableAt(doc, number).tbl, "hp:outMargin");
  if (outer) outer.attrs.bottom = "700";
};

// ── 누름틀 ────────────────────────────────────────────────────────────

/**
 * 누름틀(필드)에 글을 넣는다. 열쇠는 필드 이름 또는 안내문(Direction), 또는 "#번호"(fields 목록 차례).
 * @param {{ values: Record<string, string> }} options
 */
export const fillFields = (doc, { values }) => {
  const requests = prepareFieldValues(listFields(doc), values);
  const paragraphs = new Map();
  for (const { key, value, field } of requests) {
    if (field.readOnly) throw new OpError(`누름틀 '${key}'은(는) 읽기 전용이에요 (${field.type || "알 수 없는 필드"}): ${field.readOnlyReason}.`);
    const items = paragraphItems(field.p);
    const beginIndex = items.findIndex((item) => item.type === "object" && child(item.el, "hp:fieldBegin") === field.begin);
    const endIndex = items.findIndex((item, at) => at > beginIndex && item.type === "object" && child(item.el, "hp:fieldEnd")?.attrs.beginIDRef === field.id);
    if (beginIndex < 0 || endIndex < 0) throw new OpError(`누름틀 '${key}'은(는) 끝이 다른 문단에 있거나 범위가 잘못돼 채울 수 없어요.`);
    const between = items.slice(beginIndex + 1, endIndex);
    if (between.some((item) => item.type === "object" || (item.type === "inline" && !inlineText(item.el)))) {
      throw new OpError(`누름틀 '${key}'에 중첩 필드나 개체·범위 표시가 포함되어 있어 글만 바꿀 수 없어요.`);
    }
    const charPr = between.find((item) => item.type === "text")?.charPr ?? items[beginIndex].charPr;
    if (!paragraphs.has(field.p)) paragraphs.set(field.p, []);
    paragraphs.get(field.p).push({ beginIndex, endIndex, charPr, value });
  }
  // 원본 문단은 모든 검증·재구성이 끝난 뒤에만 바꾼다. 같은 문단의 범위는 뒤에서부터 적용한다.
  const prepared = [];
  for (const [p, ranges] of paragraphs) {
    const copy = cloneNode(p);
    let items = paragraphItems(copy);
    for (const range of ranges.sort((a, b) => b.beginIndex - a.beginIndex)) {
      items = [...items.slice(0, range.beginIndex + 1), ...textToItems(range.value, range.charPr), ...items.slice(range.endIndex)];
    }
    rebuildParagraph(copy, items);
    prepared.push([p, copy.children]);
  }
  for (const [p, children] of prepared) p.children = children;
  return { blocks: [...new Set(requests.map(({ field }) => field.block))], count: requests.length, missing: [] };
};

// ── 모양 ──────────────────────────────────────────────────────────────

/**
 * 찾은 글의 글자 모양 바꾸기 (굵게·기울임·밑줄·취소선·색·크기·글꼴).
 */
export const formatText = (doc, { find, all = false, block: onlyBlock, ...patch }) => {
  const needle = normalizeQuery(find);
  if (!needle) throw new OpError("모양을 바꿀 글(find)을 주세요.");
  const look = {};
  for (const key of ["bold", "italic", "underline", "strike"]) if (patch[key] !== undefined) look[key] = !!patch[key];
  checkTextLook(patch, OpError);
  if (patch.color) look.color = patch.color;
  if (patch.size) look.size = Number(patch.size);
  if (patch.font) look.font = String(patch.font);
  if (!Object.keys(look).length) throw new OpError("바꿀 모양을 하나 이상 주세요 (bold, italic, underline, strike, color, size, font).");
  // 먼저 찾아보고(고치기 전에) 없거나 여러 곳이면 자리를 알려 준다
  const found = [];
  const searched = [];
  for (const block of listBlocks(doc)) {
    if (onlyBlock && block.index !== Number(onlyBlock)) continue;
    eachParagraph(block, (p, where) => {
      const text = paragraphText(p);
      searched.push({ block: block.index, where, text });
      for (const { at, end } of findTextRanges(text, needle)) found.push({ block: block.index, where, text, at, end });
    });
  }
  if (!found.length) throw new OpError(onlyBlock && !searched.length ? missingBlock(doc, onlyBlock) : notFoundMessage(needle, searched, { block: onlyBlock }));
  if (found.length > 1 && !all) throw new OpError(manyMessage(needle, found));
  let count = 0;
  const touched = new Set();
  for (const block of listBlocks(doc)) {
    if (onlyBlock && block.index !== Number(onlyBlock)) continue;
    eachParagraph(block, (p) => {
      let guard = 0;
      let from = 0;
      while (guard < 1000) {
        guard += 1;
        const items = paragraphItems(p);
        const { text, map } = textMap(items);
        const match = findTextRanges(text, needle, { from, limit: 1 })[0];
        if (!match) break;
        const { at, end } = match;
        if (count >= 1 && !all) throw new OpError(`'${clip(needle, 40)}'이(가) 여러 곳에 있어요. 모두 바꾸려면 all: true, 한 곳만이면 block으로 좁혀 주세요.`);
        // 범위의 글자들을 모양별로 다시 넣는다
        const pieces = [];
        for (let i = at; i < end; i += 1) {
          const pos = map[i];
          const item = items[pos.itemIndex];
          const charPr = String(doc.header.ensureCharPr(item.charPr, look));
          if (item.type === "inline") pieces.push({ ...item, charPr });
          else {
            const last = pieces[pieces.length - 1];
            if (last && last.type === "text" && last.charPr === charPr) last.text += item.text[pos.offset];
            else pieces.push({ type: "text", text: item.text[pos.offset], charPr });
          }
        }
        replaceRange(p, items, map, at, end, () => pieces);
        count += 1;
        touched.add(block.index);
        from = end;
      }
    });
  }
  if (!count) throw new OpError(`'${clip(needle, 40)}'을(를) 찾지 못했어요.`);
  return { count, blocks: [...touched] };
};

const ALIGN_CODES = { left: "LEFT", center: "CENTER", right: "RIGHT", justify: "JUSTIFY", distribute: "DISTRIBUTE" };

/** 문단 모양 바꾸기 (from~to 블록): 정렬, 줄 간격(%), 들여쓰기·왼쪽 여백(pt), 문단 위·아래 간격(pt) */
export const formatParagraphs = (doc, { from, to = from, align, line_spacing: lineSpacing, left, indent, space_before: before, space_after: after, page_break: pageBreak }) => {
  const blocks = listBlocks(doc);
  const start = Number(from);
  const end = Number(to);
  if (!(start >= 1 && end >= start && end <= blocks.length)) throw new OpError(`블록 범위가 잘못됐어요 (1~${blocks.length}).`);
  const patch = {};
  if (pageBreak !== undefined) {
    if (typeof pageBreak !== "boolean") throw new OpError("page_break는 true 또는 false예요.");
    // 켤 때는 한글의 쪽 나누기(Ctrl+Enter)처럼 문단에만 적는다. 문단 모양에 적으면 여기서 Enter로 나눈 문단도 모두 새 쪽이 된다
    if (!pageBreak) patch.pageBreakBefore = false;
  }
  if (align) {
    if (!ALIGN_CODES[align]) throw new OpError("align은 left, center, right, justify, distribute 중 하나예요.");
    patch.align = ALIGN_CODES[align];
  }
  checkParagraphLook({ lineSpacing, left, indent, before, after }, OpError);
  if (lineSpacing !== undefined) patch.lineSpacing = Number(lineSpacing);
  if (left !== undefined) patch.left = Number(left) * 100;
  if (indent !== undefined) patch.indent = Number(indent) * 100;
  if (before !== undefined) patch.prev = Number(before) * 100;
  if (after !== undefined) patch.next = Number(after) * 100;
  if (!Object.keys(patch).length && pageBreak === undefined) throw new OpError("바꿀 문단 모양을 하나 이상 주세요.");
  const done = new Set();
  for (const block of blocks.slice(start - 1, end)) {
    if (done.has(block.p)) continue;
    done.add(block.p);
    if (Object.keys(patch).length) block.p.attrs.paraPrIDRef = String(doc.header.ensureParaPr(block.p.attrs.paraPrIDRef ?? 0, patch));
    if (pageBreak !== undefined) block.p.attrs.pageBreak = pageBreak ? "1" : "0";
    dropLayout(block.p);
  }
  return { blocks: blocks.slice(start - 1, end).map((block) => block.index), count: done.size };
};

// ── 새 문서 ───────────────────────────────────────────────────────────

/** 빈 문서(createBlankDocument)에 마크다운 내용을 채운다 */
export const fillBlankDocument = (doc, markdown, options) => {
  const root = doc.sections[0].xml.root;
  const first = elements(root, "hp:p")[0];
  const normal = doc.header.style(0);
  const format = { paraPr: String(normal?.paraPr ?? 0), style: "0", charPr: String(normal?.charPr ?? 0) };
  // 새 문서의 제목은 돋움(고딕)으로
  const paragraphs = blocksToParagraphs(doc, markdownToBlocks(markdown, options), { format, width: bodyWidth(pageOf(root)), headingFont: "함초롬돋움" });
  if (!paragraphs.length) return { count: 0 };
  // 첫 문단(용지 설정)에 첫 내용을 합친다
  const settings = paragraphItems(first).filter((item) => item.type === "object");
  const head = paragraphs.shift();
  first.attrs.paraPrIDRef = head.attrs.paraPrIDRef;
  first.attrs.styleIDRef = head.attrs.styleIDRef;
  first.attrs.pageBreak = "0";
  rebuildParagraph(first, [...settings, ...paragraphItems(head)], { emptyCharPr: lastCharPr(head) });
  root.children.push(...paragraphs);
  ensureTrailingParagraph(root, format);
  return { count: paragraphs.length + 1 };
};

// ── 그림 ──────────────────────────────────────────────────────────────

const HWP_PER_MM = 7200 / 25.4;
const WIDE_CHAR = /[ᄀ-ᇿ⺀-鿿가-힣豈-﫿︰-﹏＀-￯]/u;

/** 글자 하나의 너비 어림 (HWPUNIT). 한글·한자·전각은 1em, 영문 대문자 0.65em, 그 밖은 0.5em에 장평·자간을 더한다 */
const charWidth = (ch, look) => {
  const size = look?.height ?? 1000;
  const wide = WIDE_CHAR.test(ch);
  const lang = wide ? "hangul" : "latin";
  const em = wide ? 1 : /[A-Z]/.test(ch) ? 0.65 : 0.5;
  return size * em * ((look?.ratio?.[lang] ?? 100) / 100) + size * ((look?.spacing?.[lang] ?? 0) / 100);
};

/**
 * 그림을 넣을 자리 찾기: 표 칸(table·row·col), near_text가 든 문단(표 칸 안도 찾는다).
 * @returns {{ cell: { tc, tbl, block }|null, p: object|null, at?: number, end?: number, block?: number }}
 */
const imageAnchor = (doc, { table, row, col, near, after }) => {
  let cell = null;
  if (table !== undefined) {
    if (!Number.isInteger(row) || !Number.isInteger(col) || row < 1 || col < 1) throw new OpError("표 칸에 넣으려면 table과 함께 row·col(1부터)을 주세요.");
    const found = tableAt(doc, table);
    const grid = tableGrid(found.tbl);
    const at = cellAt(found.tbl, row - 1, col - 1);
    if (!at) throw new OpError(`표 ${table}에 (${row},${col}) 칸이 없어요. 이 표는 ${grid.rowCount}행 × ${grid.colCount}열이에요.`);
    cell = { tc: at.tc, tbl: found.tbl, block: found.block };
  } else if (row !== undefined || col !== undefined) throw new OpError("row·col은 table과 함께 주세요.");
  if (near === undefined) return { cell, p: null };
  const needle = String(near);
  if (!needle) throw new OpError("near_text에 그림을 놓을 자리의 글을 주세요.");
  const targets = [], searched = [];
  const look = (p, where, block, place) => {
    const text = paragraphText(p);
    searched.push({ block, where, text });
    for (const { at, end } of findTextRanges(text, needle)) targets.push({ p, at, end, where, block, text, place });
  };
  if (cell) cellParagraphs(cell.tc).forEach((p) => look(p, `칸(${row},${col})`, cell.block, cell));
  else {
    // 표 칸 안 문단도 찾는다 (서명란 '(직인)'은 대개 표 칸에 있다). 칸 문단이면 그 칸과 표를 기억한다
    const walkTable = (tbl, where, block) => {
      for (const r of tableGrid(tbl).rows) for (const c of r.cells) {
        for (const inner of c.paragraphs) walk(inner, `${where ? `${where} ` : ""}칸(${c.row + 1},${c.col + 1})`, block, { tc: c.tc, tbl, block });
      }
    };
    const walk = (p, where, block, place) => {
      look(p, where, block, place);
      for (const tbl of paragraphTables(p)) walkTable(tbl, where, block);
    };
    for (const block of listBlocks(doc)) {
      if (after && block.index !== Number(after)) continue;
      if (block.kind === "table") walkTable(block.tbl, "", block.index);
      else walk(block.p, "", block.index, null);
    }
  }
  if (!targets.length) throw new OpError(notFoundMessage(needle, searched, {}));
  if (targets.length > 1) throw new OpError(`${manyMessage(needle, targets)}\n그림을 놓을 곳이 하나가 되게 near_text를 더 길게 주거나 table·row·col 또는 after(블록 번호)로 좁혀 주세요.`);
  const [target] = targets;
  return { cell: target.place, p: target.p, at: target.at, end: target.end, block: target.block };
};

/** 칸 안 글 너비 (HWPUNIT): 칸 너비에서 칸 안 여백을 뺀다 */
const cellTextWidth = (tbl, tc) => {
  const width = Number(child(tc, "hp:cellSz")?.attrs.width) || 0;
  const own = tc.attrs.hasMargin === "1" && child(tc, "hp:cellMargin");
  const margin = own ? own.attrs : child(tbl, "hp:inMargin")?.attrs || { left: 510, right: 510 };
  return Math.max(0, width - (Number(margin.left) || 0) - (Number(margin.right) || 0));
};

/**
 * near_text 가운데가 문단 왼쪽 위에서 얼마나 떨어져 있나 어림 (HWPUNIT). 화면 조판 없이 글자 너비로 세며
 * 정렬·왼쪽 여백·첫 줄 들여쓰기·줄 바꿈을 따진다. 실제 글꼴과는 조금 다를 수 있다.
 */
const textCenter = (doc, p, at, end, width) => {
  const pp = doc.header.paraPr(p.attrs.paraPrIDRef ?? "0") || {};
  const chars = [];
  for (const item of paragraphItems(p)) {
    if (item.type === "text") for (const ch of item.text) chars.push({ ch, look: doc.header.charPr(item.charPr) });
    else if (item.type === "inline" && inlineText(item.el)) chars.push({ ch: inlineText(item.el), look: doc.header.charPr(item.charPr) });
  }
  const usable = Math.max(1000, width - (pp.left || 0) - (pp.right || 0));
  const lines = [];
  let line = { from: 0, width: Math.max(0, pp.indent || 0) };
  chars.forEach(({ ch, look }, index) => {
    const w = charWidth(ch, look);
    if (line.width + w > usable && index > line.from) { lines.push(line); line = { from: index, width: 0 }; }
    line.width += w;
  });
  lines.push(line);
  let lineIndex = lines.findIndex((item, i) => i === lines.length - 1 || at < lines[i + 1].from);
  if (lineIndex < 0) lineIndex = 0;
  const current = lines[lineIndex];
  const align = pp.align || "JUSTIFY";
  const offset = align === "CENTER" ? (usable - current.width) / 2 : align === "RIGHT" ? usable - current.width : 0;
  const start = (pp.left || 0) + (lineIndex === 0 ? Math.max(0, pp.indent || 0) : 0) + Math.max(0, offset);
  let before = 0, middle = 0;
  for (let i = current.from; i < at; i += 1) before += charWidth(chars[i].ch, chars[i].look);
  for (let i = at; i < end; i += 1) middle += charWidth(chars[i].ch, chars[i].look);
  const size = chars[at]?.look?.height ?? 1000;
  const spacing = pp.lineSpacing?.type === "PERCENT" ? pp.lineSpacing.value / 100 : 1.6;
  return { x: start + before + middle / 2, y: lineIndex * size * spacing + size * 0.55 };
};

/**
 * 그림을 넣는다. data: 그림 바이트(Uint8Array), width_mm: 너비(없으면 원래 크기, 글자처럼이면 본문·칸 폭까지).
 * - 자리: 기본은 블록(after) 뒤 새 문단. table·row·col이면 그 표 칸 안, near_text면 그 글이 든 문단(표 칸 안도 찾는다).
 * - wrap: inline(글자처럼, 기본), front(글 앞으로), behind(글 뒤로). 띄운 그림은 새 문단을 만들지 않아 쪽이 늘지 않는다.
 *   near_text와 함께 띄우면 그 글 가운데에 그림 가운데를 맞춘다(도장을 '(인)' 위에). x_mm·y_mm는 문단 왼쪽 위에서 잰 자리다.
 */
const insertImageAt = (doc, { after, data, width_mm: widthMm, align = "center", table, row, col, near_text: near, wrap = "inline", x_mm: xMm, y_mm: yMm }) => {
  const bytes = data instanceof Uint8Array ? data : null;
  if (!bytes?.length) throw new OpError("그림 데이터가 없어요.");
  const info = imageInfo(bytes);
  if (!info || !info.width || !info.height) throw new OpError("PNG·JPEG·GIF·BMP 그림만 넣을 수 있어요.");
  if (!["inline", "front", "behind"].includes(wrap)) throw new OpError("wrap은 inline(글자처럼), front(글 앞으로), behind(글 뒤로) 중 하나예요.");
  for (const [name, value] of [["x_mm", xMm], ["y_mm", yMm], ["width_mm", widthMm]]) {
    if (value !== undefined && !(typeof value === "number" && Number.isFinite(value) && Math.abs(value) <= 1000)) throw new OpError(`${name}는 mm 숫자예요.`);
  }
  if (widthMm !== undefined && widthMm < 0) throw new OpError("width_mm는 0보다 커야 해요 (0이나 생략은 원래 크기).");
  const floating = wrap !== "inline";
  if (!floating && (xMm !== undefined || yMm !== undefined)) throw new OpError("x_mm·y_mm는 띄운 그림(wrap: front·behind)에만 써요.");
  const blocks = listBlocks(doc);
  if (after && !blocks[Number(after) - 1]) throw new OpError(`블록 ${after}이(가) 없어요.`);
  const anchor = table !== undefined || near !== undefined || row !== undefined || col !== undefined ? imageAnchor(doc, { table, row, col, near, after }) : null;
  const block = anchor?.block ? blocks[anchor.block - 1] : after ? blocks[Number(after) - 1] : blocks[blocks.length - 1];
  const root = block ? sectionOf(doc, block) : doc.sections[0].xml.root;
  const room = anchor?.cell ? cellTextWidth(anchor.cell.tbl, anchor.cell.tc) : bodyWidth(pageOf(root));
  const size = pictureSize({ pixelWidth: info.width, pixelHeight: info.height, width: widthMm ? widthMm * HWP_PER_MM : undefined, maxWidth: floating ? Infinity : room || bodyWidth(pageOf(root)) });
  const notes = [];
  // 띄우는 그림의 자리 (그림 왼쪽 위, 문단 왼쪽 위 기준)
  let float = null;
  if (floating) {
    let x = Math.max(0, (room - size.width) / 2), y = 0;
    if (anchor?.p && near !== undefined) {
      const center = textCenter(doc, anchor.p, anchor.at, anchor.end, room);
      x = center.x - size.width / 2;
      y = center.y - size.height / 2;
      if (xMm === undefined || yMm === undefined) {
        notes.push(`'${near}' 가운데에 그림 가운데를 맞췄어요 (문단 왼쪽 위에서 x ${(x / HWP_PER_MM).toFixed(1)}mm, y ${(y / HWP_PER_MM).toFixed(1)}mm). 글자 폭으로 어림한 자리라 화면에서 확인하고, 어긋나면 사용자가 그림을 끌어 옮기거나 x_mm·y_mm로 다시 넣으면 돼요.`);
      }
    }
    if (xMm !== undefined) x = xMm * HWP_PER_MM;
    if (yMm !== undefined) y = yMm * HWP_PER_MM;
    float = { wrap, x, y };
  }
  const binaryId = doc.addBinary(bytes, info.ext);
  const pic = makePicture({ binaryId, pixelWidth: info.width, pixelHeight: info.height, width: size.width, maxWidth: Infinity, float });
  const format = bodyFormat(doc);
  const object = (charPr) => [{ type: "object", el: pic, charPr }];
  const centered = (p) => { p.attrs.paraPrIDRef = String(doc.header.ensureParaPr(p.attrs.paraPrIDRef ?? format.paraPr, { align: ALIGN_CODES[align] || "CENTER" })); };

  // 1) near_text: 띄운 그림은 그 글 바로 앞, 글자처럼은 바로 뒤에 넣는다. 새 문단을 만들지 않는다
  if (anchor?.p) {
    const items = paragraphItems(anchor.p);
    const { map } = textMap(items);
    const at = floating ? anchor.at : anchor.end;
    replaceRange(anchor.p, items, map, at, at, object);
    dropLayout(anchor.p);
    return { blocks: [anchor.block], notes };
  }
  // 2) 표 칸: 띄운 그림은 칸 첫 문단에, 글자처럼은 빈 끝 문단이 있으면 거기, 없으면 칸 끝에 새 문단
  if (anchor?.cell) {
    const paragraphs = cellParagraphs(anchor.cell.tc);
    const last = paragraphs[paragraphs.length - 1];
    const emptyLast = last && !paragraphText(last).trim() && !paragraphItems(last).some((item) => item.type === "object") ? last : null;
    const target = floating ? paragraphs[0] : emptyLast;
    if (target) {
      const items = paragraphItems(target);
      const charPr = items.find((item) => item.type === "text")?.charPr ?? lastCharPr(target);
      rebuildParagraph(target, floating ? [...object(charPr), ...items] : [...items, ...object(charPr)], { emptyCharPr: charPr });
      if (!floating) centered(target);
      dropLayout(target);
    } else {
      const model = last || makeParagraph(format);
      const charPr = firstTextCharPr(model);
      const paraPr = String(doc.header.ensureParaPr(model.attrs.paraPrIDRef ?? format.paraPr, { align: ALIGN_CODES[align] || "CENTER", indent: 0 }));
      cellSubList(anchor.cell.tc).children.push(makeParagraph({ paraPr, style: model.attrs.styleIDRef ?? format.style, charPr, items: object(charPr) }));
    }
    return { blocks: [anchor.cell.block], notes };
  }
  // 3) 블록 뒤: 띄운 그림은 그 블록의 문단에 붙인다 (빈 문단이 생겨 쪽이 늘지 않게), 글자처럼은 새 문단
  if (floating && block) {
    const items = paragraphItems(block.p);
    const charPr = items.find((item) => item.type === "text")?.charPr ?? lastCharPr(block.p);
    rebuildParagraph(block.p, [...object(charPr), ...items], { emptyCharPr: charPr });
    dropLayout(block.p);
    return { blocks: [block.index], notes };
  }
  const paraPr = String(doc.header.ensureParaPr(format.paraPr, { align: ALIGN_CODES[align] || "CENTER", indent: 0 }));
  const p = makeParagraph({ paraPr, style: format.style, charPr: format.charPr, items: object(format.charPr) });
  const at = block ? root.children.indexOf(block.p) + 1 : root.children.length;
  root.children.splice(at, 0, p);
  return { blocks: [listBlocks(doc).find((item) => item.p === p)?.index], notes };
};

// ── 그림 고치기·지우기 ────────────────────────────────────────────────

const mmOf = (unit) => Math.round((Number(unit) / HWP_PER_MM) * 10) / 10;
const signedOffset = (value) => { const n = Number(value) || 0; return n > 2 ** 31 ? n - 2 ** 32 : n; };

// 겹침 차례(zOrder)를 갖는 개체: 그림과 그리기 개체. 같은 자리(구역 본문, 한 표 칸, 한 묶음 안)에 놓인 것끼리 차례를 겨룬다
const Z_SHAPES = new Set(["hp:pic", "hp:line", "hp:rect", "hp:ellipse", "hp:arc", "hp:polygon", "hp:curve", "hp:connectLine", "hp:container", "hp:ole", "hp:textart"]);
const Z_SCOPES = new Set(["hp:tc", "hp:container"]);

/** pic과 차례를 겨루는 개체들 (문서 차례) */
const zGroup = (section, pic) => {
  const found = collectWithTrail(section.xml.root, (node) => Z_SHAPES.has(node.name));
  const scopeOf = (trail) => [...trail].reverse().find((node) => Z_SCOPES.has(node.name)) || null;
  const mine = found.find((item) => item.node === pic);
  if (!mine) return [pic];
  const scope = scopeOf(mine.trail);
  return found.filter((item) => scopeOf(item.trail) === scope).map((item) => item.node);
};
const zOf = (node) => Number(node.attrs.zOrder) || 0;

/** 문서 차례의 그림 목록 (본문·표 칸·글상자 안): { pic, p(바로 위 문단), top(맨 위 문단), block, table, info } */
export const listPictureEntries = (doc) => {
  const blocks = listBlocks(doc);
  const entries = [];
  doc.sections.forEach((section) => {
    for (const { node: pic, trail } of collectWithTrail(section.xml.root, (node) => node.name === "hp:pic")) {
      const top = trail[1]; // 구역 뿌리 바로 아래의 문단
      const p = [...trail].reverse().find((node) => node.name === "hp:p") || top;
      const block = blocks.find((item) => item.p === top);
      const layout = pictureLayout(pic);
      const pos = child(pic, "hp:pos");
      const sz = child(pic, "hp:sz");
      const group = zGroup(section, pic);
      const above = group.filter((node) => node !== pic && (zOf(node) > zOf(pic) || (zOf(node) === zOf(pic) && group.indexOf(node) > group.indexOf(pic)))).length;
      entries.push({
        pic, p, top, block, section,
        info: {
          ...(layout !== "inline" && group.length > 1 ? { stack: { rank: above + 1, total: group.length } } : {}),
          block: block?.index, table: trail.some((node) => node.name === "hp:tbl"), layout,
          width: mmOf(sz?.attrs.width), height: mmOf(sz?.attrs.height),
          x: layout === "inline" ? null : mmOf(signedOffset(pos?.attrs.horzOffset)), y: layout === "inline" ? null : mmOf(signedOffset(pos?.attrs.vertOffset)),
        },
      });
    }
  });
  return entries;
};
export const listPictures = (doc) => listPictureEntries(doc).map((entry) => entry.info);

const pictureAtNumber = (doc, value) => {
  const entries = listPictureEntries(doc);
  const found = pictureNumber(value, entries.length);
  if (found.error) throw new OpError(found.error);
  return entries[found.number - 1];
};

/** 이미 넣은 그림의 크기·배치·자리를 고친다 (바꾸라고 한 것만) */
export const setPicture = (doc, { picture, ...patch }) => {
  checkPictureArgs(OpError, patch);
  const entry = pictureAtNumber(doc, picture);
  const { wrap, x_mm: xMm, y_mm: yMm } = patch;
  if ((xMm !== undefined || yMm !== undefined) && (wrap ?? entry.info.layout) === "inline") throw new OpError("x_mm·y_mm는 띄운 그림(wrap: front·behind)에만 써요. 글자처럼 놓인 그림은 wrap을 함께 front·behind로 주세요.");
  if (patch.order && (wrap ?? entry.info.layout) === "inline") throw new OpError("글자처럼 놓인 그림은 겹침 순서가 없어요. wrap을 front(글 앞으로)나 behind(글 뒤로)로 함께 주세요.");
  patchPicture(entry.pic, { widthMm: patch.width_mm, heightMm: patch.height_mm, wrap, xMm, yMm, hwpPerMm: HWP_PER_MM });
  if (patch.order) {
    const group = zGroup(entry.section, entry.pic);
    for (const { index, z } of planZOrder(group.map(zOf), group.indexOf(entry.pic), patch.order)) group[index].attrs.zOrder = String(z);
  }
  dropLayout(entry.p);
  return { block: entry.block?.index, info: listPictureEntries(doc)[Number(picture) - 1].info };
};

/** 그림을 지운다. 그림만 있던 본문 문단은 함께 지운다 (빈 문단이 남아 쪽이 늘지 않게) */
export const deletePicture = (doc, { picture }) => {
  const entry = pictureAtNumber(doc, picture);
  const items = paragraphItems(entry.p).filter((item) => item.el !== entry.pic);
  if (items.length === paragraphItems(entry.p).length) throw new OpError("이 그림은 문단 안에 단순하게 놓이지 않아 지우지 못했어요. 한글에서 지워 주세요.");
  rebuildParagraph(entry.p, items);
  dropLayout(entry.p);
  let removedParagraph = false;
  if (entry.p === entry.top && !items.length && !paragraphText(entry.p).trim()) {
    const root = entry.section.xml.root;
    if (elements(root, "hp:p").length > 1) { root.children.splice(root.children.indexOf(entry.p), 1); removedParagraph = true; }
  }
  return { block: entry.block?.index, removedParagraph };
};

/** 그림을 넣는다. 결과에 넣은 그림의 번호(picture)를 담는다 */
export const insertImage = (doc, args) => {
  const before = new Set(listPictureEntries(doc).map((entry) => entry.pic));
  const result = insertImageAt(doc, args);
  const at = listPictureEntries(doc).findIndex((entry) => !before.has(entry.pic));
  return at >= 0 ? { ...result, picture: at + 1 } : result;
};
