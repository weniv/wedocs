// Word 문서의 가로 자리: 첫 구역과 용지·여백이 다른 구역(가로 쪽 등)의 글 폭과, 표가 놓이는 자리(가운데·오른쪽·왼쪽 들여쓰기).
// 편집기는 첫 구역의 용지 너비로 그리므로, 다른 구역의 문단·표는 좌우 여백으로 그 구역의 글 폭을 만든다 (문서는 바꾸지 않는다).
// 표의 자리는 Word로 재었다 (2026-12-25, Word 16.0):
//   - 호환 모드 15: 표의 왼쪽 테두리가 들여쓰기(w:tblInd) 자리에 온다. 14 이하: 첫 칸의 글이 그 자리에 와서 테두리는 칸 여백만큼 밖으로 나간다.
//   - 가운데·오른쪽 맞춤이면 들여쓰기를 쓰지 않는다. 본문보다 넓은 표도 가운데면 양쪽으로 똑같이 넘친다.
import { Plugin, PluginKey } from "prosemirror-state";
import { Decoration, DecorationSet } from "prosemirror-view";
import { child } from "../../../common/xml.js";
import { parseMargins, TWIP } from "../../../docx/styles.js";

const pt = (value) => `${Math.round(value) / 100}pt`;
const ALIGN = { center: "center", right: "right", end: "right" };

/**
 * 표가 놓이는 자리. w:tblPr은 표에 적은 것, 없는 것은 표 스타일의 것을 따른다.
 * @returns {{ align: "left" | "center" | "right", indent: number }} indent: 왼쪽·오른쪽 끝에서 안쪽으로 (HWPUNIT, 음수는 밖으로)
 */
export const tablePlace = (header, tblPr) => {
  const styleId = child(tblPr, "w:tblStyle")?.attrs["w:val"] || null, base = header.tableStylePlace(styleId);
  const margins = { left: 108, right: 108, ...header.tableStyleCellMargins(styleId), ...parseMargins(child(tblPr, "w:tblCellMar")) };
  const float = child(tblPr, "w:tblpPr")?.attrs;
  const align = ALIGN[float ? float["w:tblpXSpec"] : child(tblPr, "w:jc")?.attrs["w:val"] ?? base.align] || "left";
  const outside = (side) => (header.oldLayout ? -margins[side] : 0);
  if (align !== "left") return { align, indent: align === "right" ? outside("right") * TWIP : 0 };
  const own = child(tblPr, "w:tblInd"), indent = own && (own.attrs["w:type"] || "dxa") === "dxa" ? Number(own.attrs["w:w"]) || 0 : base.indent;
  if (float) return { align, indent: ((Number(float["w:tblpX"]) || 0) + outside("left")) * TWIP };
  return { align, indent: indent === null ? 0 : (indent + outside("left")) * TWIP };
};

export const placesKey = new PluginKey("docx-places");

/** @param {{ ddoc, store, running }} options running: 구역 (docx/running.js) */
export const placesPlugin = ({ ddoc, store, running }) => {
  const inner = new WeakMap(); // 맨 위 표 → 그 안 표들의 { at, size, style }
  const styleOf = (table, room = "100%", left = 0) => {
    const { align, indent } = tablePlace(ddoc.header, child(store.get(table.attrs.xml)?.el, "w:tblPr"));
    if (align === "left") return left + indent ? `margin-left:${pt(left + indent)}` : "";
    if (!table.attrs.width) return "";
    const rest = `${room} - ${pt(table.attrs.width)}`;
    return `margin-left:calc(${pt(left)} + ${align === "center" ? `(${rest}) / 2` : `${rest} - ${pt(indent)}`})`;
  };
  const insideOf = (table) => {
    if (!inner.has(table)) {
      const list = [];
      table.descendants((node, at) => {
        if (node.type.name === "table") { const style = styleOf(node); if (style) list.push({ at: at + 1, size: node.nodeSize, style }); }
        return !node.isTextblock;
      });
      inner.set(table, list);
    }
    return inner.get(table);
  };
  const build = (doc) => {
    const sections = running.sectionsIn(doc), out = [];
    let current = 0;
    doc.forEach((node, pos, index) => {
      while (sections[current + 1]?.index <= index) current += 1;
      const shift = running.shiftOf(sections[current]), table = node.type.name === "table";
      const style = table ? styleOf(node, shift ? pt(shift.width) : "100%", shift?.left || 0) : shift ? `margin-left:${pt(shift.left)};margin-right:${pt(shift.right)}` : "";
      if (style) out.push(Decoration.node(pos, pos + node.nodeSize, { style }));
      if (table) for (const { at, size, style: own } of insideOf(node)) out.push(Decoration.node(pos + at, pos + at + size, { style: own }));
    });
    return DecorationSet.create(doc, out);
  };
  return new Plugin({
    key: placesKey,
    state: { init: (_config, state) => build(state.doc), apply: (tr, value, _old, state) => (tr.docChanged ? build(state.doc) : value) },
    props: { decorations: (state) => placesKey.getState(state) },
  });
};
