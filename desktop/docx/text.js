// 문단(w:p) 안의 글을 다룬다 (hwpx/text.js와 같은 짜임).
//
// 문단은 글자 모양이 같은 토막(w:r)들과, 토막을 감싸는 것(링크 w:hyperlink, 콘텐츠 컨트롤 w:sdt, 추적한 삽입 w:ins …),
// 문단에 바로 놓이는 표시(책갈피·메모 범위·맞춤법 표시 …)로 되어 있다. 여기서는 문단을 "항목" 줄로 편다:
//   { type: "text", text, charPr, wraps }      글
//   { type: "inline", el, charPr, wraps }      글 안의 요소 (탭, 줄 바꿈, 줄 안 붙임표 …)
//   { type: "object", el, charPr, wraps }      토막 안 개체(그림·필드 표시·쪽 나누기 …) 또는 문단에 놓인 표시(책갈피 …)
// charPr는 styles.js가 매긴 글자 모양 번호, wraps는 감싸는 것들의 틀(바깥부터)이다. 같은 감싸개에서 나온 항목은 같은 틀을 가리킨다.
// 고칠 때는 항목 줄을 고친 뒤 rebuildParagraph로 토막과 감싸개를 다시 만든다.
import { child, cloneNode, elements, isEl } from "../common/xml.js";
import { bulletText } from "./numbering.js";

// 감싸개: 이름 → 감싸개 자신의 설정 요소(내용이 아닌 것)
const WRAPPERS = {
  "w:hyperlink": [],
  "w:ins": [],
  "w:moveTo": [],
  "w:smartTag": ["w:smartTagPr"],
  "w:customXml": ["w:customXmlPr"],
  "w:fldSimple": ["w:fldData"],
  "w:dir": [],
  "w:bdo": [],
  "w:sdt": ["w:sdtPr", "w:sdtEndPr"],
};
export const isWrapper = (el) => Object.hasOwn(WRAPPERS, el.name);

/** 감싸개의 내용 요소들 */
const wrapperContent = (el) => (el.name === "w:sdt" ? child(el, "w:sdtContent")?.children || [] : el.children.filter((item) => typeof item === "string" || !WRAPPERS[el.name].includes(item.name)));

// 토막 안에 들어가는 요소 (그 밖의 것은 문단에 바로 놓인다)
const RUN_LEVEL = new Set([
  "w:t",
  "w:delText",
  "w:tab",
  "w:ptab",
  "w:br",
  "w:cr",
  "w:noBreakHyphen",
  "w:softHyphen",
  "w:sym",
  "w:drawing",
  "w:pict",
  "w:object",
  "w:fldChar",
  "w:instrText",
  "w:delInstrText",
  "w:lastRenderedPageBreak",
  "w:footnoteReference",
  "w:endnoteReference",
  "w:commentReference",
  "w:annotationRef",
  "w:footnoteRef",
  "w:endnoteRef",
  "w:separator",
  "w:continuationSeparator",
  "w:pgNum",
  "w:dayShort",
  "w:dayLong",
  "w:monthShort",
  "w:monthLong",
  "w:yearShort",
  "w:yearLong",
  "w:ruby",
  "w:contentPart",
  "mc:AlternateContent",
]);
export const isRunLevel = (el) => RUN_LEVEL.has(el.name);

/** 글 안의 요소가 글로 무엇인지 (읽기·찾기용) */
export const inlineText = (el) => {
  switch (el.name) {
    case "w:tab":
    case "w:ptab":
      return "\t";
    case "w:br":
    case "w:cr":
      return "\n";
    case "w:noBreakHyphen":
      return "-";
    case "w:sym":
      return symbolText(el);
    default:
      return "";
  }
};
const symbolText = (el) => {
  const code = parseInt(el.attrs["w:char"] || "", 16);
  return Number.isFinite(code) ? bulletText(String.fromCodePoint(code), el.attrs["w:font"] || "") : "";
};
const INLINE = new Set(["w:tab", "w:ptab", "w:cr", "w:noBreakHyphen", "w:softHyphen", "w:sym"]);
/** 줄 바꿈 w:br (쪽·단 나누기는 개체) */
const isLineBreak = (el) => el.name === "w:br" && !["page", "column"].includes(el.attrs["w:type"]);

const textOf = (el) => el.children.filter((item) => typeof item === "string").join("");

/** 지운 글 (w:del, w:moveFrom 안의 w:delText) */
export const deletedText = (el) => {
  const out = [];
  const visit = (node) => {
    for (const item of node.children || []) {
      if (!isEl(item)) continue;
      if (item.name === "w:delText" || item.name === "w:t") out.push(textOf(item));
      else visit(item);
    }
  };
  visit(el);
  return out.join("");
};

/** 개체 종류와 화면 이름 (편집기·AI 읽기) */
export const objectKind = (el) => {
  switch (el.name) {
    case "w:drawing":
      return findIn(el, "pic:pic") ? { kind: "pic", label: "" } : { kind: "shape", label: "[그리기 개체]" };
    case "mc:AlternateContent":
      return { kind: "shape", label: "[그리기 개체]" };
    case "w:pict":
      return { kind: "shape", label: "[그리기 개체]" };
    case "w:object":
      return { kind: "ole", label: "[OLE 개체]" };
    case "w:br":
      return el.attrs["w:type"] === "page" ? { kind: "pageBreak", label: "" } : { kind: "hidden", label: "" };
    case "w:footnoteReference":
    case "w:endnoteReference":
      return { kind: "note", label: el.attrs["w:id"] || "*" };
    case "w:commentReference":
      return { kind: "comment", label: "" };
    case "w:del":
    case "w:moveFrom":
      return { kind: "del", label: deletedText(el) };
    case "m:oMath":
    case "m:oMathPara":
      return { kind: "equation", label: "[수식]" };
    case "w:pgNum":
      return { kind: "auto", label: "#" };
    case "w:ruby": {
      const base = child(el, "w:rubyBase");
      return { kind: "inline", label: base ? contentText(base.children) : "" };
    }
    default:
      return { kind: /^(w:fldChar|w:instrText|w:delInstrText|w:lastRenderedPageBreak|w:bookmark|w:proofErr|w:comment|w:perm|w:\w+Range(Start|End)|w:annotationRef|w:footnoteRef|w:endnoteRef|w:separator|w:continuationSeparator|w:customXml\w*Range|w:softHyphen)/.test(el.name) ? "hidden" : "other", label: "" };
  }
};

const findIn = (node, name) => {
  if (!isEl(node)) return null;
  if (node.name === name) return node;
  for (const item of node.children) {
    const found = findIn(item, name);
    if (found) return found;
  }
  return null;
};

/** 문단의 맥락: { pStyle, tblStyle } (styles.js 번호 매기기에 쓴다) */
export const paragraphContext = (p, tblStyle = null) => ({ pStyle: child(child(p, "w:pPr"), "w:pStyle")?.attrs["w:val"] || null, tblStyle });

/** 감싸개 틀: 내용을 뺀 사본. 콘텐츠 컨트롤이 안내 글을 보이고 있으면 그 글을 기억해 두었다가, 글이 바뀌면 안내 표시를 끈다 */
const wrapperTemplate = (el) => {
  const copy = cloneNode(el);
  if (el.name === "w:sdt") {
    copy.children = copy.children.filter((item) => typeof item !== "string" && item.name !== "w:sdtContent");
    copy.children.push({ name: "w:sdtContent", attrs: {}, children: [] });
  } else copy.children = copy.children.filter((item) => typeof item !== "string" && WRAPPERS[el.name].includes(item.name));
  const showing = el.name === "w:sdt" && child(child(el, "w:sdtPr"), "w:showingPlcHdr");
  return { el: copy, kind: el.name.slice(el.name.indexOf(":") + 1), placeholder: showing ? contentText(wrapperContent(el)) : null };
};

/** 내용 요소들의 글 */
const contentText = (nodes) => {
  const out = [];
  const visit = (list) => {
    for (const item of list) {
      if (!isEl(item)) continue;
      if (item.name === "w:t") out.push(textOf(item));
      else if (item.name === "w:r") visit(item.children);
      else if (isWrapper(item)) visit(wrapperContent(item));
      else if (INLINE.has(item.name) || isLineBreak(item)) out.push(inlineText(item));
    }
  };
  visit(nodes);
  return out.join("");
};

/**
 * 문단을 항목 줄로 편다.
 * @param {{ header?, tblStyle?, templates?: Map }} options header가 없으면 charPr는 null (글만 읽을 때)
 */
export const paragraphItems = (p, { header = null, tblStyle = null, templates = new Map() } = {}) => {
  const ctx = header ? paragraphContext(p, tblStyle) : null;
  const items = [];
  let lastCharPr = null;
  const charOf = (rPr) => (header ? header.charId(ctx, rPr) : null);
  const templateOf = (el) => {
    if (!templates.has(el)) templates.set(el, wrapperTemplate(el));
    return templates.get(el);
  };
  const visit = (nodes, wraps) => {
    for (const node of nodes) {
      if (!isEl(node) || node.name === "w:pPr") continue;
      if (node.name === "w:r") {
        const charPr = charOf(child(node, "w:rPr"));
        lastCharPr = charPr;
        for (const item of node.children) {
          if (!isEl(item) || item.name === "w:rPr") continue;
          if (item.name === "w:t") {
            const text = textOf(item);
            if (text) items.push({ type: "text", text, charPr, wraps });
          } else if (INLINE.has(item.name) || isLineBreak(item)) items.push({ type: "inline", el: item, charPr, wraps });
          else items.push({ type: "object", el: item, charPr, wraps });
        }
        continue;
      }
      if (isWrapper(node)) {
        visit(wrapperContent(node), [...wraps, templateOf(node)]);
        continue;
      }
      // 문단에 바로 놓인 것 (책갈피, 지운 글, 수식 …): 앞 글의 모양을 붙여 둔다
      items.push({ type: "object", el: node, charPr: lastCharPr ?? charOf(null), wraps });
    }
  };
  visit(p.children, []);
  return items;
};

/** 문단 기호의 글자 모양 번호 (빈 문단의 글자 모양) */
export const markCharPr = (p, header, tblStyle = null) => header.charId(paragraphContext(p, tblStyle), child(child(p, "w:pPr"), "w:rPr"));

/** 처음 글이 쓰는 글자 모양 (글이 없으면 문단 기호 모양) */
export const firstTextCharPr = (items, fallback) => items.find((item) => item.type === "text")?.charPr ?? fallback;

const needsPreserve = (text) => /^\s|\s$|\s{2}/.test(text);

/** 토막 하나 (글자 모양 번호의 직접 모양) */
const newRun = (header, charPr) => {
  const rPr = header && charPr !== null && charPr !== undefined ? header.runProps(charPr) : null;
  return { name: "w:r", attrs: {}, children: rPr ? [rPr] : [] };
};

const appendText = (run, text) => {
  const last = run.children[run.children.length - 1];
  if (last?.name === "w:t") {
    const merged = textOf(last) + text;
    last.children = [merged];
    if (needsPreserve(merged)) last.attrs["xml:space"] = "preserve";
    return;
  }
  run.children.push({ name: "w:t", attrs: needsPreserve(text) ? { "xml:space": "preserve" } : {}, children: [text] });
};

/**
 * 항목 줄 → 문단 내용(토막·감싸개). w:pPr는 그대로 둔다.
 * @param {{ header }} options header: 글자 모양 번호 → w:rPr
 */
export const rebuildParagraph = (p, items, { header }) => {
  const pPr = child(p, "w:pPr");
  p.children = [...(pPr ? [pPr] : []), ...buildContent(items, header)];
  return p;
};

const buildContent = (items, header) => {
  const out = [];
  const open = []; // [{ template, el, list }]
  const sdts = []; // 안내 글을 보이던 콘텐츠 컨트롤: [{ template, el }]
  let run = null;
  let runCharPr = null;
  const list = () => (open.length ? open[open.length - 1].list : out);
  const sync = (wraps = []) => {
    let common = 0;
    while (common < open.length && common < wraps.length && open[common].template === wraps[common]) common += 1;
    if (common < open.length) {
      open.length = common;
      run = null;
    }
    for (let index = common; index < wraps.length; index += 1) {
      const template = wraps[index];
      const el = cloneNode(template.el);
      const inner = el.name === "w:sdt" ? child(el, "w:sdtContent").children : el.children;
      list().push(el);
      open.push({ template, el, list: inner });
      if (template.placeholder !== null && template.placeholder !== undefined) sdts.push({ template, el });
      run = null;
    }
  };
  for (const item of items) {
    sync(item.wraps);
    if (item.type === "object" && !isRunLevel(item.el)) {
      list().push(item.el);
      run = null;
      continue;
    }
    const target = list();
    if (!run || runCharPr !== String(item.charPr) || target[target.length - 1] !== run) {
      run = newRun(header, item.charPr);
      runCharPr = String(item.charPr);
      target.push(run);
    }
    if (item.type === "text") appendText(run, item.text);
    else run.children.push(item.el);
  }
  // 콘텐츠 컨트롤의 글이 안내 글과 달라졌으면 "안내 글 보이는 중" 표시를 끈다 (Word가 사용자 글을 안내 글로 보지 않게)
  for (const { template, el } of sdts) {
    const text = contentText(child(el, "w:sdtContent").children);
    if (text !== template.placeholder) {
      const sdtPr = child(el, "w:sdtPr");
      if (sdtPr) sdtPr.children = sdtPr.children.filter((item) => item.name !== "w:showingPlcHdr");
    }
  }
  return out;
};

/** 글 → 항목 (\n은 줄 바꿈, \t는 탭) */
export const textToItems = (text, charPr, wraps = []) => {
  const items = [];
  const parts = String(text).replace(/\r\n?/g, "\n").split(/(\n|\t)/);
  for (const part of parts) {
    if (!part) continue;
    if (part === "\n") items.push({ type: "inline", el: { name: "w:br", attrs: {}, children: [] }, charPr, wraps });
    else if (part === "\t") items.push({ type: "inline", el: { name: "w:tab", attrs: {}, children: [] }, charPr, wraps });
    else items.push({ type: "text", text: part, charPr, wraps });
  }
  return items;
};

/**
 * 새 문단.
 * @param {{ header, paraPr, charPr, items?, pageBreak? }} options paraPr·charPr: 번호 (charPr는 문단 기호 모양)
 */
export const makeParagraph = ({ header, paraPr, charPr, items = [], pageBreak = false }) => {
  const pPr = header.paragraphProps(paraPr, charPr);
  const p = { name: "w:p", attrs: {}, children: pPr ? [pPr] : [] };
  const all = pageBreak ? [{ type: "object", el: { name: "w:br", attrs: { "w:type": "page" }, children: [] }, charPr, wraps: [] }, ...items] : items;
  return rebuildParagraph(p, all, { header });
};

/** 문단에 보이는 글 (지운 글은 빼고) */
export const paragraphText = (p) =>
  paragraphItems(p)
    .map((item) => (item.type === "text" ? item.text : item.type === "inline" ? inlineText(item.el) : ""))
    .join("");

// ── 블록 ─────────────────────────────────────────────────────────────

/**
 * 블록(문단·표)들. 콘텐츠 컨트롤(w:sdt)·사용자 XML로 감싼 블록은 그 안을 편다.
 * @returns {Array<{ kind: "paragraph"|"table", el, parent }>} parent: 그 블록이 든 요소 (body, sdtContent, 칸)
 */
/**
 * 문단이 품은 글상자 내용(w:txbxContent)들. 같은 글상자가 mc:Fallback(옛 VML)에 한 번 더 들어 있으므로 그쪽은 건너뛴다
 * (Word는 mc:Choice 쪽을 읽는다). 글상자 속 글상자는 그 글상자의 문단이 따로 돈다.
 */
export const paragraphTextBoxes = (p) => {
  const found = [];
  const visit = (node) => {
    for (const item of node.children || []) {
      if (!isEl(item) || item.name === "mc:Fallback" || item.name === "w:p" || item.name === "w:tbl") continue;
      if (item.name === "w:txbxContent") {
        found.push(item);
        continue;
      }
      visit(item);
    }
  };
  visit(p);
  return found;
};

export const blockList = (container) => {
  const out = [];
  const visit = (node) => {
    for (const item of node?.children || []) {
      if (!isEl(item)) continue;
      if (item.name === "w:p") out.push({ kind: "paragraph", el: item, parent: node });
      else if (item.name === "w:tbl") out.push({ kind: "table", el: item, parent: node });
      else if (item.name === "w:sdt") visit(child(item, "w:sdtContent"));
      else if (item.name === "w:customXml") visit(item);
    }
  };
  visit(container);
  return out;
};

// ── 표 ───────────────────────────────────────────────────────────────

/** 행들 (콘텐츠 컨트롤로 감싼 행도) */
export const tableRows = (tbl) => blockLike(tbl, "w:tr");
/** 칸들 */
export const rowCells = (tr) => blockLike(tr, "w:tc");
const blockLike = (node, name) => {
  const out = [];
  const visit = (parent) => {
    for (const item of parent?.children || []) {
      if (!isEl(item)) continue;
      if (item.name === name) out.push(item);
      else if (item.name === "w:sdt") visit(child(item, "w:sdtContent"));
      else if (item.name === "w:customXml") visit(item);
    }
  };
  visit(node);
  return out;
};

const tcProp = (tc, name) => child(child(tc, "w:tcPr"), name);
const trProp = (tr, name) => child(child(tr, "w:trPr"), name);

/** 표 스타일 id */
export const tableStyleOf = (tbl) => child(child(tbl, "w:tblPr"), "w:tblStyle")?.attrs["w:val"] || null;

/** 표 격자 열 너비들 (twip) */
export const gridColumns = (tbl) => elements(child(tbl, "w:tblGrid"), "w:gridCol").map((col) => Number(col.attrs["w:w"]) || 0);

/**
 * 표의 칸 배치. 세로 합침(w:vMerge)은 시작 칸의 rowSpan으로 센다 (이어지는 칸은 cells에 없다).
 * @returns {{ rows: Array<{ tr, before, after, cells: Array<{ tc, row, col, rowSpan, colSpan, paragraphs }>, continued: Array<{ tc, col, colSpan, owner }> }>, rowCount, colCount }}
 */
export const tableGrid = (tbl) => {
  const active = new Map(); // 열 → 세로 합침을 시작한 칸
  const rows = tableRows(tbl).map((tr, rowIndex) => {
    const before = Number(trProp(tr, "w:gridBefore")?.attrs["w:val"]) || 0;
    const after = Number(trProp(tr, "w:gridAfter")?.attrs["w:val"]) || 0;
    let col = before;
    const cells = [];
    const continued = [];
    for (const tc of rowCells(tr)) {
      const colSpan = Math.max(1, Number(tcProp(tc, "w:gridSpan")?.attrs["w:val"]) || 1);
      const vMerge = tcProp(tc, "w:vMerge");
      const kind = vMerge ? (vMerge.attrs["w:val"] === "restart" ? "restart" : "continue") : null;
      const owner = active.get(col);
      if (kind === "continue" && owner && owner.colSpan === colSpan) {
        owner.rowSpan += 1;
        continued.push({ tc, col, colSpan, owner });
      } else {
        const cell = { tc, row: rowIndex, col, rowSpan: 1, colSpan, paragraphs: blockList(tc).filter((block) => block.kind === "paragraph").map((block) => block.el) };
        cells.push(cell);
        if (kind === "restart") active.set(col, cell);
        else active.delete(col);
      }
      col += colSpan;
    }
    return { tr, before, after, cells, continued, width: col + after };
  });
  const colCount = Math.max(gridColumns(tbl).length, ...rows.map((row) => row.width), 0);
  return { rows, rowCount: rows.length, colCount };
};

/** 칸 (row, col 은 0부터, 합친 칸이면 그 칸을 덮는 칸) */
export const cellAt = (tbl, row, col) => {
  for (const { cells } of tableGrid(tbl).rows) {
    for (const cell of cells) {
      if (row >= cell.row && row < cell.row + cell.rowSpan && col >= cell.col && col < cell.col + cell.colSpan) return cell;
    }
  }
  return null;
};

/** 칸의 글 (문단마다 줄 바꿈, 안쪽 표는 칸 사이 " | ") */
export const cellText = (tc) =>
  blockList(tc)
    .map((block) => (block.kind === "paragraph" ? paragraphText(block.el) : tableGrid(block.el).rows.map((row) => row.cells.map((cell) => cellText(cell.tc)).join(" | ")).join("\n")))
    .join("\n");

/** 본문 모든 글 (미리 보기·글자 수). 문단 하나가 한 줄 */
export const bodyText = (body) => {
  const lines = [];
  const visit = (container) => {
    for (const block of blockList(container)) {
      if (block.kind === "paragraph") lines.push(paragraphText(block.el));
      else for (const row of tableGrid(block.el).rows) for (const cell of row.cells) visit(cell.tc);
    }
  };
  visit(body);
  return lines.join("\n");
};
