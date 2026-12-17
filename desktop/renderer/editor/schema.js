// 편집기(ProseMirror) 문서 모양. HWPX와 짝이 맞게 만든다 (convert.js가 서로 바꾼다).
//
// - paragraph: hp:p 하나. paraPr·style·쪽 나눔 등 문단 속성을 그대로 들고 다닌다.
// - table / table_row / table_cell: hp:tbl. 칸 안은 다시 문단·표.
// - 글: 글자 모양(charPr)은 cp 표시(mark) 하나로 붙인다. 글자 하나에 cp가 꼭 하나.
// - tab, br: 탭, 줄 바꿈(hp:tab, hp:lineBreak).
// - object: 토막 안 개체 (그림, 구역 설정, 필드 시작·끝, 각주 등). 원래 XML은 문서별 보관소(store)에 두고 열쇠만 든다.
import { PASTE_BORDER_ATTR } from "./paste.js";
import { Schema } from "prosemirror-model";

const blockAttrs = {
  paraPr: { default: "0" },
  style: { default: "0" },
  pageBreak: { default: false },
  columnBreak: { default: false },
  // 원래 hp:p의 다른 속성 (id, merged …)
  extra: { default: null },
  // 빈 문단의 글자 모양 (글이 없어도 줄 높이를 지킨다)
  emptyCp: { default: "0" },
  // 처음 읽은 모양과 같으면 원래 XML을 그대로 다시 쓴다 (store 열쇠)
  orig: { default: null },
  // 몇 번째 구역(section)인지 (맨 위 블록만)
  sec: { default: 0 },
};

// 글로 치지 않는 개체 (찾기·복사할 때 글이 없다)
const SILENT_KINDS = new Set(["fieldBegin", "fieldEnd", "hidden", "del", "pageBreak", "comment"]);

// 다른 프로그램에서 붙인 표 칸의 테두리·배경 번호 (paste.js가 이 문서의 번호로 바꿔 둔 것만 읽는다)
const pastedBorderFill = (dom) => (/^\d+$/.test(dom.getAttribute(PASTE_BORDER_ATTR) || "") ? dom.getAttribute(PASTE_BORDER_ATTR) : null);

export const schema = new Schema({
  nodes: {
    doc: { content: "block+" },
    paragraph: {
      group: "block",
      content: "inline*",
      attrs: blockAttrs,
      parseDOM: [
        {
          tag: "p",
          getAttrs: (dom) => ({ paraPr: dom.getAttribute("data-pp") || "0", style: dom.getAttribute("data-style") || "0" }),
        },
        { tag: "h1" },
        { tag: "h2" },
        { tag: "h3" },
        { tag: "li" },
        { tag: "div", priority: 10 },
      ],
      toDOM: (node) => {
        const { paraPr, style, pageBreak, emptyCp } = node.attrs;
        return [
          "p",
          {
            class: `pp pp-${paraPr} cp-${firstCp(node) ?? emptyCp}${pageBreak ? " page-break-before" : ""}`,
            "data-pp": paraPr,
            "data-style": style,
          },
          0,
        ];
      },
    },
    table: {
      group: "block",
      content: "table_row+",
      tableRole: "table",
      isolating: true,
      attrs: {
        // 표 요소의 틀 (store 열쇠): 속성, 크기·자리·여백
        xml: { default: null },
        // 표를 품은 문단 (store 열쇠)
        wrap: { default: null },
        // 앞 표와 같은 문단에 든 표
        joinPrev: { default: false },
        orig: { default: null },
        sec: { default: 0 },
        width: { default: null },
        borderFill: { default: null },
      },
      parseDOM: [{ tag: "table" }],
      toDOM: (node) => ["table", { class: "hwp-table", style: node.attrs.width ? `width:${node.attrs.width / 100}pt` : "" }, ["tbody", 0]],
    },
    table_row: {
      content: "table_cell+",
      tableRole: "row",
      attrs: { xml: { default: null }, height: { default: null } },
      parseDOM: [{ tag: "tr" }],
      // 줄 높이 (HWPUNIT, DOCX w:trHeight). 최소 높이로 그린다
      toDOM: (node) => ["tr", node.attrs.height ? { style: `height:${node.attrs.height / 100}pt` } : {}, 0],
    },
    table_cell: {
      content: "block+",
      tableRole: "cell",
      isolating: true,
      attrs: {
        colspan: { default: 1 },
        rowspan: { default: 1 },
        colwidth: { default: null },
        xml: { default: null },
        width: { default: null },
        height: { default: null },
        borderFill: { default: null },
        vertAlign: { default: "CENTER" },
        header: { default: false },
        // 칸 안 여백 { top, right, bottom, left } (HWPUNIT). null이면 형식의 기본(HWPX 한글 기본, DOCX 표·스타일 여백)
        padding: { default: null },
      },
      parseDOM: [
        {
          tag: "td",
          getAttrs: (dom) => ({ colspan: Number(dom.getAttribute("colspan") || 1), rowspan: Number(dom.getAttribute("rowspan") || 1), borderFill: pastedBorderFill(dom) }),
        },
        {
          tag: "th",
          getAttrs: (dom) => ({ colspan: Number(dom.getAttribute("colspan") || 1), rowspan: Number(dom.getAttribute("rowspan") || 1), header: true, borderFill: pastedBorderFill(dom) }),
        },
      ],
      toDOM: (node) => {
        const { colspan, rowspan, borderFill, vertAlign, width, height, padding } = node.attrs;
        const attrs = { class: `bf-${borderFill ?? "none"} va-${String(vertAlign).toLowerCase()}` };
        if (colspan !== 1) attrs.colspan = colspan;
        if (rowspan !== 1) attrs.rowspan = rowspan;
        const style = [];
        if (width) style.push(`width:${width / 100}pt`);
        if (height) style.push(`height:${height / 100}pt`);
        if (padding) style.push(`padding:${padding.top / 100}pt ${padding.right / 100}pt ${padding.bottom / 100}pt ${padding.left / 100}pt`);
        if (style.length) attrs.style = style.join(";");
        return ["td", attrs, 0];
      },
    },
    text: { group: "inline" },
    tab: {
      group: "inline",
      inline: true,
      atom: true,
      selectable: false,
      attrs: { cp: { default: "0" }, xml: { default: null } },
      parseDOM: [{ tag: "span.hwp-tab" }],
      toDOM: (node) => ["span", { class: `hwp-tab cp-${node.attrs.cp}` }, "\t"],
      leafText: () => "\t",
    },
    br: {
      group: "inline",
      inline: true,
      selectable: false,
      attrs: { cp: { default: "0" } },
      parseDOM: [{ tag: "br" }],
      toDOM: () => ["br"],
      leafText: () => "\n",
    },
    object: {
      group: "inline",
      inline: true,
      atom: true,
      attrs: { cp: { default: "0" }, xml: { default: null }, kind: { default: "other" }, label: { default: "" } },
      // 그림 등은 nodeView(objectView.js)가 그린다. 여기는 복사용 모양
      toDOM: (node) => ["span", { class: `hwp-object kind-${node.attrs.kind}`, "data-kind": node.attrs.kind }, node.attrs.label || ""],
      leafText: (node) => (SILENT_KINDS.has(node.attrs.kind) ? "" : node.attrs.label || ""),
    },
    // 본문에 바로 놓였지만 편집기가 다루지 않는 것 (DOCX의 본문 책갈피·문서 조각 등). 원래 XML을 그대로 다시 쓴다
    block_object: {
      group: "block",
      atom: true,
      selectable: true,
      attrs: { xml: { default: null }, kind: { default: "other" }, label: { default: "" }, wrap: { default: null }, orig: { default: null }, sec: { default: 0 } },
      toDOM: (node) => ["div", { class: `block-object kind-${node.attrs.kind}`, contenteditable: "false", title: node.attrs.label ? "" : "저장해도 그대로 남아요." }, node.attrs.label || ""],
    },
  },
  marks: {
    cp: {
      attrs: { id: { default: "0" } },
      excludes: "cp",
      inclusive: true,
      parseDOM: [
        {
          tag: "span[data-cp]",
          getAttrs: (dom) => ({ id: dom.getAttribute("data-cp") }),
        },
      ],
      toDOM: (mark) => ["span", { class: `cp-${mark.attrs.id}`, "data-cp": mark.attrs.id }, 0],
    },
    // 글을 감싸는 것 (DOCX의 링크·콘텐츠 컨트롤·추적한 삽입 …). keys: 감싸개 틀의 보관소 열쇠들(바깥부터), kinds: 그 종류들
    wrap: {
      attrs: { keys: { default: "" }, kinds: { default: "" } },
      inclusive: false,
      toDOM: (mark) => ["span", { class: mark.attrs.kinds.split(" ").filter(Boolean).map((kind) => `wrap-${kind}`).join(" ") }, 0],
    },
  },
});

/** 문단 첫 글의 글자 모양 */
export const firstCp = (node) => {
  let found = null;
  node.forEach((child) => {
    if (found !== null) return;
    if (child.isText) found = child.marks.find((mark) => mark.type.name === "cp")?.attrs.id ?? null;
    else if (child.attrs?.cp !== undefined && child.type.name !== "object") found = child.attrs.cp;
  });
  return found;
};

/** 글자의 글자 모양 id */
export const cpOf = (marks) => marks.find((mark) => mark.type.name === "cp")?.attrs.id ?? null;
