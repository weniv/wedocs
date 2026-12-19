// HWPX(XML 나무) ↔ 편집기 문서(ProseMirror).
//
// 읽을 때: 문단·표를 편집기 노드로 바꾸고, 원래 XML은 문서별 보관소(store)에 둔다.
// 쓸 때: 처음 읽은 모양에서 바뀌지 않은 문단·표는 원래 XML을 그대로 다시 쓴다 (한글이 계산해 둔 줄 배치까지).
//        바뀐 문단만 새로 만들고, 그 문단의 줄 배치는 빼서 한글이 열 때 다시 계산하게 둔다.
import { cloneNode, child, elements, findAll } from "../../../common/xml.js";
import { cleanXmlText } from "../../../common/xmlText.js";
import { cellParagraphs, dropLayout, inlineText, lastCharPr, paragraphItems, rebuildParagraph, tableOnlyTables } from "../../../hwpx/text.js";
import { schema, cpOf } from "../schema.js";
import { nodeHints } from "../plugins.js";
import { cellInnerWidth, cellPadding, floatingBelow, samePadding, inlineTable, linesegs, pageNumbering, rightTabLine, startsPage, tabHint, tableHint, tableOuterWidth, tablePlacement } from "./layout.js";
import { bodyWidth, pageOf } from "../../../hwpx/ops.js";
import { lineBreaks } from "./lines.js";
import { pt } from "../styles.js";

/** 노드의 모양 (orig를 뺀 JSON). 처음 읽은 것과 같은지 견줄 때 쓴다 */
const signature = (node) => JSON.stringify(node.type.create({ ...node.attrs, orig: null }, node.content, node.marks).toJSON());

const cpMark = (id) => schema.marks.cp.create({ id: String(id) });

// 쪽 번호 자리(pageNum)·새 번호(newNum)는 본문에 보이는 글이 아니라 쪽 설정이다
const CTRL_KINDS = { "hp:fieldBegin": "fieldBegin", "hp:fieldEnd": "fieldEnd", "hp:colPr": "hidden", "hp:footNote": "note", "hp:endNote": "note", "hp:autoNum": "auto", "hp:pageNum": "hidden", "hp:bookmark": "hidden", "hp:pageHiding": "hidden", "hp:newNum": "hidden", "hp:header": "hidden", "hp:footer": "hidden", "hp:indexmark": "hidden" };
const SHAPES = new Set(["hp:container", "hp:rect", "hp:ellipse", "hp:line", "hp:polygon", "hp:curve", "hp:arc", "hp:connectLine", "hp:textart"]);

/** 개체 종류와 화면 이름 */
const objectKind = (el) => {
  if (el.name === "hp:pic") return { kind: "pic", label: "" };
  if (el.name === "hp:tbl") return { kind: "tbl", label: "[표]" };
  if (el.name === "hp:secPr") return { kind: "hidden", label: "" };
  if (el.name === "hp:equation") return { kind: "equation", label: "[수식]" };
  if (SHAPES.has(el.name)) return { kind: "shape", label: "[그리기 개체]" };
  if (el.name === "hp:ole") return { kind: "ole", label: "[OLE 개체]" };
  if (el.name === "hp:ctrl") {
    const inner = el.children.find((item) => item.name);
    const kind = CTRL_KINDS[inner?.name] || "ctrl";
    if (kind === "fieldBegin") {
      const params = child(inner, "hp:parameters");
      const direction = elements(params, "hp:stringParam").find((param) => param.attrs.name === "Direction");
      return { kind, label: direction ? direction.children.filter((text) => typeof text === "string").join("") : inner.attrs.name || "" };
    }
    if (kind === "note") return { kind, label: "*" };
    if (kind === "auto") return { kind, label: "#" };
    return { kind, label: "" };
  }
  return { kind: "other", label: "" };
};

const PARA_ATTR_KEYS = ["id", "paraPrIDRef", "styleIDRef", "pageBreak", "columnBreak", "merged"];

// ── HWPX → 편집기 ─────────────────────────────────────────────────────

/** 노드에 화면 정보를 더한다 (style·class는 이어 붙인다) */
const addHint = (node, hint) => {
  if (!hint) return node;
  const current = nodeHints.get(node);
  if (!current) {
    nodeHints.set(node, { ...hint });
    return node;
  }
  const merged = { ...current, ...hint };
  if (current.style && hint.style) merged.style = `${current.style};${hint.style}`;
  if (current.class && hint.class) merged.class = `${current.class} ${hint.class}`;
  nodeHints.set(node, merged);
  return node;
};

/** 글 아래에 놓인 개체는 글 뒤로 (layout.js floatingBelow) */
const displayOrder = (items) => {
  const below = items.filter((item) => item.type === "object" && floatingBelow(item.el));
  if (!below.length || !items.some((item) => item.type === "text" && item.text.trim())) return items;
  return [...items.filter((item) => !below.includes(item)), ...below];
};

/**
 * 문단 → 편집기 문단. skip: 따로 블록으로 꺼낸 개체(글 문단에 딸린 표), attached: 그 표들의 보관소 열쇠
 */
const paragraphNode = (p, sec, store, { skip = null, attached = null } = {}) => {
  const content = [];
  const all = paragraphItems(p);
  const items = skip ? all.filter((item) => !skip.has(item.el)) : all;
  const ordered = displayOrder(items);
  for (const item of ordered) {
    if (item.type === "text") {
      content.push(schema.text(item.text, [cpMark(item.charPr)]));
    } else if (item.type === "inline") {
      if (item.el.name === "hp:lineBreak") content.push(schema.nodes.br.create({ cp: item.charPr }));
      else if (item.el.name === "hp:tab") content.push(addHint(schema.nodes.tab.create({ cp: item.charPr, xml: store.put(cloneNode(item.el)) }), tabHint(item.el)));
      else content.push(schema.nodes.object.create({ cp: item.charPr, xml: store.put(cloneNode(item.el)), kind: "inline", label: inlineText(item.el) }));
    } else {
      const { kind, label } = objectKind(item.el);
      content.push(schema.nodes.object.create({ cp: item.charPr, xml: store.put(cloneNode(item.el)), kind, label }));
    }
  }
  const extra = {};
  for (const key in p.attrs) if (!["paraPrIDRef", "styleIDRef", "pageBreak", "columnBreak"].includes(key)) extra[key] = p.attrs[key];
  const attrs = {
    paraPr: p.attrs.paraPrIDRef ?? "0",
    style: p.attrs.styleIDRef ?? "0",
    pageBreak: p.attrs.pageBreak === "1",
    columnBreak: p.attrs.columnBreak === "1",
    extra,
    emptyCp: lastCharPr(p),
    sec,
  };
  const node = schema.nodes.paragraph.create(attrs, content);
  const done = schema.nodes.paragraph.create({ ...attrs, orig: store.put({ el: cloneNode(p), sig: signature(node), attached }) }, content);
  // 한글이 저장한 줄 나눔 (화면이 따른다: lines.js). 글 뒤로 옮긴 개체가 있으면 차례가 달라 쓰지 않는다
  const lines = ordered === items && content.length ? withoutSkipped(lineBreaks(p, all), all, skip) : null;
  if (lines) addHint(done, { lines });
  return rightTabLine(p, items) ? addHint(done, { class: "has-right-tab" }) : done;
};

/** 따로 꺼낸 개체를 뺀 편집기 자리로 줄 나눔을 옮긴다 (개체 하나가 편집기 자리 하나) */
const withoutSkipped = (lines, items, skip) => {
  if (!lines || !skip?.size) return lines;
  const removed = [];
  let offset = 0;
  for (const item of items) {
    const size = item.type === "text" ? item.text.length : 1;
    if (skip.has(item.el)) removed.push(offset);
    offset += size;
  }
  const shift = (at) => at - removed.filter((pos) => pos < at).length;
  const total = shift(offset);
  const breaks = [...new Set(lines.breaks.map(shift))].filter((at) => at > 0 && at < total);
  const edges = [0, ...breaks, total];
  return { ...lines, breaks, lengths: edges.slice(1).map((value, i) => value - edges[i]) };
};

const emptyParagraph = (sec = 0, cp = "0") => schema.nodes.paragraph.create({ sec, emptyCp: cp });

const tableNode = (tbl, { sec, wrap, joinPrev }, store, ctx) => {
  const template = cloneNode(tbl);
  template.children = template.children.filter((item) => item.name !== "hp:tr");
  const rows = elements(tbl, "hp:tr").map((tr) => {
    const rowTemplate = { ...cloneNode(tr), children: [] };
    const cells = elements(tr, "hp:tc").map((tc) => {
      const span = child(tc, "hp:cellSpan");
      const size = child(tc, "hp:cellSz");
      const subList = child(tc, "hp:subList");
      const cellTemplate = cloneNode(tc);
      const templateSub = child(cellTemplate, "hp:subList");
      if (templateSub) templateSub.children = [];
      const blocks = blocksFrom(cellParagraphs(tc), sec, store, { ...ctx, top: false, width: cellInnerWidth(tbl, tc) });
      const cell = schema.nodes.table_cell.create(
        {
          colspan: Math.max(1, Number(span?.attrs.colSpan ?? 1)),
          rowspan: Math.max(1, Number(span?.attrs.rowSpan ?? 1)),
          width: size ? Number(size.attrs.width) : null,
          height: size ? Number(size.attrs.height) : null,
          borderFill: tc.attrs.borderFillIDRef ?? null,
          vertAlign: subList?.attrs.vertAlign || "CENTER",
          header: tc.attrs.header === "1",
          padding: cellPadding(tbl, tc),
          xml: store.put(cellTemplate),
        },
        blocks.length ? blocks : [emptyParagraph(sec)]
      );
      return cell;
    });
    return schema.nodes.table_row.create({ xml: store.put(rowTemplate) }, cells);
  });
  const size = child(tbl, "hp:sz");
  const attrs = {
    xml: store.put(template),
    wrap,
    joinPrev,
    sec,
    width: size ? Number(size.attrs.width) : null,
    borderFill: tbl.attrs.borderFillIDRef ?? null,
  };
  const node = schema.nodes.table.create(attrs, rows);
  return addHint(schema.nodes.table.create({ ...attrs, orig: store.put({ el: cloneNode(tbl), sig: signature(node) }) }, rows), tableHint(tbl));
};

/**
 * 문단들 → 편집기 블록들.
 * ctx: { header, top: 문서 맨 위 흐름인지, sectionStart: 구역 첫 문단이 새 쪽인지 }
 * 맨 위 흐름이면 한글이 쪽을 나눈 자리(줄 배치의 세로 자리 0)와 쪽 나눔을 블록 정보로 붙인다.
 */
const blocksFrom = (paragraphs, sec, store, ctx = {}) => {
  const blocks = [];
  // 표 바깥 여백 (위아래 표의 여백이 겹치지 않게 앞 표의 아래 여백을 뒤 표 위 여백에 더한다)
  const placements = new Map();
  let columns = 1;
  const pageHint = (p, index) => {
    if (!ctx.top) return null;
    const hint = {};
    for (const item of paragraphItems(p)) {
      const colPr = item.type === "object" && item.el.name === "hp:ctrl" ? child(item.el, "hp:colPr") : null;
      if (colPr) columns = Math.max(1, Number(colPr.attrs.colCount) || 1);
    }
    // 쪽 번호 설정은 표 칸 안 문단에 있어도 이 블록이 놓인 쪽에 쓴다
    for (const ctrl of findAll(p, "hp:ctrl")) Object.assign(hint, pageNumbering(ctrl));
    if (index === 0) {
      if (ctx.sectionStart) hint.pageBreak = true;
    } else if (p.attrs.pageBreak === "1" || ctx.header?.paraPr(p.attrs.paraPrIDRef ?? 0)?.pageBreakBefore) {
      // 쪽 나눔: 표 문단은 편집기 표 노드에 pageBreak 속성이 없어 정보로 넘긴다
      hint.pageBreak = true;
    } else if (columns === 1 && startsPage(p)) {
      // 다단에서는 세로 자리 0이 새 단일 수 있어 따르지 않는다
      hint.pageStart = true;
    }
    return Object.keys(hint).length ? hint : null;
  };
  paragraphs.forEach((p, index) => {
    const tables = tableOnlyTables(p);
    if (!tables) {
      // 글과 같은 문단에 든 표는 글 문단 뒤에 딸린 표 블록으로 꺼낸다 (칸을 고칠 수 있고 쪽 사이로 나뉜다). 저장할 때 다시 한 문단으로 묶는다
      const held = paragraphItems(p).filter((item) => item.type === "object" && item.el.name === "hp:tbl");
      if (!held.length) {
        blocks.push(addHint(paragraphNode(p, sec, store), pageHint(p, index)));
        return;
      }
      const wrap = store.put({ attrs: { ...p.attrs }, before: [], after: [], tblCharPr: held[0].charPr, count: held.length, el: null, host: true });
      const para = paragraphNode(p, sec, store, { skip: new Set(held.map((item) => item.el)), attached: wrap });
      const nodes = held.map((item, i) => tableNode(item.el, { sec, wrap: i === 0 ? wrap : null, joinPrev: i > 0 }, store, ctx));
      store.get(wrap).tables = nodes.map((node) => node.attrs.orig);
      const paraPr = ctx.header?.paraPr(p.attrs.paraPrIDRef ?? 0);
      const lines = linesegs(p);
      // 글 줄 높이 (문단 기준으로 놓인 표의 세로 자리는 문단 맨 위부터라 글 줄만큼 덜 내린다)
      const textHeight = lines.length ? Math.max(0, Number(lines.at(-1).attrs.vertpos) + Number(lines.at(-1).attrs.vertsize) + Number(lines.at(-1).attrs.spacing) - Number(lines[0].attrs.vertpos)) : 0;
      nodes.forEach((node, i) => {
        const place = tablePlacement(held[i].el, { paraPr, lineseg: lines.at(-1), first: false, last: i === nodes.length - 1 });
        if (!inlineTable(held[i].el)) place.top = Math.max(0, place.top - textHeight);
        placements.set(node, place);
      });
      blocks.push(addHint(para, pageHint(p, index)), ...nodes);
      return;
    }
    const items = paragraphItems(p);
    const first = items.findIndex((item) => item.type === "object" && item.el === tables[0]);
    const last = items.findIndex((item) => item.type === "object" && item.el === tables[tables.length - 1]);
    const wrap = store.put({
      attrs: { ...p.attrs },
      before: items.slice(0, first).map((item) => (item.el ? { ...item, el: cloneNode(item.el) } : { ...item })),
      after: items.slice(last + 1).map((item) => (item.el ? { ...item, el: cloneNode(item.el) } : { ...item })),
      tblCharPr: items[first].charPr,
      count: tables.length,
      el: cloneNode(p),
    });
    const nodes = tables.map((tbl, i) => tableNode(tbl, { sec, wrap: i === 0 ? wrap : null, joinPrev: i > 0 }, store, ctx));
    // 원래 문단을 그대로 다시 쓸 수 있는지 볼 때, 같은 표들이 같은 차례로 모였는지 견준다
    store.get(wrap).tables = nodes.map((node) => node.attrs.orig);
    const paraPr = ctx.header?.paraPr(p.attrs.paraPrIDRef ?? 0);
    const lines = linesegs(p);
    // 글자처럼 놓인 표 여럿이 한 줄에 들어가면 한글처럼 나란히 놓는다 (글자 사이처럼)
    const side =
      tables.length > 1 &&
      ctx.width > 0 &&
      tables.every(inlineTable) &&
      tables.reduce((sum, tbl) => sum + tableOuterWidth(tbl), Math.max(0, Number(paraPr?.left) || 0)) <= ctx.width;
    nodes.forEach((node, i) => {
      const place = tablePlacement(tables[i], { paraPr, lineseg: lines[Math.min(i, lines.length - 1)], first: true, last: true });
      if (side) {
        // 한 줄에 놓이므로 모두 문단 위·아래 간격과 줄 간격을 지니고, 둘째부터는 앞 표 바로 옆에 놓는다
        place.side = { first: i === 0 };
        if (i > 0) place.horizontal = [`margin-left:${pt(Math.max(0, Number(child(tables[i], "hp:outMargin")?.attrs.left) || 0))}`];
      } else Object.assign(place, tablePlacement(tables[i], { paraPr, lineseg: lines[Math.min(i, lines.length - 1)], first: i === 0, last: i === nodes.length - 1 }));
      placements.set(node, place);
    });
    addHint(nodes[0], pageHint(p, index));
    blocks.push(...nodes);
  });
  blocks.forEach((node, i) => {
    const place = placements.get(node);
    if (!place) return;
    // 위아래 블록의 여백은 겹치므로(margin collapse) 앞 표의 아래 여백을 더해 둔다. 나란히 놓인 표는 줄 안이라 겹치지 않는다
    const prev = placements.get(blocks[i - 1]);
    const before = place.side || prev?.side ? null : prev;
    const top = place.top + (before ? before.bottom : 0);
    // 한글은 칸의 마지막 줄 뒤에 줄 간격을 두지 않는다 (칸 끝의 글자처럼 놓인 표)
    const last = !ctx.top && (i === blocks.length - 1 || (place.side && placements.get(blocks[i + 1])?.side && blocks.slice(i + 1).every((item) => placements.get(item)?.side && !placements.get(item).side.first)));
    const bottom = last ? place.bottom - place.spacing : place.bottom;
    const hint = { style: [`margin-top:${top / 100}pt`, `margin-bottom:${bottom / 100}pt`, ...place.horizontal].join(";"), spaceBefore: (place.before + (before ? before.bottom : 0)) / 100 };
    if (place.side) Object.assign(hint, { side: place.side, class: "hwp-side" });
    addHint(node, hint);
  });
  return blocks;
};

/**
 * HWPX 문서 → 편집기 문서
 * @param {import("../../../hwpx/package.js").HwpxDocument} hdoc
 */
export const hwpxToDoc = (hdoc, store) => {
  const blocks = [];
  hdoc.sections.forEach((section, sec) => {
    const paragraphs = elements(section.xml.root, "hp:p");
    const firstItems = paragraphs[0] ? paragraphItems(paragraphs[0]) : [];
    store.sectionSettings[sec] = firstItems
      .filter((item) => item.type === "object" && (item.el.name === "hp:secPr" || (item.el.name === "hp:ctrl" && child(item.el, "hp:colPr"))))
      .map((item) => ({ ...item, el: cloneNode(item.el) }));
    const sectionBlocks = blocksFrom(paragraphs, sec, store, { header: hdoc.header, top: true, sectionStart: sec > 0, width: bodyWidth(pageOf(section.xml.root)) });
    blocks.push(...(sectionBlocks.length ? sectionBlocks : [emptyParagraph(sec)]));
  });
  return schema.nodes.doc.create(null, blocks.length ? blocks : [emptyParagraph()]);
};

// ── 편집기 → HWPX ─────────────────────────────────────────────────────

const DEFAULT_TAB = () => ({ name: "hp:tab", attrs: { width: "4000", leader: "0", type: "1" }, children: [] });

const paragraphElement = (node, store, { rebuild = false } = {}) => {
  const orig = store.get(node.attrs.orig);
  if (!rebuild && orig && orig.sig === signature(node) && !orig.attached) return cloneNode(orig.el);
  const items = [];
  let lastCp = null;
  node.forEach((inline) => {
    if (inline.isText) {
      const cp = cpOf(inline.marks) ?? lastCp ?? node.attrs.emptyCp;
      lastCp = cp;
      items.push({ type: "text", text: cleanXmlText(inline.text), charPr: String(cp) });
      return;
    }
    const cp = String(inline.attrs.cp ?? lastCp ?? node.attrs.emptyCp);
    if (inline.type.name === "br") items.push({ type: "inline", el: { name: "hp:lineBreak", attrs: {}, children: [] }, charPr: cp });
    else if (inline.type.name === "tab") items.push({ type: "inline", el: cloneNode(store.get(inline.attrs.xml) || DEFAULT_TAB()), charPr: cp });
    else if (inline.type.name === "object") {
      const el = store.get(inline.attrs.xml);
      if (!el) return;
      items.push({ type: inline.attrs.kind === "inline" ? "inline" : "object", el: cloneNode(el), charPr: cp });
    }
  });
  const extra = node.attrs.extra || {};
  const attrs = {};
  for (const key of PARA_ATTR_KEYS) {
    if (key === "paraPrIDRef") attrs[key] = String(node.attrs.paraPr);
    else if (key === "styleIDRef") attrs[key] = String(node.attrs.style);
    else if (key === "pageBreak") attrs[key] = node.attrs.pageBreak ? "1" : "0";
    else if (key === "columnBreak") attrs[key] = node.attrs.columnBreak ? "1" : "0";
    else attrs[key] = extra[key] ?? "0";
  }
  for (const key in extra) if (!(key in attrs)) attrs[key] = extra[key];
  // 원래 문단과 글자 수·모양이 같고 같은 너비 글자로만 바뀌었으면 한글이 계산한 줄 배치를 지킨다 (rebuildParagraph keepsLayout)
  return rebuildParagraph({ name: "hp:p", attrs, children: [] }, items, { emptyCharPr: String(node.attrs.emptyCp ?? "0"), layoutFrom: !orig?.attached && orig?.el ? orig.el : null });
};

const defaultTableTemplate = (node) => ({
  name: "hp:tbl",
  attrs: {
    id: String(1_000_000_000 + Math.floor(Math.random() * 900_000_000)),
    zOrder: "0",
    numberingType: "TABLE",
    textWrap: "TOP_AND_BOTTOM",
    textFlow: "BOTH_SIDES",
    lock: "0",
    dropcapstyle: "None",
    pageBreak: "CELL",
    repeatHeader: "1",
    rowCnt: "1",
    colCnt: "1",
    cellSpacing: "0",
    borderFillIDRef: String(node.attrs.borderFill ?? "1"),
    noAdjust: "0",
  },
  children: [
    { name: "hp:sz", attrs: { width: String(node.attrs.width ?? 41954), widthRelTo: "ABSOLUTE", height: "282", heightRelTo: "ABSOLUTE", protect: "0" }, children: [] },
    {
      name: "hp:pos",
      attrs: { treatAsChar: "0", affectLSpacing: "0", flowWithText: "1", allowOverlap: "0", holdAnchorAndSO: "0", vertRelTo: "PARA", horzRelTo: "PARA", vertAlign: "TOP", horzAlign: "LEFT", vertOffset: "0", horzOffset: "0" },
      children: [],
    },
    { name: "hp:outMargin", attrs: { left: "283", right: "283", top: "283", bottom: "283" }, children: [] },
    { name: "hp:inMargin", attrs: { left: "510", right: "510", top: "141", bottom: "141" }, children: [] },
  ],
});

const defaultCellTemplate = (borderFill) => ({
  name: "hp:tc",
  attrs: { name: "", header: "0", hasMargin: "0", protect: "0", editable: "0", dirty: "0", borderFillIDRef: String(borderFill ?? "1") },
  children: [
    {
      name: "hp:subList",
      attrs: { id: "", textDirection: "HORIZONTAL", lineWrap: "BREAK", vertAlign: "CENTER", linkListIDRef: "0", linkListNextIDRef: "0", textWidth: "0", textHeight: "0", hasTextRef: "0", hasNumRef: "0" },
      children: [],
    },
    { name: "hp:cellAddr", attrs: { colAddr: "0", rowAddr: "0" }, children: [] },
    { name: "hp:cellSpan", attrs: { colSpan: "1", rowSpan: "1" }, children: [] },
    { name: "hp:cellSz", attrs: { width: "0", height: "282" }, children: [] },
    { name: "hp:cellMargin", attrs: { left: "510", right: "510", top: "141", bottom: "141" }, children: [] },
  ],
});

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
        for (let c = col; c < col + colspan; c += 1) taken[r][c] = true;
      }
      cells.push({ cell, row: rowIndex, col });
      col += colspan;
      colCount = Math.max(colCount, col);
    });
    placed.push(cells);
  });
  return { placed, colCount, rowCount: tableNodeValue.childCount };
};

const tableElement = (node, store, used) => {
  const orig = store.get(node.attrs.orig);
  if (orig && orig.sig === signature(node)) return cloneNode(orig.el);
  const tbl = cloneNode(store.get(node.attrs.xml) || defaultTableTemplate(node));
  const { placed, colCount, rowCount } = placeCells(node);
  // 편집기에서 표 너비를 바꿨으면 (Ctrl+방향키·칸 넣기) 표 크기에도 적는다
  const sz = child(tbl, "hp:sz");
  if (sz && node.attrs.width && Number(sz.attrs.width) !== node.attrs.width) sz.attrs.width = String(Math.round(node.attrs.width));
  // 열 너비: 한 칸짜리 칸의 너비로 정하고, 모르는 열은 남은 너비를 나눈다
  const tableWidth = Number(child(tbl, "hp:sz")?.attrs.width) || node.attrs.width || 41954;
  // 칸 너비(cellSz)는 읽은 칸 수(colSpan)가 그대로일 때만 믿는다 (합치거나 나눈 칸은 열 너비로 다시 셈한다)
  const ownWidth = (cell) => {
    if (!cell.attrs.width) return null;
    const span = child(store.get(cell.attrs.xml), "hp:cellSpan");
    return Number(span?.attrs.colSpan ?? 1) === cell.attrs.colspan ? cell.attrs.width : null;
  };
  const columns = new Array(colCount).fill(null);
  for (const row of placed) for (const { cell, col } of row) if (cell.attrs.colspan === 1 && ownWidth(cell) && columns[col] === null) columns[col] = cell.attrs.width;
  // 여러 열에 걸친 칸이 모르는 열 하나만 덮으면 그 열 너비를 칸 너비에서 덜어 낸다 (합친 칸이 많은 서식)
  for (let changed = true; changed; ) {
    changed = false;
    for (const row of placed) {
      for (const { cell, col } of row) {
        const width = cell.attrs.colspan > 1 ? ownWidth(cell) : null;
        if (!width) continue;
        const range = columns.slice(col, col + cell.attrs.colspan);
        const missing = range.filter((value) => value === null).length;
        if (missing !== 1) continue;
        const rest = width - range.reduce((sum, value) => sum + (value || 0), 0);
        if (rest <= 0) continue;
        columns[col + range.indexOf(null)] = rest;
        changed = true;
      }
    }
  }
  const known = columns.reduce((sum, width) => sum + (width || 0), 0);
  const unknown = columns.filter((width) => width === null).length;
  const share = unknown ? Math.max(500, Math.floor((tableWidth - known) / unknown)) : 0;
  for (let i = 0; i < columns.length; i += 1) if (columns[i] === null) columns[i] = share;
  const defaultBorder = node.attrs.borderFill ?? tbl.attrs.borderFillIDRef;
  const trs = [];
  node.forEach((row, _offset, rowIndex) => {
    const tr = cloneNode(store.get(row.attrs.xml) || { name: "hp:tr", attrs: {}, children: [] });
    tr.children = [];
    for (const { cell, col } of placed[rowIndex]) {
      const tc = cloneNode(store.get(cell.attrs.xml) || defaultCellTemplate(cell.attrs.borderFill ?? defaultBorder));
      tc.attrs.borderFillIDRef = String(cell.attrs.borderFill ?? tc.attrs.borderFillIDRef ?? defaultBorder ?? "1");
      tc.attrs.header = cell.attrs.header ? "1" : "0";
      const span = cell.attrs.colspan;
      const width = ownWidth(cell) ?? columns.slice(col, col + span).reduce((sum, value) => sum + value, 0);
      const paragraphs = [];
      collectParagraphs(cell, store, paragraphs, used);
      const setChild = (name, attrs) => {
        let found = child(tc, name);
        if (!found) {
          found = { name, attrs: {}, children: [] };
          tc.children.push(found);
        }
        Object.assign(found.attrs, attrs);
        return found;
      };
      const subList = setChild("hp:subList", { vertAlign: cell.attrs.vertAlign || "CENTER" });
      subList.children = paragraphs.length ? paragraphs : [paragraphElement(emptyParagraph(), store)];
      setChild("hp:cellAddr", { colAddr: String(col), rowAddr: String(rowIndex) });
      setChild("hp:cellSpan", { colSpan: String(cell.attrs.colspan), rowSpan: String(cell.attrs.rowspan) });
      setChild("hp:cellSz", { width: String(Math.round(width)), height: String(cell.attrs.height ?? 282) });
      if (!child(tc, "hp:cellMargin")) setChild("hp:cellMargin", { left: "510", right: "510", top: "141", bottom: "141" });
      // 편집기에서 칸 안 여백을 바꿨으면 칸 것으로 적는다 (한글 기본으로 돌린 것도 표 여백과 다르면 칸에 적는다)
      if (!samePadding(cell.attrs.padding, cellPadding(tbl, tc))) {
        const padding = cell.attrs.padding || { left: 510, right: 510, top: 141, bottom: 141 };
        setChild("hp:cellMargin", Object.fromEntries(["left", "right", "top", "bottom"].map((side) => [side, String(Math.round(padding[side]))])));
        tc.attrs.hasMargin = "1";
        for (const p of paragraphs) dropLayout(p);
      }
      // 한글의 칸 안 차례: subList, cellAddr, cellSpan, cellSz, cellMargin
      const order = ["hp:subList", "hp:cellAddr", "hp:cellSpan", "hp:cellSz", "hp:cellMargin"];
      tc.children.sort((a, b) => (order.indexOf(a.name) + 99) % 99 - (order.indexOf(b.name) + 99) % 99);
      tr.children.push(tc);
    }
    trs.push(tr);
  });
  tbl.attrs.rowCnt = String(rowCount);
  tbl.attrs.colCnt = String(colCount);
  tbl.children = [...tbl.children.filter((item) => item.name !== "hp:tr"), ...trs];
  return tbl;
};

/** 표를 품은 글 문단: 글도 표도 그대로면 원래 문단, 표만 바뀌었으면 표만 갈아 끼우고, 글이 바뀌었으면 글 뒤에 표를 둔다 */
const hostParagraph = (node, group, store, used, key) => {
  const orig = store.get(node.attrs.orig);
  const wrap = store.get(key);
  const sameOrder = group.length === wrap.tables.length && group.every((table, index) => table.attrs.orig === wrap.tables[index]);
  if (orig.sig === signature(node) && sameOrder) {
    const p = cloneNode(orig.el);
    if (group.every((table) => store.get(table.attrs.orig)?.sig === signature(table))) return p;
    let index = 0;
    for (const run of elements(p, "hp:run")) run.children = run.children.map((item) => (item.name === "hp:tbl" && index < group.length ? tableElement(group[index++], store, used) : item));
    dropLayout(p);
    return p;
  }
  const p = paragraphElement(node, store, { rebuild: true });
  const items = [...paragraphItems(p), ...group.map((table) => ({ type: "object", el: tableElement(table, store, used), charPr: wrap.tblCharPr }))];
  return rebuildParagraph(p, items, { emptyCharPr: String(node.attrs.emptyCp ?? "0") });
};

/** 블록 노드들(문서 맨 위 또는 칸 안) → hp:p 들 */
const collectParagraphs = (parent, store, out, used = new Set()) => {
  const nodes = [];
  parent.forEach((node) => nodes.push(node));
  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i];
    if (node.type.name === "paragraph") {
      const key = store.get(node.attrs.orig)?.attached;
      if (!key || used.has(key)) {
        out.push(paragraphElement(node, store));
        continue;
      }
      // 글 문단과 거기 딸린 표들 (바로 뒤에 같은 열쇠의 표, 이어서 joinPrev 표)
      const group = [];
      if (nodes[i + 1]?.type.name === "table" && nodes[i + 1].attrs.wrap === key) {
        group.push(nodes[(i += 1)]);
        while (nodes[i + 1]?.type.name === "table" && nodes[i + 1].attrs.joinPrev) group.push(nodes[(i += 1)]);
      }
      used.add(key);
      out.push(hostParagraph(node, group, store, used, key));
      continue;
    }
    if (node.type.name !== "table") continue;
    // 같은 문단에 든 표들 (뒤 표는 joinPrev)
    const group = [node];
    while (nodes[i + 1]?.type.name === "table" && nodes[i + 1].attrs.joinPrev) group.push(nodes[(i += 1)]);
    const wrap = store.get(node.attrs.wrap) || {
      attrs: { id: "0", paraPrIDRef: "0", styleIDRef: "0", pageBreak: "0", columnBreak: "0", merged: "0" },
      before: [],
      after: [],
      tblCharPr: "0",
      count: 0,
    };
    // 원래 문단 그대로: 같은 표들이 같은 차례로 모였고, 모두 고치지 않았고, 이 문단을 아직 쓰지 않았을 때만 (복사해 붙인 표가 원래 문단을 또 쓰지 않게)
    const unchanged =
      wrap.el &&
      !used.has(node.attrs.wrap) &&
      wrap.tables?.length === group.length &&
      group.every((table, index) => table.attrs.orig === wrap.tables[index] && store.get(table.attrs.orig)?.sig === signature(table));
    if (unchanged) {
      used.add(node.attrs.wrap);
      out.push(cloneNode(wrap.el));
      continue;
    }
    // 같은 표들이 같은 차례로 모였으면 원래 문단에서 표만 갈아 끼운다 (토막·개체·글자 모양을 그대로 두고, 표 높이가 바뀌었을 수 있어 줄 배치만 뺀다)
    const sameTables = wrap.el && !used.has(node.attrs.wrap) && wrap.tables?.length === group.length && group.every((table, index) => table.attrs.orig === wrap.tables[index]);
    if (sameTables) {
      used.add(node.attrs.wrap);
      const p = cloneNode(wrap.el);
      let index = 0;
      for (const run of elements(p, "hp:run")) {
        run.children = run.children.map((item) => (item.name === "hp:tbl" && index < group.length ? tableElement(group[index++], store, used) : item));
      }
      if (index === group.length) {
        dropLayout(p);
        out.push(p);
        continue;
      }
    }
    const items = [
      ...wrap.before.map((item) => (item.el ? { ...item, el: cloneNode(item.el) } : { ...item })),
      ...group.map((table) => ({ type: "object", el: tableElement(table, store, used), charPr: wrap.tblCharPr })),
      ...wrap.after.map((item) => (item.el ? { ...item, el: cloneNode(item.el) } : { ...item })),
    ];
    out.push(rebuildParagraph({ name: "hp:p", attrs: { ...wrap.attrs }, children: [] }, items, { emptyCharPr: wrap.tblCharPr }));
  }
};

/**
 * 편집기 문서를 HWPX 문서의 본문(sections)에 다시 쓴다. header·그림 등 나머지는 그대로다.
 */
/** 용지 설정(secPr)과 단 설정(colPr)은 구역 첫 문단에 하나만. 다른 문단에 들어갔으면(맨 앞에서 Enter, 표 복사 등) 첫 문단으로 옮긴다 */
const isSetting = (item) => item.type === "object" && (item.el.name === "hp:secPr" || (item.el.name === "hp:ctrl" && child(item.el, "hp:colPr")));
const normalizeSectionSettings = (out, saved) => {
  let moved = null;
  for (let i = 1; i < out.length; i += 1) {
    if (!findAll(out[i], "hp:secPr").length && !out[i].children.some((run) => run.name === "hp:run" && run.children.some((item) => item.name === "hp:ctrl" && child(item, "hp:colPr")))) continue;
    const items = paragraphItems(out[i]);
    const settings = items.filter(isSetting);
    if (!settings.length) continue;
    moved ||= settings;
    rebuildParagraph(out[i], items.filter((item) => !isSetting(item)));
  }
  const firstItems = paragraphItems(out[0]);
  const firstSettings = firstItems.filter(isSetting);
  const wanted = firstSettings.length ? firstSettings : moved || saved.map((item) => ({ ...item, el: cloneNode(item.el) }));
  if (!wanted.length) return;
  // 첫 문단이 이미 설정을 맨 앞에 가지고 있으면 그대로 둔다 (원래 XML 그대로 쓴 문단)
  const settingsFirst = firstSettings.length && firstItems.slice(0, firstSettings.length).every(isSetting);
  if (settingsFirst) return;
  rebuildParagraph(out[0], [...wanted, ...firstItems.filter((item) => !isSetting(item))]);
};

export const docToHwpx = (pmDoc, hdoc, store) => {
  const used = new Set();
  const groups = hdoc.sections.map(() => []);
  pmDoc.forEach((node) => {
    const sec = Math.min(groups.length - 1, Math.max(0, Number(node.attrs.sec) || 0));
    groups[sec].push(node);
  });
  hdoc.sections.forEach((section, sec) => {
    const out = [];
    collectParagraphs({ forEach: (fn) => groups[sec].forEach(fn) }, store, out, used);
    if (!out.length) out.push(paragraphElement(emptyParagraph(sec), store));
    normalizeSectionSettings(out, store.sectionSettings[sec] || []);
    const root = section.xml.root;
    root.children = [...root.children.filter((item) => typeof item !== "string" && item.name !== "hp:p"), ...out];
  });
  return hdoc;
};
