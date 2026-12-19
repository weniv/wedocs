// DOCX AI 편집 명령. hwpx/ops.js와 이름·인자·결과가 같고(common/commands.js가 결과 글을 맞춘다), Word 문서 짜임에 맞춰 고친다.
//
// 자리 가리키기: 본문 맨 위 문단과 표를 차례로 "블록"이라 부르고 1부터 번호를 매긴다. 콘텐츠 컨트롤로 감싼 문단·표는 그 안을 편다.
// 표는 "표 1, 표 2 …", 칸은 행·열 1부터. 누름틀은 Word의 콘텐츠 컨트롤(w:sdt)이다.
// 새로 넣는 내용은 문서에 있는 스타일(제목 1~3, 인용, 목록 단락, 표 구분선)과 목록 번호를 쓴다 — Word 탐색 창·목차에 잡힌다.
import { child, cloneNode, elements, findAll, findFirst, isEl } from "../common/xml.js";
import { OpError, prepareFieldValues } from "../common/commands.js";
import { checkParagraphLook, checkTextLook } from "../common/formatInput.js";
import { manyMessage, notFoundMessage } from "../common/findHints.js";
import { borderReading, columnRatio, describeCellBorder, everyCell, paddingUnits, planCellBorders, resolveCells } from "../common/cells.js";
import { acceptsTableRowValues, prepareTableRows, validateTableRowCells } from "../common/tableRows.js";
import { collectTableReading, prepareTableReading, tableCellInRows, tableParagraphLines } from "../common/tableReading.js";
import { findTextRanges, sliceTextContext } from "../common/textSearch.js";
import { markdownInline, markdownToBlocks } from "../common/markdown.js";
import { imageInfo } from "../common/image.js";
import { PPR_ORDER, TCPR_ORDER, TWIP, borderAttrs, parseBorder, parseTableBorders, placeChild, setChild } from "./styles.js";
import { makePicture } from "./picture.js";
import { patchDrawing, pictureInfo } from "./pictureXml.js";
import { checkPictureArgs, collectWithTrail, pictureNumber, planZOrder } from "../common/pictures.js";
import {
  blockList,
  cellAt,
  firstTextCharPr,
  inlineText,
  makeParagraph,
  markCharPr,
  paragraphContext,
  paragraphItems,
  paragraphText,
  paragraphTextBoxes,
  rebuildParagraph,
  rowCells,
  tableGrid,
  tableRows,
  tableStyleOf,
  textToItems,
} from "./text.js";

export { OpError };

const WP_NS = "http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing";
const R_NS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";

const el = (name, attrs = {}, children = []) => ({ name, attrs, children });

// ── 블록 ──────────────────────────────────────────────────────────────

/** 본문의 블록들: [{ index, kind: "paragraph"|"table", el, p?, tbl?, parent }] */
export const listBlocks = (doc) =>
  blockList(doc.body).map((block, index) => ({ ...block, index: index + 1, p: block.kind === "paragraph" ? block.el : null, tbl: block.kind === "table" ? block.el : null }));

/** 본문 맨 위의 표들 */
export const listTables = (doc) =>
  listBlocks(doc)
    .filter((block) => block.kind === "table")
    .map((block, index) => ({ number: index + 1, block: block.index, tbl: block.tbl, parent: block.parent }));

const blockAt = (doc, index) => {
  const blocks = listBlocks(doc);
  const block = blocks[Number(index) - 1];
  if (!block) throw new OpError(`블록 ${index}이(가) 없어요. 블록은 1~${blocks.length}번이에요 (read_document로 확인).`);
  return { block, blocks };
};

/** block으로 좁혔는데 그 블록이 없을 때의 오류 글 */
const missingBlock = (doc, index) => `블록 ${index}이(가) 없어요. 블록은 1~${listBlocks(doc).length}번이에요 (read_document로 확인).`;

/** 표 칸 안에 든 표들 (칸 차례, 한 단계만). 안쪽 표 번호 "1-2"의 2가 이 차례다 */
const innerTables = (tbl) => tableGrid(tbl).rows.flatMap((row) => row.cells.flatMap((cell) => blockList(cell.tc).filter((block) => block.kind === "table").map((block) => block.el)));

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

/** node 아래에서 target을 바로 품은 요소 */
const findParent = (node, target) => {
  for (const item of node.children || []) {
    if (item === target) return node;
    if (isEl(item)) {
      const found = findParent(item, target);
      if (found) return found;
    }
  }
  return null;
};

/** 본문 끝(구역 설정 앞) 자리 */
const bodyEnd = (body) => {
  const index = body.children.findIndex((item) => item.name === "w:sectPr");
  return index < 0 ? body.children.length : index;
};

/** 블록 자리에 넣기 (position: "after" | "before"). 블록이 없으면 본문 끝에 */
const insertAt = (doc, anchor, position, elementsToInsert) => {
  if (!anchor) {
    doc.body.children.splice(bodyEnd(doc.body), 0, ...elementsToInsert);
    return;
  }
  const parent = anchor.parent;
  const at = parent.children.indexOf(anchor.el);
  parent.children.splice(position === "after" ? at + 1 : at, 0, ...elementsToInsert);
};

/** 문단 사본의 겹치면 안 되는 번호(w14:paraId 등)를 지운다 */
const stripIds = (node) => {
  if (!isEl(node)) return node;
  for (const key of ["w14:paraId", "w14:textId", "w:rsidR", "w:rsidRPr", "w:rsidRDefault", "w:rsidP", "w:rsidTr"]) delete node.attrs[key];
  for (const item of node.children) stripIds(item);
  return node;
};

// ── 용지 ──────────────────────────────────────────────────────────────

/** 첫 구역의 용지 크기·여백 (HWPUNIT). 머리말·꼬리말 거리는 본문 여백에 들어 있어 따로 더하지 않는다 */
export const pageOf = (doc) => {
  const sectPr = findFirst(doc.body, "w:sectPr");
  const size = child(sectPr, "w:pgSz");
  const margin = child(sectPr, "w:pgMar");
  const n = (value, fallback) => (Number.isFinite(Number(value)) ? Math.abs(Number(value)) : fallback);
  return {
    width: n(size?.attrs["w:w"], 11906) * TWIP,
    height: n(size?.attrs["w:h"], 16838) * TWIP,
    left: n(margin?.attrs["w:left"] ?? margin?.attrs["w:start"], 1440) * TWIP,
    right: n(margin?.attrs["w:right"] ?? margin?.attrs["w:end"], 1440) * TWIP,
    top: n(margin?.attrs["w:top"], 1440) * TWIP,
    bottom: n(margin?.attrs["w:bottom"], 1440) * TWIP,
    header: 0,
    footer: 0,
    gutter: n(margin?.attrs["w:gutter"], 0) * TWIP,
  };
};
export const bodyWidth = (page) => page.width - page.left - page.right - page.gutter;

// ── 글 모양 고르기 ─────────────────────────────────────────────────────

const itemsOf = (doc, p, tblStyle = null) => paragraphItems(p, { header: doc.header, tblStyle });

/** 문단 모양 번호 */
const paraIdOf = (doc, p, tblStyle = null) => doc.header.paraId(paragraphContext(p, tblStyle), child(p, "w:pPr"));

const formatOfParagraph = (doc, p, tblStyle = null) => {
  const items = itemsOf(doc, p, tblStyle);
  const own = paraIdOf(doc, p, tblStyle);
  // '문단 앞에서 쪽 나눔'은 그 문단만의 것이라 새 문단이 물려받지 않는다 (넣은 문단마다 새 쪽이 되지 않게)
  const paraPr = doc.header.paraPr(own)?.pageBreakBefore ? doc.header.ensureParaPr(own, { pageBreakBefore: false }) : own;
  return { paraPr, charPr: firstTextCharPr(items, markCharPr(p, doc.header, tblStyle)), style: paragraphContext(p).pStyle };
};

/** 본문 문단인지 (제목·목록이 아닌 문단) */
const isBodyParagraph = (doc, p) => {
  const para = doc.header.paraPr(paraIdOf(doc, p));
  return para?.outlineLevel === null && !para?.numbering;
};

/** 가장 많이 쓴 글자 모양 (본문 글자: 제목·목록은 세지 않는다) */
const commonCharPr = (doc) => {
  const counts = new Map();
  for (const block of listBlocks(doc)) {
    if (block.kind !== "paragraph" || !isBodyParagraph(doc, block.p)) continue;
    for (const item of itemsOf(doc, block.p)) if (item.type === "text") counts.set(item.charPr, (counts.get(item.charPr) || 0) + item.text.length);
  }
  let best = null;
  for (const [id, count] of counts) if (!best || count > best[1]) best = [id, count];
  return best ? best[0] : null;
};

/** 본문 문단의 모양: 가장 많이 쓴 글자 모양을 쓰는 문단 (없으면 기본 문단 스타일) */
// 가운데·오른쪽 정렬 문단은 본문 모양의 본보기로 쓰지 않는다 (새 본문이 정렬을 물려받지 않게)
const CENTERED = new Set(["CENTER", "RIGHT"]);
const bodyFormat = (doc) => {
  const charPr = commonCharPr(doc);
  const sample = charPr === null ? null : listBlocks(doc).find((block) => block.kind === "paragraph" && paragraphText(block.p).trim() && isBodyParagraph(doc, block.p) && !CENTERED.has(doc.header.paraPr(formatOfParagraph(doc, block.p).paraPr)?.align) && firstTextCharPr(itemsOf(doc, block.p), null) === charPr);
  if (sample) return { ...formatOfParagraph(doc, sample.p), charPr };
  return { paraPr: doc.header.paraId({}, null), charPr: charPr ?? doc.header.charId({}, null), style: null };
};

const BULLET = /^\s*([•·○◦●\-–□■▪◇◆※▶▷]|\d{1,2}[.)]|[가-하][.)])\s+/;

/** 문서에 이미 있는 제목(크거나 굵은 짧은 문단)과 글 목록 기호(□ ○ - …)의 모양 */
const documentLooks = (doc) => {
  const body = bodyFormat(doc);
  const bodyLook = doc.header.charPr(body.charPr);
  const bySize = new Map();
  const bullets = [];
  let usesHeadingStyles = false;
  for (const block of listBlocks(doc)) {
    if (block.kind !== "paragraph") continue;
    const text = paragraphText(block.p).trim();
    if (!text) continue;
    const format = formatOfParagraph(doc, block.p);
    const para = doc.header.paraPr(format.paraPr);
    if (para?.outlineLevel !== null && para?.outlineLevel !== undefined) usesHeadingStyles = true;
    const look = doc.header.charPr(format.charPr);
    const bullet = text.match(BULLET);
    if (bullet && !/^\d|^[가-하]/.test(bullet[1]) && !para?.numbering) {
      bullets.push({ marker: bullet[1], format });
      continue;
    }
    if (!look || text.length > 60 || para?.numbering) continue;
    if (look.size > (bodyLook?.size || 10) || (look.bold && !bodyLook?.bold)) {
      if (!bySize.has(look.size)) bySize.set(look.size, format);
    }
  }
  const headings = [...bySize.entries()].sort((a, b) => b[0] - a[0]).map(([size, format]) => ({ size, format }));
  return { body, headings, bullets, usesHeadingStyles };
};

/** 토막 줄(굵게·기울임 등) → 문단 항목 */
const runsToItems = (doc, runs, baseCharPr, wraps = []) =>
  runs.flatMap((run) => {
    const patch = {};
    if (run.bold) patch.bold = true;
    if (run.italic) patch.italic = true;
    if (run.strike) patch.strike = true;
    if (run.underline) patch.underline = true;
    if (run.code) patch.font = "Consolas";
    const charPr = Object.keys(patch).length ? String(doc.header.ensureCharPr(baseCharPr, patch)) : String(baseCharPr);
    return textToItems(run.text, charPr, wraps);
  });

const paragraph = (doc, { paraPr, charPr, items = [], pageBreak = false }) => makeParagraph({ header: doc.header, paraPr, charPr, items, pageBreak });

// ── 표 만들기 ─────────────────────────────────────────────────────────

/** 토막 줄을 줄 바꿈(\n)마다 나눈다 (칸 안의 줄은 문단으로) */
const splitRunsByLine = (runs) => {
  const lines = [[]];
  for (const run of runs) {
    run.text.split("\n").forEach((part, index) => {
      if (index > 0) lines.push([]);
      if (part) lines[lines.length - 1].push({ ...run, text: part });
    });
  }
  return lines;
};

const SINGLE = { "w:val": "single", "w:sz": "4", "w:space": "0", "w:color": "auto" };

/**
 * 새 표. rows: 칸마다 토막 줄 [[runs]] (첫 행이 머리 행이면 header: true). width: 본문 폭 (HWPUNIT)
 */
const buildTable = (doc, { rows, header = true, width, format, align = [], widths: ratio }) => {
  const colCount = Math.max(1, ...rows.map((row) => row.length));
  const tblStyle = doc.header.styleIdByName("Table Grid");
  const total = Math.max(1000, Math.round(width / TWIP));
  const lengthOf = (runs) => Math.max(...splitRunsByLine(runs || []).map((line) => line.reduce((sum, run) => sum + [...run.text].reduce((n, ch) => n + (ch.charCodeAt(0) > 0x2e80 ? 2 : 1), 0), 0)), 0);
  const weights = ratio ? columnRatio(ratio, colCount) : Array.from({ length: colCount }, (_item, col) => Math.min(60, Math.max(8, ...rows.map((row) => lengthOf(row[col])))));
  const sum = weights.reduce((acc, value) => acc + value, 0);
  const widths = weights.map((value) => Math.floor((total * value) / sum));
  widths[colCount - 1] = total - widths.slice(0, -1).reduce((acc, value) => acc + value, 0);
  const plain = { indent: 0, left: 0, right: 0, prev: 0, next: 0, lineSpacing: 100 };
  const bodyPara = String(doc.header.ensureParaPr(format.paraPr, plain));
  const centerPara = String(doc.header.ensureParaPr(format.paraPr, { ...plain, align: "CENTER" }));
  const rightPara = String(doc.header.ensureParaPr(format.paraPr, { ...plain, align: "RIGHT" }));
  const trs = rows.map((cells, rowIndex) => {
    const isHeader = header && rowIndex === 0;
    const tcs = [];
    for (let col = 0; col < colCount; col += 1) {
      const base = isHeader ? String(doc.header.ensureCharPr(format.charPr, { bold: true })) : String(format.charPr);
      const alignment = isHeader ? "center" : align[col];
      const paraPr = alignment === "center" ? centerPara : alignment === "right" ? rightPara : bodyPara;
      const paragraphs = splitRunsByLine(cells[col] || []).map((line) => paragraph(doc, { paraPr, charPr: base, items: runsToItems(doc, line, base) }));
      const tcPr = el("w:tcPr", {}, [
        el("w:tcW", { "w:w": String(widths[col]), "w:type": "dxa" }),
        ...(isHeader ? [el("w:shd", { "w:val": "clear", "w:color": "auto", "w:fill": "EDEDED" })] : []),
        el("w:vAlign", { "w:val": "center" }),
      ]);
      tcs.push(el("w:tc", {}, [tcPr, ...paragraphs]));
    }
    return el("w:tr", {}, [...(isHeader ? [el("w:trPr", {}, [el("w:tblHeader")])] : []), ...tcs]);
  });
  const tblPr = el("w:tblPr", {}, [
    ...(tblStyle ? [el("w:tblStyle", { "w:val": tblStyle })] : []),
    el("w:tblW", { "w:w": String(total), "w:type": "dxa" }),
    el("w:tblBorders", {}, ["top", "left", "bottom", "right", "insideH", "insideV"].map((side) => el(`w:${side}`, { ...SINGLE }))),
    el("w:tblLook", { "w:val": "04A0", "w:firstRow": header ? "1" : "0", "w:lastRow": "0", "w:firstColumn": "1", "w:lastColumn": "0", "w:noHBand": "0", "w:noVBand": "1" }),
  ]);
  return el("w:tbl", {}, [tblPr, el("w:tblGrid", {}, widths.map((w) => el("w:gridCol", { "w:w": String(w) }))), ...trs]);
};

// ── 설계도 → 문단 ─────────────────────────────────────────────────────

const HEADING_GROW = { 1: 6, 2: 4, 3: 2, 4: 1, 5: 0, 6: 0 };

/**
 * 마크다운 설계도들 → 문단·표(w:p, w:tbl)들
 * @param {object} format 본문 문단 모양 { paraPr, charPr, style }
 */
const blocksToElements = (doc, blocks, { format, width, looks = null }) => {
  const out = [];
  const { header } = doc;
  const bodySize = header.charPr(format.charPr)?.size || 10;
  let pendingBreak = false;
  let list = null; // 지금 이어지는 목록 { numId, ordered }
  const push = (spec) => {
    out.push(paragraph(doc, { ...spec, pageBreak: pendingBreak }));
    pendingBreak = false;
  };
  const styleContext = (name) => {
    const styleId = header.styleIdByName(name);
    return styleId ? { paraPr: header.paraId({ pStyle: styleId }, null), charPr: header.charId({ pStyle: styleId }, null) } : null;
  };
  for (const block of blocks) {
    if (block.kind !== "list") list = null;
    switch (block.kind) {
      case "heading": {
        const level = Math.min(6, block.level || 1);
        // 문서가 제목 스타일을 쓰거나 손으로 꾸민 제목이 없으면 Word 제목 스타일(탐색 창·목차에 잡힌다)
        const styled = (!looks || looks.usesHeadingStyles || !looks.headings.length) && styleContext(`heading ${level}`);
        if (styled) {
          push({ ...styled, items: runsToItems(doc, block.runs, styled.charPr) });
          break;
        }
        const existing = looks?.headings.length ? looks.headings[Math.min(looks.headings.length - 1, level - 1)] : null;
        if (existing) {
          push({ paraPr: existing.format.paraPr, charPr: existing.format.charPr, items: runsToItems(doc, block.runs, existing.format.charPr) });
          break;
        }
        const charPr = String(header.ensureCharPr(format.charPr, { bold: true, size: bodySize + HEADING_GROW[level] }));
        const paraPr = String(header.ensureParaPr(format.paraPr, { prev: level <= 2 ? 1200 : 800, next: 400, indent: 0 }));
        push({ paraPr, charPr, items: runsToItems(doc, block.runs, charPr) });
        break;
      }
      case "list": {
        const level = Math.min(8, block.level || 0);
        const sample = !block.ordered && level === 0 ? looks?.bullets[0] : null;
        if (sample) {
          // 문서가 글로 쓴 목록 기호(□ ○ - …)와 모양을 따른다
          const items = [...textToItems(`${sample.marker} `, sample.format.charPr), ...runsToItems(doc, block.runs, sample.format.charPr)];
          push({ paraPr: sample.format.paraPr, charPr: sample.format.charPr, items });
          break;
        }
        if (!list || list.ordered !== !!block.ordered) list = { numId: doc.numbering.addList(block.ordered ? "decimal" : "bullet"), ordered: !!block.ordered };
        const listStyle = header.styleIdByName("List Paragraph");
        const base = header.paraId({ pStyle: listStyle || format.style }, null);
        const paraPr = String(header.ensureParaPr(base, { numbering: { numId: list.numId, ilvl: level } }));
        const charPr = String(header.moveChar(format.charPr, header.contextOfPara(paraPr)));
        push({ paraPr, charPr, items: runsToItems(doc, block.runs, charPr) });
        break;
      }
      case "quote": {
        const styled = styleContext("Quote");
        if (styled) {
          push({ ...styled, items: runsToItems(doc, block.runs, styled.charPr) });
          break;
        }
        const paraPr = String(header.ensureParaPr(format.paraPr, { left: 2000 }));
        const charPr = String(header.ensureCharPr(format.charPr, { color: "#595959" }));
        push({ paraPr, charPr, items: runsToItems(doc, block.runs, charPr) });
        break;
      }
      case "code": {
        const charPr = String(header.ensureCharPr(format.charPr, { font: "Consolas", size: Math.max(8, bodySize - 1) }));
        const paraPr = String(header.ensureParaPr(format.paraPr, { align: "LEFT", left: 800, indent: 0, lineSpacing: 100, prev: 0, next: 0 }));
        for (const line of block.text.split("\n")) push({ paraPr, charPr, items: textToItems(line, charPr) });
        break;
      }
      case "table":
        if (pendingBreak) push({ paraPr: format.paraPr, charPr: format.charPr });
        out.push(buildTable(doc, { rows: [block.header, ...block.rows], header: true, width, format, align: block.align || [] }));
        break;
      case "pageBreak":
        // 쪽 나누기는 다음 문단 맨 앞에 넣는다
        pendingBreak = true;
        break;
      case "rule":
        push({ paraPr: format.paraPr, charPr: format.charPr });
        break;
      default:
        push({ paraPr: format.paraPr, charPr: format.charPr, items: runsToItems(doc, block.runs || [], format.charPr) });
    }
  }
  if (pendingBreak) push({ paraPr: format.paraPr, charPr: format.charPr });
  return out;
};

/** 본문이 표로 끝나면 뒤에 빈 문단을 둔다 (Word도 표 뒤에 문단 하나를 둔다) */
const ensureTrailingParagraph = (doc, format) => {
  const body = doc.body;
  const blocks = body.children.filter((item) => isEl(item) && item.name !== "w:sectPr");
  const last = blocks[blocks.length - 1];
  if (!last || last.name === "w:tbl") body.children.splice(bodyEnd(body), 0, paragraph(doc, { paraPr: format.paraPr, charPr: format.charPr }));
};

// ── 읽기 ──────────────────────────────────────────────────────────────

const clip = (text, max) => (text.length > max ? `${text.slice(0, max)}…` : text);

/** 콘텐츠 컨트롤의 종류·이름·글 */
const describeControl = (sdt) => {
  const sdtPr = child(sdt, "w:sdtPr");
  const content = child(sdt, "w:sdtContent");
  const showing = !!child(sdtPr, "w:showingPlcHdr");
  const blockLevel = (content?.children || []).some((item) => item.name === "w:p" || item.name === "w:tbl");
  const text = blockLevel ? blockList(content).map((block) => (block.kind === "paragraph" ? paragraphText(block.el) : "")).join("\n") : paragraphText({ name: "w:p", attrs: {}, children: content?.children || [] });
  const type = child(sdtPr, "w14:checkbox") ? "checkbox" : child(sdtPr, "w:date") ? "date" : child(sdtPr, "w:dropDownList") ? "dropDownList" : child(sdtPr, "w:comboBox") ? "comboBox" : child(sdtPr, "w:text") ? "text" : child(sdtPr, "w:picture") ? "picture" : child(sdtPr, "w:group") ? "group" : child(sdtPr, "w15:repeatingSection") || child(sdtPr, "w15:repeatingSectionItem") ? "repeatingSection" : child(sdtPr, "w:docPartObj") || child(sdtPr, "w:docPartList") ? "docPart" : "richText";
  const locked = /^(?:contentLocked|sdtContentLocked)$/.test(child(sdtPr, "w:lock")?.attrs["w:val"] || "");
  const readOnlyReason = locked ? "문서에서 내용을 잠갔어요" : child(sdtPr, "w:dataBinding") ? "XML 데이터에 연결된 컨트롤이에요" : !["text", "richText"].includes(type) ? "글만 입력하는 컨트롤이 아니에요" : "";
  return {
    id: child(sdtPr, "w:id")?.attrs["w:val"] || "",
    type,
    readOnly: !!readOnlyReason,
    readOnlyReason,
    name: child(sdtPr, "w:alias")?.attrs["w:val"] || child(sdtPr, "w:tag")?.attrs["w:val"] || "",
    tag: child(sdtPr, "w:tag")?.attrs["w:val"] || "",
    direction: showing ? text : "",
    text: showing ? "" : text,
    blockLevel,
    sdt,
  };
};

/** 누름틀(콘텐츠 컨트롤) 목록: [{ id, name, direction, text, block, where, sdt }]. 목차·표지 같은 문서 조각은 뺀다 */
export const listFields = (doc) => {
  const fields = [];
  const blocks = listBlocks(doc);
  const indexOf = new Map(blocks.map((block) => [block.el, block.index]));
  const firstBlockIn = (node) => {
    for (const item of node.children || []) {
      if (!isEl(item)) continue;
      if (indexOf.has(item)) return indexOf.get(item);
      const inner = firstBlockIn(item);
      if (inner) return inner;
    }
    return null;
  };
  const visit = (node, block, where, inheritedReadOnly = "") => {
    for (const item of node?.children || []) {
      if (!isEl(item)) continue;
      const here = indexOf.get(item) ?? block;
      if (item.name === "w:sdt") {
        const field = describeControl(item);
        if (inheritedReadOnly) { field.readOnly = true; field.readOnlyReason = inheritedReadOnly; }
        if (field.type !== "docPart") fields.push({ ...field, block: field.blockLevel ? firstBlockIn(child(item, "w:sdtContent")) ?? here : here, where });
        visit(child(item, "w:sdtContent"), here, where, field.readOnly ? field.readOnlyReason : "");
        continue;
      }
      if (item.name === "w:tbl") {
        for (const row of tableGrid(item).rows) for (const cell of row.cells) visit(cell.tc, here, `${where ? `${where} ` : ""}칸(${cell.row + 1},${cell.col + 1})`, inheritedReadOnly);
        continue;
      }
      visit(item, here, where, inheritedReadOnly);
    }
  };
  visit(doc.body, null, "");
  return fields;
};

const charSummary = (doc, charPrId, bodyId) => {
  if (charPrId === null || String(charPrId) === String(bodyId)) return "";
  const look = doc.header.charPr(charPrId);
  const body = doc.header.charPr(bodyId);
  if (!look) return "";
  const parts = [];
  if (look.size !== body?.size) parts.push(`${look.size}pt`);
  if (look.bold && !body?.bold) parts.push("굵게");
  if (look.italic && !body?.italic) parts.push("기울임");
  if (look.underline && !body?.underline) parts.push("밑줄");
  if (look.textColor && look.textColor.toUpperCase() !== "#000000" && look.textColor !== body?.textColor) parts.push(look.textColor);
  return parts.join(" ");
};

const ALIGN_NAMES = { CENTER: "가운데", RIGHT: "오른쪽", DISTRIBUTE: "배분" };

/** 표를 글로 (행마다 한 줄, 칸은 | 로) */
const tableLines = (tbl, { indent = "    ", maxCell = 200, id = null } = {}) => {
  const lines = [];
  let inner = 0;
  const innerLabel = (el) => {
    inner += 1;
    return `[안쪽 표 ${id !== null ? `${id}-${inner} ` : ""}${tableGrid(el).rowCount}×${tableGrid(el).colCount}]`;
  };
  for (const row of tableGrid(tbl).rows) {
    const cells = row.cells.map((cell) => {
      const text = blockList(cell.tc)
        .map((block) => (block.kind === "paragraph" ? paragraphText(block.el) : innerLabel(block.el)))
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
    const borders = includeFormat ? borderReading(new Map(tableGrid(tbl).rows.flatMap((row) => row.cells.map((cell) => [cell.tc, describeCellBorder(cellBorderLook(tbl, cell))])))) : null;
    if (borders?.common) yield `${indent}(이 표 칸은 대개 ${borders.common}. 다른 칸에만 테두리를 적어요)`;
    for (const row of tableGrid(tbl).rows) {
      for (const cell of row.cells) {
        const selected = !selectedRows || tableCellInRows(cell, selectedRows);
        const blocks = blockList(cell.tc);
        const meaningful = selected && blocks.some(block => block.kind === "table" || paragraphText(block.el).trim());
        if (selected) {
          const span = cell.rowSpan > 1 || cell.colSpan > 1 ? ` (합침 ${cell.rowSpan}×${cell.colSpan})` : "";
          const first = blocks.find((block) => block.kind === "paragraph")?.el;
          const cp = first && doc.header.charPr(firstTextCharPr(itemsOf(doc, first, tableStyleOf(tbl)), markCharPr(first, doc.header, tableStyleOf(tbl))));
          const pp = first && doc.header.paraPr(paraIdOf(doc, first, tableStyleOf(tbl)));
          const border = borders ? borders.of(cell.tc) : "";
          const format = includeFormat ? ` [${cp?.size ?? 10}pt, 정렬 ${(pp?.align || "LEFT").toLowerCase()}, 세로 ${child(child(cell.tc, "w:tcPr"), "w:vAlign")?.attrs["w:val"] || "top"}${border ? `, ${border}` : ""}]` : "";
          yield `${indent}(${cell.row + 1},${cell.col + 1})${span}${format}`;
          if (!meaningful) yield `${indent}  (빈 칸)`;
        }
        for (const block of blocks) {
          if (block.kind === "paragraph") {
            if (selected && meaningful) for (const line of tableParagraphLines(paragraphText(block.el))) yield `${indent}  ${line}`;
            continue;
          }
          count += 1;
          if (selected) {
            const innerGrid = tableGrid(block.el);
            yield `${indent}  [안쪽 표 ${id}-${count} (${innerGrid.rowCount}행 × ${innerGrid.colCount}열)]`;
            yield* visit(block.el, `${indent}    `, `${id}-${count}`);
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

/** 문서를 블록 번호와 함께 읽는다 */
export const readDocument = (doc, { from = 1, to = Infinity, maxChars = 60000 } = {}) => {
  const blocks = listBlocks(doc);
  const tableNumberOf = new Map(listTables(doc).map((table) => [table.tbl, table.number]));
  const bodyId = commonCharPr(doc);
  const count = doc.numbering.counter();
  const lines = [];
  for (const block of blocks) {
    // 목록 번호는 앞 문단까지 세어야 맞는다 (읽는 범위 밖도 센다)
    const para = block.kind === "paragraph" ? doc.header.paraPr(paraIdOf(doc, block.p)) : null;
    const label = para?.numbering ? count(para.numbering.numId, para.numbering.ilvl)?.text : null;
    if (block.index < from || block.index > to) continue;
    if (block.kind === "table") {
      const grid = tableGrid(block.tbl);
      lines.push(`[${block.index}] 표 ${tableNumberOf.get(block.tbl)} (${grid.rowCount}행 × ${grid.colCount}열)`);
      lines.push(...tableLines(block.tbl, { id: tableNumberOf.get(block.tbl) }));
      continue;
    }
    const notes = [];
    const style = doc.header.styleById(para?.styleId);
    if (style && style.styleId !== doc.header.defaultParagraphStyle) notes.push(style.name);
    if (label) notes.push(`목록 ${label}`);
    const look = charSummary(doc, firstTextCharPr(itemsOf(doc, block.p), null), bodyId);
    if (look) notes.push(look);
    if (para && ALIGN_NAMES[para.align]) notes.push(ALIGN_NAMES[para.align]);
    if (itemsOf(doc, block.p).some((item) => item.type === "object" && item.el.name === "w:br" && item.el.attrs["w:type"] === "page")) notes.push("쪽 나눔");
    if (child(child(block.p, "w:pPr"), "w:sectPr")) notes.push("구역 끝");
    const prefix = notes.length ? `(${notes.join(", ")}) ` : "";
    lines.push(`[${block.index}] ${prefix}${paragraphText(block.p).replace(/\n/g, "⏎") || "(빈 문단)"}`);
    paragraphTextBoxes(block.p).forEach((content, index) => {
      const boxText = blockList(content)
        .map((inner) => (inner.kind === "paragraph" ? paragraphText(inner.el) : tableGrid(inner.el).rows.map((row) => row.cells.map((cell) => cell.paragraphs.map(paragraphText).join(" ")).join(" | ")).join(" / ")))
        .filter(Boolean)
        .join(" / ");
      if (boxText) lines.push(`    글상자${index + 1}: ${boxText.replace(/\n/g, "⏎")}`);
    });
  }
  let text = lines.join("\n");
  if (text.length > maxChars) text = `${text.slice(0, maxChars)}\n… (길어서 잘랐어요. from·to로 나눠 읽어 주세요)`;
  return text;
};

/** 점검(common/docRules.js)이 읽는 모양: 문단 글(자동 번호 포함)과 표의 칸 글을 블록 차례대로 */
export const documentOutline = (doc) => {
  const count = doc.numbering.counter();
  let table = 0;
  return listBlocks(doc).map((block) => {
    if (block.kind === "table") {
      table += 1;
      return { kind: "table", block: block.index, table, cells: tableGrid(block.tbl).rows.flatMap((row) => row.cells.map((cell) => {
        const inner = blockList(cell.tc);
        return { row: cell.row, col: cell.col, rowSpan: cell.rowSpan, colSpan: cell.colSpan,
          text: inner.filter((item) => item.kind === "paragraph").map((item) => paragraphText(item.el)).join("\n"), nested: inner.some((item) => item.kind === "table") };
      })) };
    }
    const para = doc.header.paraPr(paraIdOf(doc, block.p));
    const label = para?.numbering ? count(para.numbering.numId, para.numbering.ilvl)?.text : null;
    // 글머리 기호(•)는 번호가 아니다
    return { kind: "text", block: block.index, text: `${label && /[\d가-힣]/.test(label) ? `${label} ` : ""}${paragraphText(block.p)}` };
  });
};

/** 문서 개요 */
export const documentInfo = (doc) => {
  const blocks = listBlocks(doc);
  const page = pageOf(doc);
  const mm = (unit) => Math.round((unit / 7200) * 25.4);
  const images = findAll(doc.body, "w:drawing").length;
  const sections = findAll(doc.body, "w:sectPr").length || 1;
  const styles = doc.header
    .styles()
    .filter((style) => style.type === "PARA" && !style.hidden)
    .map((style) => style.name);
  return [
    `제목: ${doc.title || "(없음)"}`,
    `형식: Word 문서(DOCX)`,
    `구역 ${sections}개 · 블록 ${blocks.length}개 · 표 ${listTables(doc).length}개 · 그림 ${images}개 · 누름틀(콘텐츠 컨트롤) ${listFields(doc).length}개`,
    `용지: ${mm(page.width)}×${mm(page.height)}mm, 여백 왼쪽 ${mm(page.left)} 오른쪽 ${mm(page.right)} 위 ${mm(page.top)} 아래 ${mm(page.bottom)}mm`,
    `글자 수: ${doc.text().replace(/\s/g, "").length}자`,
    `문단 스타일: ${styles.join(", ")}`,
  ].join("\n");
};

// ── 찾기·바꾸기 ───────────────────────────────────────────────────────

/** 블록의 문단(과 표 칸 안 문단)을 차례로: visit(p, where, tblStyle) */
const eachParagraph = (block, visit) => {
  const walkBlocks = (container, label, tblStyle) => {
    for (const inner of blockList(container)) {
      if (inner.kind === "paragraph") walkParagraph(inner.el, label, tblStyle);
      else walkTable(inner.el, label);
    }
  };
  const walkTable = (tbl, where) => {
    const tblStyle = tableStyleOf(tbl);
    for (const row of tableGrid(tbl).rows) {
      for (const cell of row.cells) walkBlocks(cell.tc, `${where ? `${where} ` : ""}칸(${cell.row + 1},${cell.col + 1})`, tblStyle);
    }
  };
  // 글상자 안 문단도 돈다 (양식 제목·안내문이 글상자에 든 문서가 많다)
  const walkParagraph = (p, where, tblStyle) => {
    visit(p, where, tblStyle);
    paragraphTextBoxes(p).forEach((content, index) => walkBlocks(content, `${where ? `${where} ` : ""}글상자${index + 1}`, null));
  };
  if (block.kind === "paragraph") walkParagraph(block.p, "", null);
  else walkTable(block.tbl, "");
};

/** 글자 자리 → 항목 위치 표 */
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

/** 문단에서 [start, end) 글자를 새 항목으로 바꾼다. 새 글은 바뀐 첫 글자의 모양과 감싸개(링크 등)를 따른다 */
const replaceRange = (doc, p, items, map, start, end, makeItems) => {
  const startPos = map[start];
  const endPos = end > start ? map[end - 1] : null;
  const lastText = [...items].reverse().find((item) => item.type === "text");
  const anchor = startPos ? items[startPos.itemIndex] : lastText;
  const charPr = anchor?.charPr ?? markCharPr(p, doc.header);
  const wraps = anchor?.wraps || [];
  const next = [];
  let inserted = false;
  const insert = () => {
    if (inserted) return;
    next.push(...makeItems(charPr, wraps));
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
  rebuildParagraph(p, next, { header: doc.header });
};

const normalizeQuery = (text) => String(text ?? "");

/** 글 찾기. 표 칸 안도 찾는다 */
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

/** 글 바꾸기. 바꾼 글은 원래 글의 글자 모양을 그대로 쓴다 */
export const replaceText = (doc, { find, replace = "", all = false, block: onlyBlock, matchCase = false }) => {
  const needle = normalizeQuery(find);
  if (!needle) throw new OpError("바꿀 글(find)을 주세요.");
  const targets = [];
  const searched = [];
  for (const block of listBlocks(doc)) {
    if (onlyBlock && block.index !== Number(onlyBlock)) continue;
    eachParagraph(block, (p, where, tblStyle) => {
      const text = paragraphText(p);
      searched.push({ block: block.index, where, text });
      for (const { at, end } of findTextRanges(text, needle, { matchCase })) {
        targets.push({ block: block.index, p, at, end, tblStyle, where, text });
      }
    });
  }
  if (!targets.length) throw new OpError(onlyBlock && !searched.length ? missingBlock(doc, onlyBlock) : notFoundMessage(needle, searched, { block: onlyBlock }));
  if (targets.length > 1 && !all) throw new OpError(manyMessage(needle, targets));
  const byParagraph = new Map();
  for (const target of targets) {
    if (!byParagraph.has(target.p)) byParagraph.set(target.p, []);
    byParagraph.get(target.p).push(target);
  }
  for (const [p, list] of byParagraph) {
    for (const target of list.sort((a, b) => b.at - a.at)) {
      const items = itemsOf(doc, p, target.tblStyle);
      const { text, map } = textMap(items);
      // 앞뒤로 같은 글자는 그대로 두고 달라진 가운데만 바꾼다 (글자마다 다른 모양을 지킨다)
      const original = text.slice(target.at, target.end);
      const next = String(replace);
      let head = 0;
      while (head < original.length && head < next.length && original[head] === next[head]) head += 1;
      let tail = 0;
      while (tail < original.length - head && tail < next.length - head && original[original.length - 1 - tail] === next[next.length - 1 - tail]) tail += 1;
      const middle = next.slice(head, next.length - tail);
      replaceRange(doc, p, items, map, target.at + head, target.end - tail, (charPr, wraps) => textToItems(middle, charPr, wraps));
    }
  }
  // 바뀐 문단 (결과 글에 보여 AI가 다시 읽지 않고 확인하게): 문단마다 첫 자리
  const changed = [...byParagraph].map(([p, list]) => ({ block: list[0].block, where: list[0].where, text: paragraphText(p), at: Math.min(...list.map((target) => target.at)) }));
  return { count: targets.length, blocks: [...new Set(targets.map((target) => target.block))], changed };
};

// ── 문단 고치기 ───────────────────────────────────────────────────────

const KEEP_IN_PARAGRAPH = new Set(["w:bookmarkStart", "w:bookmarkEnd"]);

/** 문단 글을 통째로 바꾼다. 책갈피와 첫 글자 모양은 남긴다. 마크다운 **굵게** 등을 쓸 수 있다 */
export const setParagraphText = (doc, { block: index, text }) => {
  const { block } = blockAt(doc, index);
  if (block.kind === "table") throw new OpError(`블록 ${index}은(는) 표예요. 표 칸은 set_table_cells로 고쳐 주세요.`);
  const items = itemsOf(doc, block.p);
  const charPr = firstTextCharPr(items, markCharPr(block.p, doc.header));
  const kept = items.filter((item) => item.type === "object" && KEEP_IN_PARAGRAPH.has(item.el.name));
  rebuildParagraph(block.p, [...kept, ...runsToItems(doc, markdownInline(text), charPr)], { header: doc.header });
  return { blocks: [block.index] };
};

/** 블록 뒤(after) 또는 앞(before)에 마크다운 내용을 넣는다. after: 0이면 맨 앞 */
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
  } else anchor = blocks[blocks.length - 1];
  const specs = markdownToBlocks(markdown, { plain });
  if (!specs.length) throw new OpError("넣을 내용(markdown)이 비었어요.");
  let format;
  if (like) {
    const sample = blocks[Number(like) - 1];
    if (!sample) throw new OpError(`like 블록 ${like}이(가) 없어요.`);
    format = sample.kind === "paragraph" ? formatOfParagraph(doc, sample.p) : bodyFormat(doc);
  } else if (anchor && anchor.kind === "paragraph" && paragraphText(anchor.p).trim() && position === "after") {
    format = formatOfParagraph(doc, anchor.p);
    const anchorPara = doc.header.paraPr(format.paraPr);
    const anchorLook = doc.header.charPr(format.charPr);
    const bodyLook = doc.header.charPr(bodyFormat(doc).charPr);
    // 앞 문단이 제목·목록이거나 크고 굵으면 본문 모양을 쓴다
    if (anchorPara?.outlineLevel !== null || anchorPara?.numbering || (anchorLook && bodyLook && (anchorLook.size > bodyLook.size || (anchorLook.bold && !bodyLook.bold))) || anchorPara?.align === "CENTER" || anchorPara?.align === "RIGHT") format = bodyFormat(doc);
  } else format = bodyFormat(doc);
  const created = blocksToElements(doc, specs, { format, width: bodyWidth(pageOf(doc)), looks: like ? null : documentLooks(doc) });
  insertAt(doc, anchor, position, created);
  ensureTrailingParagraph(doc, bodyFormat(doc));
  const indices = listBlocks(doc)
    .filter((block) => created.includes(block.el))
    .map((block) => block.index);
  return { blocks: indices, count: created.length };
};

/** 블록 지우기 (from~to). 구역 끝 문단(구역 설정을 가진 문단)은 글만 지운다 */
export const deleteBlocks = (doc, { from, to = from }) => {
  const blocks = listBlocks(doc);
  const start = Number(from);
  const end = Number(to);
  if (!(start >= 1 && end >= start && end <= blocks.length)) throw new OpError(`지울 블록 범위가 잘못됐어요 (1~${blocks.length}).`);
  const targets = blocks.slice(start - 1, end);
  for (const block of targets) {
    if (block.kind === "paragraph" && child(child(block.p, "w:pPr"), "w:sectPr")) {
      rebuildParagraph(block.p, [], { header: doc.header });
      continue;
    }
    block.parent.children.splice(block.parent.children.indexOf(block.el), 1);
    // 비어 버린 콘텐츠 컨트롤은 함께 지운다
    if (block.parent.name === "w:sdtContent" && !block.parent.children.some(isEl)) {
      const sdt = findParent(doc.body, block.parent);
      const holder = sdt && findParent(doc.body, sdt);
      if (holder) holder.children.splice(holder.children.indexOf(sdt), 1);
    }
  }
  if (!listBlocks(doc).length) doc.body.children.splice(bodyEnd(doc.body), 0, paragraph(doc, { paraPr: doc.header.paraId({}, null), charPr: doc.header.charId({}, null) }));
  return { count: targets.length };
};

// ── 표 ───────────────────────────────────────────────────────────────

/** 칸 글을 바꾼다. 칸의 첫 문단 모양(글자·문단)을 쓰고, 줄(\n)마다 문단 하나 */
const writeCell = (doc, tc, text, tblStyle) => {
  const paragraphs = blockList(tc)
    .filter((block) => block.kind === "paragraph")
    .map((block) => block.el);
  const first = paragraphs[0];
  let charPr;
  if (first) {
    const counts = new Map();
    for (const p of paragraphs) for (const item of itemsOf(doc, p, tblStyle)) if (item.type === "text") counts.set(item.charPr, (counts.get(item.charPr) || 0) + item.text.length);
    const dominant = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
    charPr = dominant ?? markCharPr(first, doc.header, tblStyle);
  } else charPr = doc.header.charId({ tblStyle }, null);
  const template = first || paragraph(doc, { paraPr: doc.header.paraId({ tblStyle }, null), charPr });
  // 칸 글은 글 그대로 넣는다 (양식 값의 * ~ _ 같은 글자를 마크다운으로 바꾸지 않게)
  const lines = String(text ?? "").replace(/\r\n?/g, "\n").split("\n");
  const fresh = lines.map((line, index) => {
    const p = index === 0 && first ? first : stripIds({ name: "w:p", attrs: { ...template.attrs }, children: child(template, "w:pPr") ? [cloneNode(child(template, "w:pPr"))] : [] });
    const kept = index === 0 ? itemsOf(doc, p, tblStyle).filter((item) => item.type === "object" && KEEP_IN_PARAGRAPH.has(item.el.name)) : [];
    // 구역 설정은 칸 안에 오지 않는다. 쪽 나누기는 첫 문단에만 남긴다
    if (index > 0) {
      const pPr = child(p, "w:pPr");
      if (pPr) pPr.children = pPr.children.filter((item) => item.name !== "w:pageBreakBefore");
    }
    rebuildParagraph(p, [...kept, ...(line ? textToItems(line, charPr) : [])], { header: doc.header });
    return p;
  });
  tc.children = [...tc.children.filter((item) => isEl(item) && item.name === "w:tcPr"), ...fresh];
};

/** 표 칸 여러 개를 고친다 (행·열 1부터) */
export const setTableCells = (doc, { table: number, cells }) => {
  const table = tableAt(doc, number);
  const grid = tableGrid(table.tbl);
  const tblStyle = tableStyleOf(table.tbl);
  // 모두 풀어 본 뒤에 쓴다 (없는 칸·같은 칸 두 번이면 하나도 고치지 않는다)
  const { targets, notes } = resolveCells(cells, (row, col) => cellAt(table.tbl, row, col), { number, rowCount: grid.rowCount, colCount: grid.colCount });
  for (const { cell, text, format } of targets) {
    if (text !== undefined) writeCell(doc, cell.tc, text, tblStyle);
    if (!format) continue;
    if (format.vertical_align) {
      let tcPr = child(cell.tc, "w:tcPr");
      if (!tcPr) { tcPr = el("w:tcPr"); cell.tc.children.unshift(tcPr); }
      setChild(tcPr, "vAlign", TCPR_ORDER, { "w:val": format.vertical_align });
    }
    if (format.padding_mm) setCellMargin(cell.tc, paddingUnits(format.padding_mm));
    const look = {};
    if (format.size !== undefined) look.size = format.size;
    if (format.bold !== undefined) look.bold = format.bold;
    if (format.font !== undefined) look.font = format.font;
    for (const block of blockList(cell.tc)) {
      if (block.kind !== "paragraph") continue;
      const p = block.el;
      if (Object.keys(look).length) {
        const items = itemsOf(doc, p, tblStyle).map((item) => ({ ...item, charPr: String(doc.header.ensureCharPr(item.charPr, look)) }));
        const cp = String(doc.header.ensureCharPr(markCharPr(p, doc.header, tblStyle), look));
        rebuildParagraph(p, items, { header: doc.header });
        let pPr = child(p, "w:pPr");
        if (!pPr) { pPr = el("w:pPr"); p.children.unshift(pPr); }
        const rPr = doc.header.runProps(cp);
        if (rPr) placeChild(pPr, rPr, PPR_ORDER);
        // 문단 표시 글자 모양이 기본으로 돌아왔으면(굵게 끄기 등) 옛 것을 지운다
        else pPr.children = pPr.children.filter((item) => !(isEl(item) && item.name === "w:rPr"));
      }
      const patch = {};
      if (format.align) patch.align = format.align.toUpperCase();
      if (format.line_spacing !== undefined) patch.lineSpacing = format.line_spacing;
      if (Object.keys(patch).length) setParagraphProps(doc, p, String(doc.header.ensureParaPr(paraIdOf(doc, p, tblStyle), patch)));
    }
  }
  const borders = planCellBorders(targets, (row, col) => cellAt(table.tbl, row, col));
  if (borders.plans.size) applyCellBorders(table.tbl, grid, borders.plans);
  return { blocks: [table.block], count: targets.length, notes: [...notes, ...borders.notes] };
};

/** 표의 모든 칸에 같은 서식 (format_table) */
export const formatTable = (doc, { table: number, format }) => {
  if (format === undefined) throw new OpError("format에 바꿀 칸 서식을 주세요.");
  const cells = everyCell(tableGrid(tableAt(doc, number).tbl), format);
  if (!cells.length) throw new OpError(`표 ${number}에는 바꿀 선이 없어요 (칸이 하나뿐인 표에는 inner 선이 없어요).`);
  return setTableCells(doc, { table: number, cells });
};

/**
 * 읽기(include_format)에 보일 칸 테두리·배경. 칸이 적은 것(w:tcBorders·w:shd)이 없으면 null (표 스타일을 따른다).
 * 칸이 적지 않은 변은 표의 w:tblBorders, 그것도 없으면 "표 스타일"로 보인다.
 */
const cellBorderLook = (tbl, cell) => {
  const tcPr = child(cell.tc, "w:tcPr");
  const own = child(tcPr, "w:tcBorders"), shd = child(tcPr, "w:shd");
  const fill = shd?.attrs["w:fill"] && shd.attrs["w:fill"] !== "auto" ? `#${shd.attrs["w:fill"]}` : null;
  if (!own && !fill) return null;
  const grid = tableGrid(tbl);
  const tableBorders = parseTableBorders(child(child(tbl, "w:tblPr"), "w:tblBorders"));
  const edge = { top: cell.row === 0, bottom: cell.row + cell.rowSpan >= grid.rowCount, left: cell.col === 0, right: cell.col + cell.colSpan >= grid.colCount };
  const look = { fill };
  for (const [side, names] of Object.entries(TC_BORDER_NAMES)) {
    const item = own && own.children.find((entry) => isEl(entry) && names.includes(entry.name));
    look[side] = item ? parseBorder(item) : tableBorders[edge[side] ? side : side === "top" || side === "bottom" ? "insideH" : "insideV"] || { type: "STYLE" };
  }
  return look;
};

// Word 칸 테두리 이름 (옛 left·right와 새 start·end를 함께 본다)과 w:tcBorders 안 차례
const TC_BORDER_NAMES = { top: ["w:top"], left: ["w:left", "w:start"], bottom: ["w:bottom"], right: ["w:right", "w:end"] };
const TC_BORDER_ORDER = ["w:top", "w:left", "w:start", "w:bottom", "w:right", "w:end", "w:insideH", "w:insideV", "w:tl2br", "w:tr2bl"];

/**
 * 칸 테두리·배경을 w:tcBorders·w:shd에 적는다. 바꾼 변만 적고 다른 변은 표·표 스타일을 그대로 따르게 둔다.
 * 굵기·색만 준 변은 지금 보이는 선(칸 것, 없으면 표의 w:tblBorders, 그것도 없으면 가는 실선)에서 바꾼다.
 * 세로로 합친 칸은 조각마다 적는다: 위 선은 첫 조각, 아래 선은 끝 조각, 옆 선은 모든 조각.
 */
const applyCellBorders = (tbl, grid, plans) => {
  const tableBorders = parseTableBorders(child(child(tbl, "w:tblPr"), "w:tblBorders"));
  const pieces = new Map();
  for (const row of grid.rows) for (const piece of row.continued) {
    if (!pieces.has(piece.owner.tc)) pieces.set(piece.owner.tc, []);
    pieces.get(piece.owner.tc).push(piece.tc);
  }
  for (const { cell, sides, fill } of plans.values()) {
    const all = [cell.tc, ...(pieces.get(cell.tc) || [])];
    const edge = { top: cell.row === 0, bottom: cell.row + cell.rowSpan >= grid.rowCount, left: cell.col === 0, right: cell.col + cell.colSpan >= grid.colCount };
    for (const [side, change] of Object.entries(sides)) {
      const targets = side === "top" ? [all[0]] : side === "bottom" ? [all[all.length - 1]] : all;
      for (const tc of targets) {
        let tcPr = child(tc, "w:tcPr");
        if (!tcPr) { tcPr = el("w:tcPr"); tc.children.unshift(tcPr); }
        const tcBorders = setChild(tcPr, "tcBorders", TCPR_ORDER, {});
        const names = TC_BORDER_NAMES[side];
        const own = tcBorders.children.find((item) => isEl(item) && names.includes(item.name));
        const shown = own ? parseBorder(own) : tableBorders[edge[side] ? side : side === "top" || side === "bottom" ? "insideH" : "insideV"] || { type: "SOLID", width: "0.12 mm", color: "#000000" };
        const next = { ...shown, ...change };
        if (!change.type && (change.width || change.color) && shown.type === "NONE") next.type = "SOLID";
        const attrs = borderAttrs(next);
        if (own) own.attrs = attrs;
        else tcBorders.children.push(el(names[0], attrs));
        tcBorders.children.sort((a, b) => TC_BORDER_ORDER.indexOf(a.name) - TC_BORDER_ORDER.indexOf(b.name));
      }
    }
    if (fill !== undefined) {
      for (const tc of all) {
        let tcPr = child(tc, "w:tcPr");
        if (!tcPr) { tcPr = el("w:tcPr"); tc.children.unshift(tcPr); }
        setChild(tcPr, "shd", TCPR_ORDER, fill ? { "w:val": "clear", "w:color": "auto", "w:fill": fill.replace(/^#/, "") } : null, { replace: true });
      }
    }
  }
};

/** 칸 안 여백(w:tcMar)을 칸에 적는다. units: HWPUNIT, 준 쪽만 (나머지는 표·스타일 여백을 따른다) */
const setCellMargin = (tc, units) => {
  let tcPr = child(tc, "w:tcPr");
  if (!tcPr) { tcPr = el("w:tcPr"); tc.children.unshift(tcPr); }
  const tcMar = setChild(tcPr, "tcMar", TCPR_ORDER, {});
  for (const [side, value] of Object.entries(units)) {
    // Word 2010 이후는 left·right 대신 start·end를 쓰기도 한다. 같은 쪽의 옛 이름·새 이름을 함께 고친다
    const names = side === "left" ? ["w:left", "w:start"] : side === "right" ? ["w:right", "w:end"] : [`w:${side}`];
    tcMar.children = tcMar.children.filter((item) => !(isEl(item) && names.slice(1).includes(item.name)));
    let edge = tcMar.children.find((item) => isEl(item) && item.name === names[0]);
    if (!edge) { edge = el(names[0]); tcMar.children.push(edge); }
    edge.attrs = { "w:w": String(Math.round(value / TWIP)), "w:type": "dxa" };
  }
  // Word 차례: top, left(start), bottom, right(end)
  const order = ["w:top", "w:left", "w:start", "w:bottom", "w:right", "w:end"];
  tcMar.children.sort((a, b) => order.indexOf(a.name) - order.indexOf(b.name));
};

/** 표에 행을 넣는다. after_row 행(1부터, 0이면 맨 위)을 본떠 만든다 */
export const insertTableRows = (doc, { table: number, after_row: afterRow, rows = [], count }) => {
  const table = tableAt(doc, number);
  const grid = tableGrid(table.tbl);
  const total = grid.rows.length;
  const { after, newCount } = prepareTableRows({ afterRow, rows, count, total });
  const crossing = grid.rows.some((row) => row.cells.some((cell) => cell.rowSpan > 1 && cell.row < after && cell.row + cell.rowSpan > after));
  if (crossing) throw new OpError(`표 ${number}의 ${after}행 아래는 세로로 합친 칸 속이라 행을 넣을 수 없어요. 다른 자리를 골라 주세요.`);
  const complete = (row) => !row.continued.length && !row.before && !row.after && row.cells.every((cell) => cell.rowSpan === 1) && row.cells.reduce((sum, cell) => sum + cell.colSpan, 0) === grid.colCount;
  const near = after === 0 ? 0 : after - 1;
  const order = grid.rows.map((row, index) => ({ row, index })).sort((a, b) => Math.abs(a.index - near) - Math.abs(b.index - near) || b.index - a.index);
  const model = (order.find(({ row }) => complete(row) && acceptsTableRowValues(rows, row)) || order.find(({ row }) => complete(row)))?.row;
  if (!model) throw new OpError(`표 ${number}에는 본뜰 수 있는 행(합친 칸 없이 모든 열을 덮는 행)이 없어요.`);
  validateTableRowCells(rows, model, grid.colCount, newCount);
  const tblStyle = tableStyleOf(table.tbl);
  const newRows = [];
  for (let index = 0; index < newCount; index += 1) {
    const tr = stripIds(cloneNode(model.tr));
    const trPr = child(tr, "w:trPr");
    if (trPr) trPr.children = trPr.children.filter((item) => item.name !== "w:tblHeader");
    rowCells(tr).forEach((tc, at) => writeCell(doc, tc, rows[index]?.[model.cells[at].col] ?? "", tblStyle));
    newRows.push(tr);
  }
  const anchor = after === 0 ? grid.rows[0].tr : grid.rows[after - 1].tr;
  const parent = findParent(table.tbl, anchor);
  const at = parent.children.indexOf(anchor);
  parent.children.splice(after === 0 ? at : at + 1, 0, ...newRows);
  return { blocks: [table.block], count: newCount };
};

/** 표의 행 지우기 (1부터, from~to) */
export const deleteTableRows = (doc, { table: number, from, to = from }) => {
  const table = tableAt(doc, number);
  const trs = tableRows(table.tbl);
  const start = Number(from);
  const end = Number(to);
  if (!(start >= 1 && end >= start && end <= trs.length)) throw new OpError(`지울 행 범위가 잘못됐어요 (1~${trs.length}).`);
  if (end - start + 1 >= trs.length) throw new OpError("표의 모든 행을 지울 수는 없어요. 표를 지우려면 delete_blocks를 써 주세요.");
  const grid = tableGrid(table.tbl);
  const crossing = grid.rows.some((row) => row.cells.some((cell) => cell.rowSpan > 1 && (cell.row < start - 1 ? cell.row + cell.rowSpan > start - 1 : cell.row <= end - 1 && cell.row + cell.rowSpan > end)));
  if (crossing) throw new OpError("세로로 합친 칸이 걸쳐 있어 그 행들만 지울 수 없어요.");
  for (const tr of trs.slice(start - 1, end)) {
    const parent = findParent(table.tbl, tr);
    parent.children.splice(parent.children.indexOf(tr), 1);
  }
  return { blocks: [table.block], count: end - start + 1 };
};

/** 새 표 넣기 */
export const insertTable = (doc, { after, rows, header = true, widths, first = false }) => {
  if (!Array.isArray(rows) || !rows.length) throw new OpError('rows에 표 내용을 주세요: [["구분", "내용"], ["…", "…"]].');
  const blocks = listBlocks(doc);
  const anchor = after ? blocks[Number(after) - 1] : blocks[blocks.length - 1];
  if (after && !anchor) throw new OpError(`블록 ${after}이(가) 없어요.`);
  const format = bodyFormat(doc);
  const tbl = buildTable(doc, { rows: rows.map((row) => row.map((cell) => markdownInline(String(cell ?? "")))), header, width: bodyWidth(pageOf(doc)), format, widths });
  // first: 문서 맨 앞에
  if (first && blocks.length) insertAt(doc, blocks[0], "before", [tbl]);
  else insertAt(doc, anchor, "after", [tbl]);
  ensureTrailingParagraph(doc, format);
  return { blocks: [listBlocks(doc).find((block) => block.el === tbl)?.index], table: listTables(doc).find((table) => table.tbl === tbl)?.number };
};

/**
 * 표를 쪽 경계에서 나누지 않게 한다 (디자인 조각). Word에는 표 전체 설정이 없어, 마지막 행을 뺀 행의 문단을 '다음 문단과 함께'로 둔다.
 * withNext: 마지막 행도 다음 문단과 함께 (띠 제목이 쪽 끝에 홀로 남지 않게)
 */
export const keepTable = (doc, { table: number, withNext = false }) => {
  const trs = tableAt(doc, number).tbl.children.filter((item) => isEl(item) && item.name === "w:tr");
  trs.forEach((tr, index) => {
    let trPr = child(tr, "w:trPr");
    if (!trPr) {
      trPr = el("w:trPr");
      const at = tr.children.findIndex((item) => isEl(item) && item.name === "w:tc");
      tr.children.splice(Math.max(0, at), 0, trPr);
    }
    if (!child(trPr, "w:cantSplit")) trPr.children.unshift(el("w:cantSplit"));
    if (index === trs.length - 1 && !withNext) return;
    for (const p of findAll(tr, "w:p")) {
      let pPr = child(p, "w:pPr");
      if (!pPr) { pPr = el("w:pPr"); p.children.unshift(pPr); }
      if (!child(pPr, "w:keepNext")) placeChild(pPr, el("w:keepNext"), PPR_ORDER);
    }
  });
};

/** 표와 그 아래 글 사이를 띄운다 (띠 제목). Word에는 본문 흐름 표의 바깥 여백이 없어 아래 문단의 위 간격으로 둔다 */
export const spaceBelowTable = (doc, { table: number }) => {
  const blocks = listBlocks(doc), next = blocks[blocks.findIndex((block) => block.tbl === tableAt(doc, number).tbl) + 1];
  if (next?.kind === "paragraph" && paragraphText(next.p).trim()) formatParagraphs(doc, { from: next.index, space_before: 6 });
};

/** Word의 줄 간격 %는 글꼴이 정한 줄 높이(글자 크기의 1.3~1.7배)에 곱한다. 글자 크기에 곱하는 한글 값과 비슷해 보이게 줄인다 */
export const LINE_SPACING_SCALE = 0.7;

// ── 누름틀 (콘텐츠 컨트롤) ─────────────────────────────────────────────

/** 콘텐츠 컨트롤에 글을 넣는다. 안내 글 표시를 끄고, 안내 글 모양(회색) 대신 컨트롤의 글자 모양을 쓴다 */
const fillControl = (doc, sdt, value) => {
  const sdtPr = child(sdt, "w:sdtPr");
  const content = child(sdt, "w:sdtContent");
  const showing = !!child(sdtPr, "w:showingPlcHdr");
  const firstRun = findFirst(content, "w:r");
  let rPr = child(sdtPr, "w:rPr") ? cloneNode(child(sdtPr, "w:rPr")) : child(firstRun, "w:rPr") ? cloneNode(child(firstRun, "w:rPr")) : null;
  if (rPr && showing) rPr.children = rPr.children.filter((item) => item.name !== "w:rStyle");
  if (rPr && !rPr.children.some(isEl)) rPr = null;
  const runOf = (line) => {
    const run = { name: "w:r", attrs: {}, children: rPr ? [cloneNode(rPr)] : [] };
    String(line)
      .split("\t")
      .forEach((part, index) => {
        if (index > 0) run.children.push({ name: "w:tab", attrs: {}, children: [] });
        if (part) run.children.push({ name: "w:t", attrs: /^\s|\s$/.test(part) ? { "xml:space": "preserve" } : {}, children: [part] });
      });
    return run;
  };
  const lines = String(value ?? "").replace(/\r\n?/g, "\n").split("\n");
  const blockLevel = content.children.some((item) => item.name === "w:p" || item.name === "w:tbl");
  if (blockLevel) {
    const firstP = blockList(content).find((block) => block.kind === "paragraph")?.el;
    content.children = lines.map((line, index) => {
      const pPr = child(firstP, "w:pPr");
      const p = index === 0 && firstP ? { name: "w:p", attrs: { ...firstP.attrs }, children: [] } : stripIds({ name: "w:p", attrs: { ...(firstP?.attrs || {}) }, children: [] });
      if (pPr) p.children.push(cloneNode(pPr));
      if (line) p.children.push(runOf(line));
      return p;
    });
  } else {
    const runs = [];
    lines.forEach((line, index) => {
      if (index > 0) runs.push({ name: "w:r", attrs: {}, children: [...(rPr ? [cloneNode(rPr)] : []), { name: "w:br", attrs: {}, children: [] }] });
      if (line) runs.push(runOf(line));
    });
    content.children = runs;
  }
  if (sdtPr) sdtPr.children = sdtPr.children.filter((item) => item.name !== "w:showingPlcHdr");
};

/** 누름틀(콘텐츠 컨트롤)에 글을 넣는다. 열쇠는 제목(alias)·태그, 안내 글(또는 그 일부), 또는 "#번호" */
export const fillFields = (doc, { values }) => {
  const requests = prepareFieldValues(listFields(doc), values);
  const prepared = [];
  const allowed = new Set(["w:p", "w:pPr", "w:r", "w:rPr", "w:t", "w:tab", "w:br", "w:cr", "w:noBreakHyphen", "w:softHyphen", "w:lastRenderedPageBreak"]);
  const hasObjects = (node) => (node.children || []).some((item) => {
    if (!isEl(item)) return false;
    if (!allowed.has(item.name)) return true;
    // 문단·글자 서식의 내부 요소는 내용 개체가 아니다.
    return !["w:pPr", "w:rPr"].includes(item.name) && hasObjects(item);
  });
  for (const { key, value, field } of requests) {
    if (field.readOnly) throw new OpError(`누름틀 '${key}'은(는) 읽기 전용이에요 (${field.type}): ${field.readOnlyReason}.`);
    const content = child(field.sdt, "w:sdtContent");
    if (!content) throw new OpError(`누름틀 '${key}'에 내용을 담을 영역이 없어요.`);
    if (hasObjects(content)) throw new OpError(`누름틀 '${key}'에 중첩 컨트롤이나 개체·범위 표시가 포함되어 있어 글만 바꿀 수 없어요.`);
    const copy = cloneNode(field.sdt);
    fillControl(doc, copy, value);
    prepared.push([field.sdt, copy.children]);
  }
  for (const [sdt, children] of prepared) sdt.children = children;
  return { blocks: [...new Set(requests.map(({ field }) => field.block))], count: requests.length, missing: [] };
};

// ── 모양 ──────────────────────────────────────────────────────────────

/** 찾은 글의 글자 모양 바꾸기 (굵게·기울임·밑줄·취소선·색·크기·글꼴) */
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
    eachParagraph(block, (p, _where, tblStyle) => {
      let from = 0;
      for (let guard = 0; guard < 1000; guard += 1) {
        const items = itemsOf(doc, p, tblStyle);
        const { text, map } = textMap(items);
        const match = findTextRanges(text, needle, { from, limit: 1 })[0];
        if (!match) break;
        const { at, end } = match;
        if (count >= 1 && !all) throw new OpError(`'${clip(needle, 40)}'이(가) 여러 곳에 있어요. 모두 바꾸려면 all: true, 한 곳만이면 block으로 좁혀 주세요.`);
        const pieces = [];
        for (let i = at; i < end; i += 1) {
          const pos = map[i];
          const item = items[pos.itemIndex];
          const charPr = String(doc.header.ensureCharPr(item.charPr, look));
          if (item.type === "inline") pieces.push({ ...item, charPr });
          else {
            const last = pieces[pieces.length - 1];
            if (last && last.type === "text" && last.charPr === charPr && last.wraps === item.wraps) last.text += item.text[pos.offset];
            else pieces.push({ type: "text", text: item.text[pos.offset], charPr, wraps: item.wraps });
          }
        }
        replaceRange(doc, p, items, map, at, end, () => pieces);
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

/** 문단의 w:pPr을 문단 모양 번호로 다시 쓴다 (문단 기호 글자 모양·구역 설정은 그대로) */
const setParagraphProps = (doc, p, paraPr) => {
  const old = child(p, "w:pPr");
  const next = doc.header.paragraphProps(paraPr, null, null) || { name: "w:pPr", attrs: {}, children: [] };
  for (const name of ["w:rPr", "w:sectPr"]) {
    const kept = child(old, name);
    if (kept) placeChild(next, kept, PPR_ORDER);
  }
  p.children = [...(next.children.length ? [next] : []), ...p.children.filter((item) => item !== old)];
};

/** 문단 모양 바꾸기 (from~to 블록): 정렬, 줄 간격(%), 왼쪽 여백·첫 줄 들여쓰기(pt), 문단 위·아래 간격(pt) */
export const formatParagraphs = (doc, { from, to = from, align, line_spacing: lineSpacing, left, indent, space_before: before, space_after: after, page_break: pageBreak }) => {
  const blocks = listBlocks(doc);
  const start = Number(from);
  const end = Number(to);
  if (!(start >= 1 && end >= start && end <= blocks.length)) throw new OpError(`블록 범위가 잘못됐어요 (1~${blocks.length}).`);
  const patch = {};
  if (pageBreak !== undefined) {
    if (typeof pageBreak !== "boolean") throw new OpError("page_break는 true 또는 false예요.");
    patch.pageBreakBefore = pageBreak;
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
  if (!Object.keys(patch).length) throw new OpError("바꿀 문단 모양을 하나 이상 주세요.");
  let count = 0;
  for (const block of blocks.slice(start - 1, end)) {
    if (block.kind !== "paragraph") continue;
    setParagraphProps(doc, block.p, String(doc.header.ensureParaPr(paraIdOf(doc, block.p), patch)));
    count += 1;
  }
  return { blocks: blocks.slice(start - 1, end).map((block) => block.index), count };
};

// ── 새 문서 ───────────────────────────────────────────────────────────

/** 빈 문서(createBlankDocument)에 마크다운 내용을 채운다 */
export const fillBlankDocument = (doc, markdown, options) => {
  const body = doc.body;
  const format = { paraPr: doc.header.paraId({}, null), charPr: doc.header.charId({}, null), style: null };
  const created = blocksToElements(doc, markdownToBlocks(markdown, options), { format, width: bodyWidth(pageOf(doc)), looks: null });
  if (!created.length) return { count: 0 };
  // 빈 첫 문단을 새 내용으로 바꾼다
  body.children = [...created, ...body.children.filter((item) => isEl(item) && item.name === "w:sectPr")];
  ensureTrailingParagraph(doc, format);
  return { count: created.length };
};

// ── 그림 ──────────────────────────────────────────────────────────────

const HWP_PER_MM = 7200 / 25.4;
const WIDE_CHAR = /[ᄀ-ᇿ⺀-鿿가-힣豈-﫿︰-﹏＀-￯]/u;
/** 글자 하나의 너비 어림 (HWPUNIT, HWPX insertImage와 같은 셈) */
const charWidth = (ch, look) => {
  const size = (look?.size ?? 10) * 100;
  return size * (WIDE_CHAR.test(ch) ? 1 : /[A-Z]/.test(ch) ? 0.65 : 0.5);
};

/** 칸 너비 (HWPUNIT): w:tcW, 없으면 0 */
const cellWidth = (tc) => {
  const tcW = child(child(tc, "w:tcPr"), "w:tcW");
  return tcW?.attrs["w:type"] === "dxa" || !tcW?.attrs["w:type"] ? (Number(tcW?.attrs["w:w"]) || 0) * TWIP : 0;
};

/** 그림을 넣을 자리: 표 칸(table·row·col), near_text가 든 문단(표 칸 안도). 칸이면 그 칸(tc)도 */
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
  const look = (p, where, block, place, tblStyle) => {
    const text = paragraphText(p);
    searched.push({ block, where, text });
    for (const { at, end } of findTextRanges(text, needle)) targets.push({ p, at, end, where, block, text, place, tblStyle });
  };
  const walkTable = (tbl, where, block) => {
    const tblStyle = tableStyleOf(tbl);
    for (const r of tableGrid(tbl).rows) for (const c of r.cells) {
      const label = `${where ? `${where} ` : ""}칸(${c.row + 1},${c.col + 1})`;
      for (const inner of blockList(c.tc)) {
        if (inner.kind === "paragraph") look(inner.el, label, block, { tc: c.tc, tbl, block }, tblStyle);
        else walkTable(inner.el, label, block);
      }
    }
  };
  if (cell) {
    for (const inner of blockList(cell.tc)) if (inner.kind === "paragraph") look(inner.el, `칸(${row},${col})`, cell.block, cell, tableStyleOf(cell.tbl));
  } else {
    for (const block of listBlocks(doc)) {
      if (after && block.index !== Number(after)) continue;
      if (block.kind === "table") walkTable(block.tbl, "", block.index);
      else look(block.p, "", block.index, null, null);
    }
  }
  if (!targets.length) throw new OpError(notFoundMessage(needle, searched, {}));
  if (targets.length > 1) throw new OpError(`${manyMessage(needle, targets)}\n그림을 놓을 곳이 하나가 되게 near_text를 더 길게 주거나 table·row·col 또는 after(블록 번호)로 좁혀 주세요.`);
  const [target] = targets;
  return { cell: target.place, p: target.p, at: target.at, end: target.end, block: target.block, tblStyle: target.tblStyle };
};

/**
 * 그림을 넣는다 (HWPX insertImage와 인자·동작이 같다).
 * 띄운 그림을 near_text에 맞출 때는 Word의 글자·줄 기준 자리(relativeFrom character·line)를 써서 그 글에 붙어 다닌다.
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
  const block = after ? blocks[Number(after) - 1] : blocks[blocks.length - 1];
  if (after && !block) throw new OpError(`블록 ${after}이(가) 없어요.`);
  const anchor = table !== undefined || near !== undefined || row !== undefined || col !== undefined ? imageAnchor(doc, { table, row, col, near, after }) : null;
  const room = (anchor?.cell && cellWidth(anchor.cell.tc)) || bodyWidth(pageOf(doc));
  doc.ensureNamespace("wp", WP_NS);
  doc.ensureNamespace("r", R_NS);
  const naturalW = Math.max(1, Math.round(info.width * 75)), naturalH = Math.max(1, Math.round(info.height * 75));
  let w = widthMm ? widthMm * HWP_PER_MM : naturalW;
  if (!floating && w > room) w = room;
  const h = (naturalH * w) / naturalW;
  const notes = [];
  let float = null;
  if (floating) {
    if (anchor?.p && near !== undefined && (xMm === undefined || yMm === undefined)) {
      // 그 글의 첫 글자·줄 기준: 가로는 글 너비 가운데, 세로는 줄 가운데에 그림 가운데를 맞춘다
      const items = itemsOf(doc, anchor.p, anchor.tblStyle);
      const { text } = textMap(items);
      const look = doc.header.charPr(items.find((item) => item.type === "text")?.charPr);
      const middle = [...text.slice(anchor.at, anchor.end)].reduce((sum, ch) => sum + charWidth(ch, look), 0);
      float = { wrap, relative: "character", x: middle / 2 - w / 2, y: (look?.size ?? 10) * 100 * 0.55 - h / 2 };
      notes.push(`'${near}' 가운데에 그림 가운데를 맞췄어요. 글자 폭으로 어림한 자리라 화면에서 확인하고, 어긋나면 사용자가 그림을 끌어 옮기거나 x_mm·y_mm로 다시 넣으면 돼요.`);
    }
    if (!float || xMm !== undefined || yMm !== undefined) {
      float = { wrap, relative: "column", x: xMm !== undefined ? xMm * HWP_PER_MM : Math.max(0, (room - w) / 2), y: yMm !== undefined ? yMm * HWP_PER_MM : 0 };
    }
  }
  const relId = doc.addBinary(bytes, info.ext);
  const drawing = makePicture({ relId, pixelWidth: info.width, pixelHeight: info.height, width: w, maxWidth: Infinity, float });
  const format = bodyFormat(doc);
  const object = (charPr, wraps = []) => [{ type: "object", el: drawing, charPr, wraps }];
  const alignPara = (p, tblStyle) => setParagraphProps(doc, p, String(doc.header.ensureParaPr(paraIdOf(doc, p, tblStyle), { align: ALIGN_CODES[align] || "CENTER" })));

  // 1) near_text: 띄운 그림은 그 글 바로 앞, 글자처럼은 바로 뒤
  if (anchor?.p) {
    const items = itemsOf(doc, anchor.p, anchor.tblStyle);
    const { map } = textMap(items);
    const at = floating ? anchor.at : anchor.end;
    replaceRange(doc, anchor.p, items, map, at, at, (charPr) => object(charPr));
    return { blocks: [anchor.block], notes };
  }
  // 2) 표 칸: 띄운 그림은 첫 문단에, 글자처럼은 빈 끝 문단이 있으면 거기, 없으면 칸 끝에 새 문단
  if (anchor?.cell) {
    const tblStyle = tableStyleOf(anchor.cell.tbl);
    const paragraphs = blockList(anchor.cell.tc).filter((item) => item.kind === "paragraph").map((item) => item.el);
    const last = paragraphs[paragraphs.length - 1];
    const emptyLast = last && !paragraphText(last).trim() && !itemsOf(doc, last, tblStyle).some((item) => item.type === "object") ? last : null;
    const target = floating ? paragraphs[0] : emptyLast;
    if (target) {
      const items = itemsOf(doc, target, tblStyle);
      const charPr = items.find((item) => item.type === "text")?.charPr ?? markCharPr(target, doc.header, tblStyle);
      rebuildParagraph(target, floating ? [...object(charPr), ...items] : [...items, ...object(charPr)], { header: doc.header });
      if (!floating) alignPara(target, tblStyle);
    } else {
      const charPr = last ? markCharPr(last, doc.header, tblStyle) : format.charPr;
      const paraPr = String(doc.header.ensureParaPr(last ? paraIdOf(doc, last, tblStyle) : format.paraPr, { align: ALIGN_CODES[align] || "CENTER", indent: 0 }));
      anchor.cell.tc.children.push(paragraph(doc, { paraPr, charPr, items: object(charPr) }));
    }
    return { blocks: [anchor.cell.block], notes };
  }
  // 3) 블록 뒤: 띄운 그림은 그 문단에 붙인다 (빈 문단이 생겨 쪽이 늘지 않게). 표 블록이면 표 앞 문단이 없으니 새 문단
  if (floating && block?.kind === "paragraph") {
    const items = itemsOf(doc, block.p);
    const charPr = items.find((item) => item.type === "text")?.charPr ?? markCharPr(block.p, doc.header);
    rebuildParagraph(block.p, [...object(charPr), ...items], { header: doc.header });
    return { blocks: [block.index], notes };
  }
  const paraPr = String(doc.header.ensureParaPr(format.paraPr, { align: ALIGN_CODES[align] || "CENTER", indent: 0 }));
  const p = paragraph(doc, { paraPr, charPr: format.charPr, items: object(format.charPr) });
  insertAt(doc, block, "after", [p]);
  return { blocks: [listBlocks(doc).find((item) => item.el === p)?.index], notes };
};

// ── 그림 고치기·지우기 ────────────────────────────────────────────────

// 겹침 차례: wp:anchor의 relativeHeight(클수록 위). 글 뒤(behindDoc)와 글 앞은 서로 다른 층이라 같은 층끼리 겨룬다
const heightOf = (anchor) => Number(anchor.attrs.relativeHeight) || 0;
const anchorGroup = (doc, anchor) => {
  const behind = anchor.attrs.behindDoc === "1";
  return findAll(doc.body, "wp:anchor").filter((item) => (item.attrs.behindDoc === "1") === behind);
};

/** 문서 차례의 그림 목록 (사진이 든 w:drawing): { drawing, run, trail, top, block, info } */
export const listPictureEntries = (doc) => {
  const blocks = listBlocks(doc);
  return collectWithTrail(doc.body, (node) => node.name === "w:drawing" && findAll(node, "pic:pic").length > 0).map(({ node: drawing, trail }) => {
    const top = trail[1]; // 본문 바로 아래의 문단·표
    const run = trail[trail.length - 1];
    const block = blocks.find((item) => item.el === top);
    const info = pictureInfo(drawing);
    const anchor = child(drawing, "wp:anchor");
    const group = anchor ? anchorGroup(doc, anchor) : [];
    const above = anchor ? group.filter((item) => item !== anchor && (heightOf(item) > heightOf(anchor) || (heightOf(item) === heightOf(anchor) && group.indexOf(item) > group.indexOf(anchor)))).length : 0;
    return { drawing, run, trail, top, block, info: { ...info, ...(anchor && group.length > 1 ? { stack: { rank: above + 1, total: group.length } } : {}), block: block?.index, table: trail.some((node) => node.name === "w:tbl") } };
  });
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
  const next = patchDrawing(entry.drawing, { layout: wrap, x: xMm, y: yMm, width: patch.width_mm, height: patch.height_mm }, null);
  const at = entry.run.children.indexOf(entry.drawing);
  if (at < 0) throw new OpError("이 그림은 글 줄 안에 단순하게 놓이지 않아 고치지 못했어요. Word에서 고쳐 주세요.");
  entry.run.children[at] = next;
  if (patch.order) {
    const anchor = child(next, "wp:anchor");
    const group = anchorGroup(doc, anchor);
    for (const { index, z } of planZOrder(group.map(heightOf), group.indexOf(anchor), patch.order)) group[index].attrs.relativeHeight = String(z);
  }
  return { block: entry.block?.index, info: listPictureEntries(doc)[Number(picture) - 1].info };
};

/** 그림을 지운다. 그림만 있던 본문 문단은 함께 지운다 (빈 문단이 남아 쪽이 늘지 않게) */
export const deletePicture = (doc, { picture }) => {
  const entry = pictureAtNumber(doc, picture);
  const at = entry.run.children.indexOf(entry.drawing);
  if (entry.run.name !== "w:r" || at < 0) throw new OpError("이 그림은 글 줄 안에 단순하게 놓이지 않아 지우지 못했어요. Word에서 지워 주세요.");
  entry.run.children.splice(at, 1);
  const runParent = entry.trail[entry.trail.length - 2];
  if (!entry.run.children.some((item) => item.name !== "w:rPr") && runParent) runParent.children.splice(runParent.children.indexOf(entry.run), 1);
  let removedParagraph = false;
  const paragraph = entry.top;
  if (paragraph?.name === "w:p" && paragraph === runParent && !paragraph.children.some((item) => item.name !== "w:pPr") && !findAll(paragraph, "w:sectPr").length) {
    doc.body.children.splice(doc.body.children.indexOf(paragraph), 1);
    removedParagraph = true;
  }
  return { block: entry.block?.index, removedParagraph };
};

/** 그림을 넣는다. 결과에 넣은 그림의 번호(picture)를 담는다 */
export const insertImage = (doc, args) => {
  const before = new Set(listPictureEntries(doc).map((entry) => entry.drawing));
  const result = insertImageAt(doc, args);
  const at = listPictureEntries(doc).findIndex((entry) => !before.has(entry.drawing));
  return at >= 0 ? { ...result, picture: at + 1 } : result;
};

/** 표 칸 tcPr 자식 순서 (편집기 저장에서도 쓴다) */
export { TCPR_ORDER, setChild };
