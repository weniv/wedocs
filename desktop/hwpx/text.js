// 문단(hp:p) 안의 글을 다룬다.
//
// 문단은 글자 모양이 같은 토막(hp:run)들로 되어 있고, 토막 안에는 글(hp:t)과 개체(표·그림·구역 설정·필드 등)가 섞여 있다.
// 여기서는 문단을 "항목" 줄로 편다:
//   { type: "text", text, charPr }         글
//   { type: "inline", el, charPr }         글 안의 요소 (탭 hp:tab, 줄 바꿈 hp:lineBreak, 형광펜 시작·끝 등)
//   { type: "object", el, charPr }         토막 안의 개체 (hp:secPr, hp:ctrl, hp:tbl, hp:pic …)
// 고칠 때는 항목 줄을 고친 뒤 rebuildParagraph로 다시 토막을 만든다. 한글이 미리 계산해 둔 줄 배치(hp:linesegarray)는
// 글이 바뀌면 맞지 않으므로 빼고, 한글이 열 때 다시 계산하게 둔다. 다만 글자 수·글자 모양이 그대로이고 바뀐 글자가 같은 너비 무리
// (숫자↔숫자, 한글↔한글, 한자↔한자)면 줄 나눔이 그대로이므로 지킨다 (날짜·이름 고치기에 쪽 배치가 흔들리지 않게).
import { child, cloneNode, elements, isEl } from "../common/xml.js";

export const P = "hp:p";

/** 글 안의 요소가 글로 무엇인지 (읽기·찾기용) */
const INLINE_TEXT = {
  "hp:tab": "\t",
  "hp:lineBreak": "\n",
  "hp:nbSpace": " ",
  "hp:fwSpace": "　",
  "hp:hyphen": "-",
};
export const inlineText = (el) => INLINE_TEXT[el.name] ?? "";

/** 문단을 항목 줄로 편다 */
export const paragraphItems = (p) => {
  const items = [];
  for (const run of elements(p, "hp:run")) {
    const charPr = run.attrs.charPrIDRef ?? "0";
    for (const item of run.children) {
      if (typeof item === "string") continue; // 토막 사이 공백
      if (item.name === "hp:t") {
        for (const piece of item.children) {
          if (typeof piece === "string") {
            if (piece) items.push({ type: "text", text: piece, charPr });
          } else if (piece.name) items.push({ type: "inline", el: piece, charPr });
        }
      } else if (item.name) items.push({ type: "object", el: item, charPr });
    }
  }
  return items;
};

// 줄 배치에 자리를 차지하는 개체 (이것이 든 문단은 개체 크기가 바뀌었을 수 있어 줄 배치를 지키지 않는다)
const LAYOUT_OBJECTS = new Set(["hp:tbl", "hp:pic", "hp:container", "hp:rect", "hp:ellipse", "hp:line", "hp:arc", "hp:polygon", "hp:curve", "hp:connectLine", "hp:equation", "hp:ole", "hp:textart", "hp:video", "hp:chart"]);
const widthClass = (ch) => (/[0-9]/.test(ch) ? "digit" : /[가-힣]/.test(ch) ? "hangul" : /[\u3400-\u9fff\uf900-\ufaff]/.test(ch) ? "han" : null);
const layoutUnits = (items) =>
  items.flatMap((item) => (item.type === "text" ? [...item.text].map((ch) => ({ ch, cp: String(item.charPr) })) : [{ name: item.el?.name || "?", cp: String(item.charPr) }]));

/**
 * 고치기 전후 항목 줄이 같은 줄 배치를 쓸 수 있나: 글자 수·글자 모양·글 안 요소가 그대로이고,
 * 바뀐 글자는 같은 너비 무리(숫자↔숫자, 한글↔한글, 한자↔한자)여야 한다. 표·그림 같은 개체가 든 문단은 아니다.
 */
export const keepsLayout = (before, after) => {
  const a = layoutUnits(before);
  const b = layoutUnits(after);
  if (!a.length || a.length !== b.length) return false;
  return a.every((x, i) => {
    const y = b[i];
    if (x.cp !== y.cp) return false;
    if (x.name || y.name) return x.name === y.name && !LAYOUT_OBJECTS.has(x.name);
    return x.ch === y.ch || (widthClass(x.ch) !== null && widthClass(x.ch) === widthClass(y.ch));
  });
};

/** 문단의 마지막 글자 모양 (빈 문단에 글을 넣을 때 쓴다) */
export const lastCharPr = (p) => {
  const runs = elements(p, "hp:run");
  return runs.length ? runs[runs.length - 1].attrs.charPrIDRef ?? "0" : "0";
};

/** 처음 글이 쓰는 글자 모양 (글이 없으면 마지막 토막) */
export const firstTextCharPr = (p) => paragraphItems(p).find((item) => item.type === "text")?.charPr ?? lastCharPr(p);

/**
 * 항목 줄로 문단의 토막을 다시 만든다. emptyCharPr: 항목이 없을 때 남길 빈 토막의 글자 모양.
 * 줄 배치는 keepLayout이면 그대로, 아니면 keepsLayout으로 견줘 같은 줄 나눔일 때만 지킨다.
 * layoutFrom: 새로 만든 빈 문단(p)일 때 견줄 원래 문단 (편집기가 문단을 다시 만들 때)
 */
export const rebuildParagraph = (p, items, { emptyCharPr = lastCharPr(p), keepLayout = false, layoutFrom = null } = {}) => {
  const source = layoutFrom || p;
  const seg = child(source, "hp:linesegarray");
  const sameLayout =
    !keepLayout &&
    !!seg &&
    (!layoutFrom || (p.attrs.paraPrIDRef === layoutFrom.attrs.paraPrIDRef && p.attrs.styleIDRef === layoutFrom.attrs.styleIDRef)) &&
    keepsLayout(paragraphItems(source), items);
  const runs = [];
  let run = null;
  let t = null;
  for (const item of items) {
    if (!run || run.attrs.charPrIDRef !== String(item.charPr)) {
      run = { name: "hp:run", attrs: { charPrIDRef: String(item.charPr) }, children: [] };
      runs.push(run);
      t = null;
    }
    if (item.type === "object") {
      run.children.push(item.el);
      t = null;
      continue;
    }
    if (!t) {
      t = { name: "hp:t", attrs: {}, children: [] };
      run.children.push(t);
    }
    if (item.type === "text") {
      const last = t.children[t.children.length - 1];
      if (typeof last === "string") t.children[t.children.length - 1] = last + item.text;
      else t.children.push(item.text);
    } else t.children.push(item.el);
  }
  if (!runs.length) runs.push({ name: "hp:run", attrs: { charPrIDRef: String(emptyCharPr) }, children: [{ name: "hp:t", attrs: {}, children: [] }] });
  // 개체만 있고 글이 없는 토막 뒤에는 한글처럼 빈 글을 둔다 (표·그림 문단)
  const lastRun = runs[runs.length - 1];
  if (!lastRun.children.some((item) => item.name === "hp:t") && lastRun.children.some((item) => ["hp:tbl", "hp:pic", "hp:container", "hp:rect", "hp:ellipse", "hp:line", "hp:equation", "hp:ole"].includes(item.name))) {
    lastRun.children.push({ name: "hp:t", attrs: {}, children: [] });
  }
  const others = p.children.filter((item) => typeof item !== "string" && item.name !== "hp:run" && (keepLayout || sameLayout || item.name !== "hp:linesegarray"));
  if (sameLayout && layoutFrom && !others.includes(seg)) others.push(cloneNode(seg));
  p.children = [...runs, ...others];
  return p;
};

/** 문단의 줄 배치 정보를 뺀다 (글이 바뀐 문단) */
export const dropLayout = (p) => {
  p.children = p.children.filter((item) => item.name !== "hp:linesegarray");
};

/** 글 → 항목 (\n은 줄 바꿈, \t는 탭) */
export const textToItems = (text, charPr) => {
  const items = [];
  const parts = String(text).replace(/\r\n?/g, "\n").split(/(\n|\t)/);
  for (const part of parts) {
    if (!part) continue;
    if (part === "\n") items.push({ type: "inline", el: { name: "hp:lineBreak", attrs: {}, children: [] }, charPr });
    else if (part === "\t") items.push({ type: "inline", el: { name: "hp:tab", attrs: { width: "4000", leader: "0", type: "1" }, children: [] }, charPr });
    else items.push({ type: "text", text: part, charPr });
  }
  return items;
};

/** 새 문단 */
export const makeParagraph = ({ paraPr = "0", style = "0", pageBreak = false, items = [], charPr = "0" } = {}) =>
  rebuildParagraph(
    { name: P, attrs: { id: "0", paraPrIDRef: String(paraPr), styleIDRef: String(style), pageBreak: pageBreak ? "1" : "0", columnBreak: "0", merged: "0" }, children: [] },
    items,
    { emptyCharPr: charPr }
  );

/** 문단에 보이는 글 (표 안의 글은 넣지 않는다) */
export const paragraphText = (p) =>
  paragraphItems(p)
    .map((item) => (item.type === "text" ? item.text : item.type === "inline" ? inlineText(item.el) : ""))
    .join("");

/** 문단이 품은 표들 */
export const paragraphTables = (p) => paragraphItems(p).filter((item) => item.type === "object" && item.el.name === "hp:tbl").map((item) => item.el);

/**
 * 문단이 품은 글상자(도형 안 글, hp:drawText)의 글 목록(hp:subList)들. 표 안은 표 칸이 따로 돌므로 내려가지 않는다.
 * 묶음 개체(hp:container) 속 글상자도 찾는다.
 */
export const paragraphTextBoxes = (p) => {
  const found = [];
  const visit = (el) => {
    for (const item of el.children || []) {
      if (!isEl(item) || item.name === "hp:tbl" || item.name === P) continue;
      if (item.name === "hp:drawText") {
        const subList = child(item, "hp:subList");
        if (subList) found.push(subList);
        continue;
      }
      visit(item);
    }
  };
  for (const item of paragraphItems(p)) if (item.type === "object" && item.el.name !== "hp:tbl") visit({ children: [item.el] });
  return found;
};

/** 보이지 않는 조각 (구역 설정·단 설정 등). 글이 없고 이것만 있으면 빈 문단으로 본다 */
const INVISIBLE_OBJECTS = new Set(["hp:secPr", "hp:ctrl"]);

/** hp:ctrl 중에 화면에 무엇이 보이는 것 (각주·미주 번호, 쪽 번호 등) */
const VISIBLE_CTRL = new Set(["hp:footNote", "hp:endNote", "hp:autoNum", "hp:pageNum", "hp:newNum"]);
export const hasVisibleCtrl = (el) => el.name === "hp:ctrl" && el.children.some((item) => VISIBLE_CTRL.has(item.name));
/** 화면에 보이지 않는 개체인지 (구역 설정, 단 설정, 필드 시작·끝, 책갈피 …) */
export const isInvisibleObject = (el) => INVISIBLE_OBJECTS.has(el.name) && !hasVisibleCtrl(el);

/**
 * 문단이 표만 품은 "표 문단"인지. 맞으면 품은 표들을 돌려준다.
 * 글(공백 아닌 글자)이나 그림 같은 다른 개체가 있으면 보통 문단이다.
 */
export const tableOnlyTables = (p) => {
  const items = paragraphItems(p);
  const tables = [];
  for (const item of items) {
    if (item.type === "object") {
      if (item.el.name === "hp:tbl") tables.push(item.el);
      else if (!INVISIBLE_OBJECTS.has(item.el.name) || hasVisibleCtrl(item.el)) return null;
    } else if (item.type === "text") {
      if (item.text.trim()) return null;
    } else if (item.el.name !== "hp:lineBreak") return null;
  }
  return tables.length ? tables : null;
};

// ── 표 ───────────────────────────────────────────────────────────────

/**
 * 표의 칸 배치. 칸(hp:tc)의 cellAddr·cellSpan을 읽는다.
 * @returns {{ rows: Array<{ tr, cells: Array<{ tc, row, col, rowSpan, colSpan, paragraphs }> }>, rowCount, colCount }}
 */
export const tableGrid = (tbl) => {
  const rows = elements(tbl, "hp:tr").map((tr, rowIndex) => ({
    tr,
    cells: elements(tr, "hp:tc").map((tc) => {
      const addr = child(tc, "hp:cellAddr");
      const span = child(tc, "hp:cellSpan");
      return {
        tc,
        row: Number(addr?.attrs.rowAddr ?? rowIndex),
        col: Number(addr?.attrs.colAddr ?? 0),
        rowSpan: Math.max(1, Number(span?.attrs.rowSpan ?? 1)),
        colSpan: Math.max(1, Number(span?.attrs.colSpan ?? 1)),
        paragraphs: cellParagraphs(tc),
      };
    }),
  }));
  const rowCount = Math.max(Number(tbl.attrs.rowCnt) || 0, rows.length);
  const colCount = Math.max(Number(tbl.attrs.colCnt) || 0, ...rows.flatMap((row) => row.cells.map((cell) => cell.col + cell.colSpan)), 0);
  return { rows, rowCount, colCount };
};

export const cellSubList = (tc) => child(tc, "hp:subList");
export const cellParagraphs = (tc) => elements(cellSubList(tc), "hp:p");

/** 칸 (row, col 은 0부터, 합친 칸이면 그 칸을 덮는 칸) */
export const cellAt = (tbl, row, col) => {
  const { rows } = tableGrid(tbl);
  for (const { cells } of rows) {
    for (const cell of cells) {
      if (row >= cell.row && row < cell.row + cell.rowSpan && col >= cell.col && col < cell.col + cell.colSpan) return cell;
    }
  }
  return null;
};

/** 칸의 글 (문단마다 줄 바꿈) */
export const cellText = (tc) => cellParagraphs(tc).map((p) => blockLikeText(p)).join("\n");

/** 문단 글 + 품은 표의 글 (칸 사이는 " | ") */
export const blockLikeText = (p) => {
  const tables = paragraphTables(p);
  const text = paragraphText(p);
  if (!tables.length) return text;
  return [text, ...tables.map((tbl) => tableGrid(tbl).rows.map((row) => row.cells.map((cell) => cellText(cell.tc)).join(" | ")).join("\n"))].filter(Boolean).join("\n");
};

/** 나무 아래 모든 글 (미리 보기 글용). 문단 하나가 한 줄 */
export const plainText = (root) => {
  const lines = [];
  const visit = (node) => {
    for (const item of node.children || []) {
      if (!isEl(item)) continue;
      if (item.name === P) {
        const text = paragraphText(item);
        if (text) lines.push(text);
        for (const nested of item.children) if (isEl(nested)) visitObjects(nested);
      } else visit(item);
    }
  };
  // 문단 안 개체(표·글상자)의 글
  const visitObjects = (node) => {
    for (const item of node.children || []) {
      if (!isEl(item)) continue;
      if (item.name === "hp:subList") visit(item);
      else visitObjects(item);
    }
  };
  visit(root);
  return lines.join("\n");
};
