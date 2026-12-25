// DOCX(XML 나무) ↔ 편집기 문서(ProseMirror). hwpx/convert.js와 같은 짜임이다.
//
// 읽을 때: 문단·표를 편집기 노드로 바꾸고, 원래 XML은 문서별 보관소(store)에 둔다. 글자 모양·문단 모양은 styles.js가 매긴 번호다.
//   - 링크·콘텐츠 컨트롤·추적한 삽입처럼 글을 감싸는 것은 wrap 표시(mark)로, 블록을 감싼 콘텐츠 컨트롤은 블록의 group 열쇠로 든다.
//   - 구역 설정(w:sectPr)은 구역 끝 문단의 extra["@sectPr"]로, 줄 맨 앞의 쪽 나누기(w:br type=page)는 문단의 pageBreak로 든다.
//   - 세로로 합친 칸(w:vMerge)은 rowspan으로, 행 앞뒤 빈 격자(w:gridBefore·After)는 보이지 않는 칸으로 든다 (표가 네모나게).
// 쓸 때: 처음 읽은 모양에서 바뀌지 않은 문단·표는 원래 XML을 그대로 다시 쓴다. 바뀐 것만 새로 만든다.
import { child, cloneNode, findAll, isEl } from "../../../common/xml.js";
import { TCPR_ORDER, TWIP, parseMargins, parseTableBorders, setChild, borderAttrs } from "../../../docx/styles.js";
import { cleanXmlText } from "../../../common/xmlText.js";
import { gridColumns, isRunLevel, markCharPr, objectKind, inlineText, paragraphContext, paragraphItems, rebuildParagraph, tableGrid, tableStyleOf } from "../../../docx/text.js";
import { nodeHints } from "../plugins.js";
import { schema, cpOf } from "../schema.js";

/** 노드의 모양 (orig를 뺀 JSON). 처음 읽은 것과 같은지 견줄 때 쓴다 */
const signature = (node) => JSON.stringify(node.type.create({ ...node.attrs, orig: null }, node.content, node.marks).toJSON());

const cpMark = (id) => schema.marks.cp.create({ id: String(id) });
const NONE = { type: "NONE", width: "0.1 mm", color: "#000000" };
const VALIGN = { top: "TOP", center: "CENTER", bottom: "BOTTOM", both: "CENTER" };

// ── DOCX → 편집기 ─────────────────────────────────────────────────────

/** 읽기 한 번의 상태: 같은 감싸개 틀은 같은 열쇠 */
const createReader = (ddoc, store) => {
  const templates = new Map(); // 원래 감싸개 요소 → 틀 (text.js)
  const keys = new Map(); // 틀 → 열쇠
  const keyOf = (template) => {
    if (!keys.has(template)) keys.set(template, store.put(template));
    return keys.get(template);
  };
  return { ddoc, header: ddoc.header, store, templates, keyOf, sec: 0, notes: noteNumbers(ddoc) };
};

// 각주·미주 번호: Word처럼 나온 차례대로 (w:id는 번호가 아니다), 번호 모양은 settings의 w:numFmt
const ROMAN = [[1000, "m"], [900, "cm"], [500, "d"], [400, "cd"], [100, "c"], [90, "xc"], [50, "l"], [40, "xl"], [10, "x"], [9, "ix"], [5, "v"], [4, "iv"], [1, "i"]];
const roman = (n) => ROMAN.reduce((out, [value, digits]) => { while (n >= value) { out += digits; n -= value; } return out; }, "");
const letter = (n) => String.fromCharCode(97 + ((n - 1) % 26)).repeat(Math.floor((n - 1) / 26) + 1);
const NOTE_FORMATS = { decimal: String, lowerRoman: roman, upperRoman: (n) => roman(n).toUpperCase(), lowerLetter: letter, upperLetter: (n) => letter(n).toUpperCase() };
const noteNumbers = (ddoc) => {
  const settings = ddoc.peekRelated?.("settings")?.root;
  const format = (name, fallback) => {
    const pr = child(settings, name);
    const fmt = child(pr, "w:numFmt")?.attrs["w:val"];
    const start = Number(child(pr, "w:numStart")?.attrs["w:val"]) || 1;
    return { show: NOTE_FORMATS[fmt] || NOTE_FORMATS[fallback], next: start };
  };
  const kinds = { "w:footnoteReference": format("w:footnotePr", "decimal"), "w:endnoteReference": format("w:endnotePr", "lowerRoman") };
  return (el) => {
    if (el.attrs["w:customMarkFollows"] === "1" || el.attrs["w:customMarkFollows"] === "true") return "";
    const kind = kinds[el.name];
    return kind ? kind.show(kind.next++) : el.attrs["w:id"] || "*";
  };
};

const wrapMark = (reader, wraps) =>
  wraps.length ? [schema.marks.wrap.create({ keys: wraps.map((template) => reader.keyOf(template)).join(" "), kinds: wraps.map((template) => template.kind).join(" ") })] : [];

const isPageBreak = (item) => item.type === "object" && item.el.name === "w:br" && item.el.attrs["w:type"] === "page";

const paragraphNode = (reader, p, { tblStyle = null, group = null } = {}) => {
  const { header, store } = reader;
  const items = paragraphItems(p, { header, tblStyle, templates: reader.templates });
  const paraPr = header.paraId(paragraphContext(p, tblStyle), child(p, "w:pPr"));
  const emptyCp = markCharPr(p, header, tblStyle);
  // 맨 앞(보이지 않는 표시 뒤)의 쪽 나누기는 문단 속성으로 (화면이 쪽을 나눈다). 쪽 나누기만 든 문단은 그대로 둔다:
  // Word는 그 문단을 앞쪽에 남기고 다음 문단을 새 쪽 맨 위에서 시작한다 (빈 줄이 새 쪽에 생기지 않는다)
  let pageBreak = !!header.paraPr(paraPr)?.pageBreakBefore;
  const shown = items.map((item, index) => ({ item, index })).filter(({ item }) => !(item.type === "object" && objectKind(item.el).kind === "hidden"));
  const first = shown.length > 1 ? shown[0].index : -1;
  if (first >= 0 && isPageBreak(items[first])) {
    items.splice(first, 1);
    pageBreak = true;
  }
  const content = [];
  for (const item of items) {
    const marks = [cpMark(item.charPr), ...wrapMark(reader, item.wraps)];
    if (item.type === "text") {
      content.push(schema.text(item.text, marks));
      continue;
    }
    const cp = String(item.charPr);
    if (item.el.name === "w:tab" || item.el.name === "w:ptab") content.push(schema.nodes.tab.create({ cp, xml: store.put(cloneNode(item.el)) }, null, marks));
    else if (item.el.name === "w:br" && item.type === "inline") content.push(schema.nodes.br.create({ cp }, null, marks));
    else if (item.el.name === "w:cr") content.push(schema.nodes.br.create({ cp }, null, marks));
    else if (item.type === "inline") content.push(schema.nodes.object.create({ cp, xml: store.put(cloneNode(item.el)), kind: "inline", label: inlineText(item.el) }, null, marks));
    else {
      const { kind, label: own } = objectKind(item.el);
      const label = kind === "note" && reader.notes ? reader.notes(item.el) : own;
      content.push(schema.nodes.object.create({ cp, xml: store.put(cloneNode(item.el)), kind, label }, null, marks));
    }
  }
  const pPr = child(p, "w:pPr");
  const sectPr = child(pPr, "w:sectPr");
  const extra = { ...p.attrs };
  if (sectPr) extra["@sectPr"] = store.put(cloneNode(sectPr));
  if (group) extra["@group"] = group;
  const attrs = {
    paraPr,
    style: String(header.styleIndex(header.paragraphStyleOf(paraPr))),
    pageBreak,
    columnBreak: false,
    extra,
    emptyCp,
    sec: reader.sec,
  };
  if (sectPr) reader.sec += 1;
  const node = schema.nodes.paragraph.create(attrs, content);
  return schema.nodes.paragraph.create({ ...attrs, orig: store.put({ el: cloneNode(p), sig: signature(node) }) }, content);
};

const emptyParagraph = (reader, tblStyle = null) =>
  schema.nodes.paragraph.create({ paraPr: reader.header.paraId({ tblStyle }, null), emptyCp: reader.header.charId({ tblStyle }, null), sec: reader.sec });

/** 칸 테두리: 칸의 w:tcBorders → 표의 w:tblBorders(가장자리·안쪽) → 표 스타일 */
const cellBorders = (tableBorders, tc, { top, bottom, left, right }) => {
  const own = parseTableBorders(child(child(tc, "w:tcPr"), "w:tcBorders"));
  return {
    top: own.top || (top ? tableBorders.top : tableBorders.insideH) || NONE,
    bottom: own.bottom || (bottom ? tableBorders.bottom : tableBorders.insideH) || NONE,
    left: own.left || (left ? tableBorders.left : tableBorders.insideV) || NONE,
    right: own.right || (right ? tableBorders.right : tableBorders.insideV) || NONE,
  };
};

/** 표 사본에서 행을 뺀 틀 (표 설정·격자) */
const tableTemplate = (tbl) => {
  const copy = cloneNode(tbl);
  copy.children = copy.children.filter((item) => isEl(item) && item.name !== "w:tr" && item.name !== "w:sdt" && item.name !== "w:customXml");
  return copy;
};

const tableNode = (reader, tbl, { group = null } = {}) => {
  const { header, store } = reader;
  const tblStyle = tableStyleOf(tbl);
  const grid = tableGrid(tbl);
  const columns = gridColumns(tbl);
  const tblPr = child(tbl, "w:tblPr");
  const tableBorders = { ...header.tableStyleBorders(tblStyle), ...parseTableBorders(child(tblPr, "w:tblBorders")) };
  // 칸 안 여백: Word 기본(좌우 108 twip) → 표 스타일 → 표 → 칸
  const tableMargins = { top: 0, bottom: 0, left: 108, right: 108, ...header.tableStyleCellMargins(tblStyle), ...parseMargins(child(tblPr, "w:tblCellMar")) };
  const phantom = (colspan) =>
    schema.nodes.table_cell.create({ colspan, xml: store.put({ phantom: true }), borderFill: String(header.fillId({ left: NONE, right: NONE, top: NONE, bottom: NONE })) }, emptyParagraph(reader, tblStyle));
  const widthOf = (col, span, tc) => {
    const sum = columns.slice(col, col + span).reduce((total, value) => total + value, 0);
    const tcW = child(child(tc, "w:tcPr"), "w:tcW");
    const own = tcW && tcW.attrs["w:type"] !== "pct" && tcW.attrs["w:type"] !== "auto" ? Number(tcW.attrs["w:w"]) || 0 : 0;
    return (sum || own || 0) * TWIP || null;
  };
  const rows = grid.rows.map((row, rowIndex) => {
    const rowTemplate = cloneNode(row.tr);
    rowTemplate.children = rowTemplate.children.filter((item) => isEl(item) && item.name !== "w:tc" && item.name !== "w:sdt" && item.name !== "w:customXml");
    const cont = new Map(row.continued.map((item) => [item.col, cloneNode(item.tc)]));
    const isHeader = !!child(child(row.tr, "w:trPr"), "w:tblHeader");
    const cells = [];
    if (row.before) cells.push(phantom(row.before));
    for (const cell of row.cells) {
      const tcPr = child(cell.tc, "w:tcPr");
      const shd = child(tcPr, "w:shd")?.attrs["w:fill"];
      const borders = cellBorders(tableBorders, cell.tc, {
        top: rowIndex === 0,
        bottom: rowIndex + cell.rowSpan >= grid.rowCount,
        left: cell.col === 0,
        right: cell.col + cell.colSpan >= grid.colCount,
      });
      const margins = { ...tableMargins, ...parseMargins(child(tcPr, "w:tcMar")) };
      const borderFill = String(header.fillId({ ...borders, fill: shd && shd.toLowerCase() !== "auto" ? `#${shd.toUpperCase()}` : null, margins }));
      const template = cloneNode(cell.tc);
      template.children = template.children.filter((item) => isEl(item) && item.name === "w:tcPr");
      const blocks = blocksFrom(reader, cell.tc, { tblStyle });
      cells.push(
        schema.nodes.table_cell.create(
          {
            colspan: cell.colSpan,
            rowspan: cell.rowSpan,
            width: widthOf(cell.col, cell.colSpan, cell.tc),
            borderFill,
            vertAlign: VALIGN[child(tcPr, "w:vAlign")?.attrs["w:val"]] || "TOP",
            header: isHeader,
            // 읽은 테두리·배경 번호도 둔다: 사람이 셀 테두리/배경을 바꾼 칸만 저장할 때 새로 적는다
            xml: store.put({ el: template, borderFill }),
          },
          blocks.length ? blocks : [emptyParagraph(reader, tblStyle)]
        )
      );
    }
    if (row.after) cells.push(phantom(row.after));
    // 줄 높이 (w:trHeight, twip) → HWPUNIT. Ctrl+↑·↓로 바꾸면 다시 적는다
    const trHeight = Number(child(child(row.tr, "w:trPr"), "w:trHeight")?.attrs["w:val"]) || 0;
    return schema.nodes.table_row.create({ xml: store.put({ el: rowTemplate, cont }), height: trHeight ? trHeight * TWIP : null }, cells);
  });
  const attrs = {
    xml: store.put({ el: tableTemplate(tbl), grid: columns }),
    wrap: group,
    joinPrev: false,
    sec: reader.sec,
    width: columns.reduce((total, value) => total + value, 0) * TWIP || null,
    borderFill: null,
  };
  const node = schema.nodes.table.create(attrs, rows);
  const done = schema.nodes.table.create({ ...attrs, orig: store.put({ el: cloneNode(tbl), sig: signature(node) }) }, rows);
  // 마지막 행을 뺀 모든 행이 '다음 문단과 함께'면 Word는 표를 나누지 않고 통째로 넘긴다
  const trs = grid.rows.map((row) => row.tr);
  const kept = trs.length > 1 && trs.slice(0, -1).every((tr) => { const ps = findAll(tr, "w:p"); return ps.length > 0 && ps.every((p) => child(child(p, "w:pPr"), "w:keepNext") && child(child(p, "w:pPr"), "w:keepNext").attrs["w:val"] !== "0"); });
  if (kept) nodeHints.set(done, { split: "none" });
  return done;
};

/** 감싸개 틀 (블록을 감싼 콘텐츠 컨트롤·사용자 XML): 내용을 뺀 사본 */
const blockWrapperTemplate = (el) => {
  const copy = cloneNode(el);
  if (el.name === "w:sdt") {
    copy.children = copy.children.filter((item) => isEl(item) && item.name !== "w:sdtContent");
    copy.children.push({ name: "w:sdtContent", attrs: {}, children: [] });
  } else copy.children = copy.children.filter((item) => isEl(item) && item.name === "w:customXmlPr");
  return copy;
};

const BLOCK_LABELS = { "w:altChunk": "[다른 문서 조각]", "m:oMathPara": "[수식]" };

/** 블록 요소들 → 편집기 블록들 */
const blocksFrom = (reader, container, { tblStyle = null, group = null } = {}) => {
  const out = [];
  for (const item of container.children) {
    if (!isEl(item)) continue;
    if (item.name === "w:p") out.push(paragraphNode(reader, item, { tblStyle, group }));
    else if (item.name === "w:tbl") out.push(tableNode(reader, item, { group }));
    else if (item.name === "w:sdt" || item.name === "w:customXml") {
      const content = item.name === "w:sdt" ? child(item, "w:sdtContent") : item;
      const key = reader.store.put({ el: blockWrapperTemplate(item), parent: group });
      const inner = content ? blocksFrom(reader, content, { tblStyle, group: key }) : [];
      if (inner.length) out.push(...inner);
      else out.push(blockObject(reader, item, group));
    } else if (item.name === "w:tcPr" || item.name === "w:sectPr") continue;
    else out.push(blockObject(reader, item, group));
  }
  return out;
};

const blockObject = (reader, el, group) => {
  const { kind } = objectKind(el);
  const attrs = { xml: reader.store.put(cloneNode(el)), kind: kind === "other" && !BLOCK_LABELS[el.name] ? "hidden" : kind, label: BLOCK_LABELS[el.name] || "", wrap: group, sec: reader.sec };
  return schema.nodes.block_object.create(attrs);
};

/**
 * DOCX 문서 → 편집기 문서
 * @param {import("../../../docx/package.js").DocxDocument} ddoc
 */
/** 글상자 안 같은 곳의 블록들 → 편집기 노드 (화면에 그리기만 한다: docx/objects.js) */
export const docxBlocks = (ddoc, container, store) => blocksFrom(createReader(ddoc, store), container);

export const docxToDoc = (ddoc, store) => {
  const reader = createReader(ddoc, store);
  const blocks = blocksFrom(reader, ddoc.body);
  return schema.nodes.doc.create(null, blocks.length ? blocks : [emptyParagraph(reader)]);
};

// ── 편집기 → DOCX ─────────────────────────────────────────────────────

const PAGE_BREAK = () => ({ name: "w:br", attrs: { "w:type": "page" }, children: [] });
const NEW_PARAGRAPH_IDS = ["w14:paraId", "w14:textId"];

/** 블록의 감싸개 열쇠 */
const groupOf = (node) => (node.type.name === "paragraph" ? node.attrs.extra?.["@group"] : node.attrs.wrap) || null;

const paragraphElement = (writer, node) => {
  const { header, store } = writer;
  const sectKey = node.attrs.extra?.["@sectPr"] || null;
  // 같은 구역 설정을 여러 문단이 가지면(문단 나누기) 마지막 문단만 갖는다 (구역은 그 문단에서 끝난다)
  const ownsSection = sectKey && writer.sectionOwners.get(sectKey) === node;
  const orig = store.get(node.attrs.orig);
  if (orig && orig.sig === signature(node)) {
    const copy = cloneNode(orig.el);
    if (sectKey && !ownsSection) {
      const pPr = child(copy, "w:pPr");
      if (pPr) pPr.children = pPr.children.filter((item) => item.name !== "w:sectPr");
    }
    return copy;
  }
  const extra = node.attrs.extra || {};
  const attrs = {};
  for (const key in extra) if (!key.startsWith("@") && key !== "id") attrs[key] = extra[key];
  // 나눠서 새로 생긴 문단은 Word 문단 번호를 겹쳐 쓰지 않는다
  if (extra.id === "0" || writer.usedIds.has(attrs["w14:paraId"])) for (const key of NEW_PARAGRAPH_IDS) delete attrs[key];
  if (attrs["w14:paraId"]) writer.usedIds.add(attrs["w14:paraId"]);
  const sectPr = ownsSection ? cloneNode(store.get(sectKey)) : null;
  // 화면에서 만든 빈 새 쪽: 나누기 글자(w:br)만 넣으면 Word가 그 문단을 앞쪽에 두므로 문단 속성으로 적는다
  const emptyPage = node.attrs.pageBreak && !node.childCount && !header.paraPr(node.attrs.paraPr)?.pageBreakBefore;
  const pPr = header.paragraphProps(emptyPage ? header.ensureParaPr(node.attrs.paraPr, { pageBreakBefore: true }) : node.attrs.paraPr, node.attrs.emptyCp, sectPr);
  const items = [];
  let lastCp = null;
  node.forEach((inline) => {
    const wrap = inline.marks.find((mark) => mark.type.name === "wrap");
    const wraps = wrap ? wrap.attrs.keys.split(" ").filter(Boolean).map((key) => store.get(key)).filter(Boolean) : [];
    const cp = String((inline.isText ? cpOf(inline.marks) : inline.attrs.cp) ?? lastCp ?? node.attrs.emptyCp);
    lastCp = cp;
    if (inline.isText) items.push({ type: "text", text: cleanXmlText(inline.text), charPr: cp, wraps });
    else if (inline.type.name === "br") items.push({ type: "inline", el: { name: "w:br", attrs: {}, children: [] }, charPr: cp, wraps });
    else if (inline.type.name === "tab") items.push({ type: "inline", el: cloneNode(store.get(inline.attrs.xml) || { name: "w:tab", attrs: {}, children: [] }), charPr: cp, wraps });
    else if (inline.type.name === "object") {
      const el = store.get(inline.attrs.xml);
      if (el) items.push({ type: isRunLevel(el) ? "inline" : "object", el: cloneNode(el), charPr: cp, wraps });
    }
  });
  if (node.attrs.pageBreak && !emptyPage && !header.paraPr(node.attrs.paraPr)?.pageBreakBefore) {
    items.unshift({ type: "inline", el: PAGE_BREAK(), charPr: items.find((item) => item.type === "text")?.charPr ?? String(node.attrs.emptyCp), wraps: [] });
  }
  const p = { name: "w:p", attrs, children: pPr ? [pPr] : [] };
  return rebuildParagraph(p, items, { header });
};

/** 칸 자리 계산 (합친 칸을 건너뛰며 왼쪽 위부터 채운다) */
const placeCells = (tableNodeValue) => {
  const taken = [];
  const placed = [];
  let colCount = 0;
  tableNodeValue.forEach((row, _offset, rowIndex) => {
    let col = 0;
    const cells = [];
    row.forEach((cell) => {
      taken[rowIndex] ||= [];
      while (taken[rowIndex][col]) col += 1;
      const { colspan, rowspan } = cell.attrs;
      for (let r = rowIndex; r < rowIndex + rowspan; r += 1) {
        taken[r] ||= [];
        for (let c = col; c < col + colspan; c += 1) taken[r][c] = cell;
      }
      cells.push({ cell, row: rowIndex, col });
      col += colspan;
      colCount = Math.max(colCount, col);
    });
    placed.push(cells);
  });
  return { placed, colCount };
};

const defaultTable = (writer, width, columns) => {
  const tblStyle = writer.header.styleIdByName("Table Grid");
  const single = { "w:val": "single", "w:sz": "4", "w:space": "0", "w:color": "auto" };
  return {
    name: "w:tbl",
    attrs: {},
    children: [
      {
        name: "w:tblPr",
        attrs: {},
        children: [
          ...(tblStyle ? [{ name: "w:tblStyle", attrs: { "w:val": tblStyle }, children: [] }] : []),
          { name: "w:tblW", attrs: { "w:w": String(Math.round(width / TWIP)), "w:type": "dxa" }, children: [] },
          { name: "w:tblBorders", attrs: {}, children: ["top", "left", "bottom", "right", "insideH", "insideV"].map((side) => ({ name: `w:${side}`, attrs: { ...single }, children: [] })) },
          { name: "w:tblLook", attrs: { "w:val": "04A0", "w:firstRow": "1", "w:lastRow": "0", "w:firstColumn": "1", "w:lastColumn": "0", "w:noHBand": "0", "w:noVBand": "1" }, children: [] },
        ],
      },
      { name: "w:tblGrid", attrs: {}, children: columns.map(() => ({ name: "w:gridCol", attrs: {}, children: [] })) },
    ],
  };
};

const VALIGN_VALUES = { TOP: "top", CENTER: "center", BOTTOM: "bottom" };

/** 칸 하나: 칸 틀(w:tcPr)에 너비·합침·세로 정렬을 맞추고 내용을 넣는다 */
const cellElement = (writer, cell, width, content) => {
  const { header, store } = writer;
  const record = store.get(cell.attrs.xml);
  const tc = record?.el ? cloneNode(record.el) : { name: "w:tc", attrs: {}, children: [] };
  let tcPr = child(tc, "w:tcPr");
  if (!tcPr) {
    tcPr = { name: "w:tcPr", attrs: {}, children: [] };
    tc.children.unshift(tcPr);
  }
  setChild(tcPr, "tcW", TCPR_ORDER, { "w:w": String(Math.round(width / TWIP)), "w:type": "dxa" }, { replace: true });
  setChild(tcPr, "gridSpan", TCPR_ORDER, cell.attrs.colspan > 1 ? { "w:val": String(cell.attrs.colspan) } : null, { replace: true });
  setChild(tcPr, "vMerge", TCPR_ORDER, cell.attrs.rowspan > 1 ? { "w:val": "restart" } : null, { replace: true });
  const vAlign = VALIGN_VALUES[cell.attrs.vertAlign] || "top";
  if (child(tcPr, "w:vAlign") || vAlign !== "top") setChild(tcPr, "vAlign", TCPR_ORDER, { "w:val": vAlign }, { replace: true });
  // 편집기에서 칸 안 여백을 정했으면 칸 여백(w:tcMar)으로 적는다
  if (cell.attrs.padding) {
    const tcMar = setChild(tcPr, "tcMar", TCPR_ORDER, {}, { replace: true });
    tcMar.children = ["top", "left", "bottom", "right"].map((side) => ({ name: `w:${side}`, attrs: { "w:w": String(Math.round(cell.attrs.padding[side] / TWIP)), "w:type": "dxa" }, children: [] }));
  }
  const patch = cellFillPatch(header, record, cell);
  applyFillPatch(tcPr, patch);
  // Word는 칸이 문단으로 끝나야 한다
  if (!content.length || content[content.length - 1].name !== "w:p") content.push({ name: "w:p", attrs: {}, children: [] });
  tc.children = [tcPr, ...content];
  // 세로로 합친 칸의 아래 조각(w:vMerge)에도 같은 테두리·배경을 적는다 (tableElement)
  tc.fillPatch = patch;
  return tc;
};

const SIDES = ["top", "left", "bottom", "right"];

/**
 * 새 칸(틀 없음)과 셀 테두리/배경을 바꾼 칸에 적을 것. 그대로인 칸은 null (원래 w:tcPr을 지킨다).
 * 바꾼 칸도 바뀐 것만 적는다: 네 변이 읽은 때와 같으면 w:tcBorders는 두고(표 스타일 색·굵기 유지), 배경이 같으면 w:shd도 둔다.
 */
const cellFillPatch = (header, record, cell) => {
  const id = cell.attrs.borderFill;
  if (id === null || id === undefined) return null;
  const fresh = !record?.el;
  if (!fresh && (record.borderFill === undefined || String(id) === String(record.borderFill))) return null;
  const fill = header.borderFill(id);
  if (!fill) return null;
  const old = fresh ? null : header.borderFill(record.borderFill);
  const sameSides = !!old && SIDES.every((side) => JSON.stringify(old[side] ?? null) === JSON.stringify(fill[side] ?? null));
  const before = old?.fill || null, after = fill.fill || null;
  return {
    borders: sameSides ? null : SIDES.map((side) => ({ name: `w:${side}`, attrs: borderAttrs(fill[side]), children: [] })),
    shd: fresh ? (after ? after : undefined) : before === after ? undefined : after,
  };
};

/** cellFillPatch를 칸 틀에 적는다. shd: undefined는 그대로, null은 지움 */
const applyFillPatch = (tcPr, patch) => {
  if (!patch || !tcPr) return;
  if (patch.borders) setChild(tcPr, "tcBorders", TCPR_ORDER, {}, { replace: true }).children = patch.borders.map((side) => cloneNode(side));
  if (patch.shd !== undefined) setChild(tcPr, "shd", TCPR_ORDER, patch.shd ? { "w:val": "clear", "w:color": "auto", "w:fill": patch.shd.replace(/^#/, "").toUpperCase() } : null, { replace: true });
};

const TRPR_ORDER = ["cnfStyle", "divId", "gridBefore", "gridAfter", "wBefore", "wAfter", "cantSplit", "trHeight", "tblHeader", "tblCellSpacing", "jc", "hidden", "ins", "del", "trPrChange"];

/** 줄 높이가 읽은 값과 다르면 w:trHeight(최소 높이)로 적는다 */
const writeRowHeight = (tr, height) => {
  if (!height) return;
  const value = String(Math.round(height / TWIP));
  let trPr = child(tr, "w:trPr");
  if (child(trPr, "w:trHeight")?.attrs["w:val"] === value) return;
  if (!trPr) {
    trPr = { name: "w:trPr", attrs: {}, children: [] };
    const at = tr.children.findIndex((item) => isEl(item) && item.name === "w:tblPrEx");
    tr.children.splice(at + 1, 0, trPr);
  }
  const rule = child(trPr, "w:trHeight")?.attrs["w:hRule"];
  setChild(trPr, "trHeight", TRPR_ORDER, { "w:val": value, ...(rule && rule !== "auto" ? { "w:hRule": rule } : { "w:hRule": "atLeast" }) }, { replace: true });
};

const tableElement = (writer, node) => {
  const { store } = writer;
  const orig = store.get(node.attrs.orig);
  if (orig && orig.sig === signature(node)) return cloneNode(orig.el);
  const record = store.get(node.attrs.xml);
  const { placed, colCount } = placeCells(node);
  // 열 너비: 한 칸짜리 칸의 너비, 모르면 원래 격자, 그것도 없으면 남은 너비를 나눈다
  const columns = new Array(colCount).fill(null);
  for (const row of placed) for (const { cell, col } of row) if (cell.attrs.colspan === 1 && cell.attrs.width && columns[col] === null && !store.get(cell.attrs.xml)?.phantom) columns[col] = cell.attrs.width;
  const original = record?.grid || [];
  if (original.length === colCount) for (let i = 0; i < colCount; i += 1) if (columns[i] === null && original[i]) columns[i] = original[i] * TWIP;
  const tableWidth = node.attrs.width || (writer.bodyWidth ?? 45130);
  const known = columns.reduce((sum, value) => sum + (value || 0), 0);
  const unknown = columns.filter((value) => value === null).length;
  if (unknown) {
    // 남은 너비를 나누고, 모자라면(열을 더했을 때) 다른 열의 보통 너비를 준 뒤 표 너비에 맞춰 줄인다
    const rest = Math.floor((tableWidth - known) / unknown);
    const average = colCount > unknown ? known / (colCount - unknown) : tableWidth / colCount;
    const share = rest >= Math.min(average, 2000) ? rest : average;
    for (let i = 0; i < colCount; i += 1) if (columns[i] === null) columns[i] = share;
    const total = columns.reduce((sum, value) => sum + value, 0);
    if (total > tableWidth * 1.01) for (let i = 0; i < colCount; i += 1) columns[i] = Math.round((columns[i] * tableWidth) / total);
  }
  const tbl = record?.el ? cloneNode(record.el) : defaultTable(writer, tableWidth, columns);
  const gridEl = child(tbl, "w:tblGrid") || { name: "w:tblGrid", attrs: {}, children: [] };
  if (!child(tbl, "w:tblGrid")) tbl.children.splice(tbl.children.findIndex((item) => item.name === "w:tblPr") + 1, 0, gridEl);
  gridEl.children = columns.map((value) => ({ name: "w:gridCol", attrs: { "w:w": String(Math.round(value / TWIP)) }, children: [] }));
  // 편집기에서 표 너비를 바꿨으면 (Ctrl+방향키·칸 넣기) 고정 너비(w:tblW dxa)도 맞춘다
  const tblW = child(child(tbl, "w:tblPr"), "w:tblW");
  const readWidth = (record?.grid || []).reduce((sum, value) => sum + value, 0) * TWIP;
  if (tblW && tblW.attrs["w:type"] === "dxa" && node.attrs.width && Math.abs(node.attrs.width - readWidth) >= TWIP) tblW.attrs["w:w"] = String(Math.round(node.attrs.width / TWIP));
  const span = (col, colspan) => columns.slice(col, col + colspan).reduce((sum, value) => sum + value, 0);
  // 세로 합침: 아래 행들의 같은 열 자리에 이어지는 칸(w:vMerge)을 둔다
  const covered = []; // covered[row][col] = { owner tc, colspan }
  const trs = [];
  node.forEach((row, _offset, rowIndex) => {
    const rowRecord = store.get(row.attrs.xml);
    const tr = rowRecord?.el ? cloneNode(rowRecord.el) : { name: "w:tr", attrs: {}, children: [] };
    const tcs = [];
    const starts = new Map(placed[rowIndex].map((item) => [item.col, item]));
    for (let col = 0; col < colCount; ) {
      const start = starts.get(col);
      if (start) {
        const { cell } = start;
        if (store.get(cell.attrs.xml)?.phantom) {
          col += cell.attrs.colspan;
          continue;
        }
        const content = [];
        collectBlocks(writer, cell, content);
        const tc = cellElement(writer, cell, span(col, cell.attrs.colspan), content);
        const fillPatch = tc.fillPatch;
        delete tc.fillPatch;
        tcs.push(tc);
        for (let r = rowIndex + 1; r < rowIndex + cell.attrs.rowspan; r += 1) {
          covered[r] ||= [];
          covered[r][col] = { tc, colspan: cell.attrs.colspan, patch: fillPatch };
        }
        col += cell.attrs.colspan;
        continue;
      }
      const cover = covered[rowIndex]?.[col];
      if (cover) {
        const kept = rowRecord?.cont?.get(col);
        const tc = kept ? cloneNode(kept) : { name: "w:tc", attrs: {}, children: [cloneNode(child(cover.tc, "w:tcPr")), { name: "w:p", attrs: {}, children: [] }] };
        const tcPr = child(tc, "w:tcPr");
        if (tcPr) {
          setChild(tcPr, "tcW", TCPR_ORDER, { "w:w": String(Math.round(span(col, cover.colspan) / TWIP)), "w:type": "dxa" }, { replace: true });
          setChild(tcPr, "vMerge", TCPR_ORDER, {}, { replace: true });
          // 합친 칸의 테두리·배경을 바꿨으면 아래 조각도 같게 (Word는 조각마다 칸 틀을 본다)
          applyFillPatch(tcPr, cover.patch);
        }
        tcs.push(tc);
        col += cover.colspan;
        continue;
      }
      col += 1;
    }
    tr.children = [...tr.children.filter((item) => isEl(item) && item.name !== "w:tc"), ...tcs];
    writeRowHeight(tr, row.attrs.height);
    trs.push(tr);
  });
  tbl.children = [...tbl.children.filter((item) => isEl(item) && item.name !== "w:tr"), ...trs];
  return tbl;
};

/** 노드 하나 → XML 요소 */
const blockElement = (writer, node) => {
  if (node.type.name === "paragraph") return paragraphElement(writer, node);
  if (node.type.name === "table") return tableElement(writer, node);
  if (node.type.name === "block_object") {
    const el = writer.store.get(node.attrs.xml);
    return el ? cloneNode(el) : null;
  }
  return null;
};

/** 감싸개 열쇠들 (바깥부터) */
const chainOf = (store, node) => {
  const chain = [];
  let key = groupOf(node);
  while (key) {
    chain.unshift(key);
    key = store.get(key)?.parent || null;
  }
  return chain;
};

/** 블록 노드들(문서 맨 위 또는 칸 안) → XML 요소들. 같은 감싸개에 든 이웃 블록은 다시 감싼다 */
const collectBlocks = (writer, parent, out) => {
  const nodes = [];
  parent.forEach((node) => nodes.push(node));
  const build = (list, depth) => {
    const result = [];
    for (let i = 0; i < list.length; ) {
      const chain = chainOf(writer.store, list[i]);
      if (chain.length > depth) {
        const key = chain[depth];
        const group = [];
        while (i < list.length && chainOf(writer.store, list[i])[depth] === key) group.push(list[(i += 1) - 1]);
        const wrapper = cloneNode(writer.store.get(key).el);
        const inner = build(group, depth + 1);
        if (wrapper.name === "w:sdt") child(wrapper, "w:sdtContent").children = inner;
        else wrapper.children.push(...inner);
        result.push(wrapper);
        continue;
      }
      const el = blockElement(writer, list[i]);
      if (el) result.push(el);
      i += 1;
    }
    return result;
  };
  out.push(...build(nodes, 0));
};

/**
 * 편집기 문서를 DOCX 문서의 본문에 다시 쓴다. 본문 끝 구역 설정과 그 밖의 파일(스타일·그림 등)은 그대로다.
 */
export const docToDocx = (pmDoc, ddoc, store, { bodyWidth } = {}) => {
  // 구역 설정마다 마지막으로 가진 문단 (문서 차례)
  const sectionOwners = new Map();
  pmDoc.descendants((node) => {
    const key = node.type.name === "paragraph" ? node.attrs.extra?.["@sectPr"] : null;
    if (key) sectionOwners.set(key, node);
    return node.type.name !== "paragraph";
  });
  const writer = { header: ddoc.header, store, sectionOwners, usedIds: new Set(), bodyWidth };
  const out = [];
  collectBlocks(writer, pmDoc, out);
  const body = ddoc.body;
  const tail = body.children.filter((item) => isEl(item) && item.name === "w:sectPr");
  // 본문이 표로 끝나면 빈 문단을 둔다 (Word는 표 뒤에 문단이 있어야 한다)
  if (!out.length || out[out.length - 1].name === "w:tbl") out.push({ name: "w:p", attrs: {}, children: [] });
  body.children = [...out, ...tail];
  return ddoc;
};
