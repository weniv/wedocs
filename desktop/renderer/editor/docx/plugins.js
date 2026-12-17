// DOCX만 쓰는 편집기 덧붙이기: 목록 번호 글(1. 가. •), 같은 스타일 문단 사이 간격 없애기(contextualSpacing),
// 맞닿은 문단의 위·아래 간격 겹치기(Word처럼 큰 쪽만).
// 번호 글은 Word처럼 문서 차례로 세어 문단 맨 앞에 그린다 (문서에는 쓰지 않는다: 저장하면 Word가 다시 센다).
import { Plugin, PluginKey } from "prosemirror-state";
import { Decoration, DecorationSet } from "prosemirror-view";

export const numberingKey = new PluginKey("docx-numbering");

/**
 * @param {import("../../../docx/package.js").DocxDocument} ddoc
 */
export const numberingPlugin = (ddoc) => {
  const build = (doc) => {
    const header = ddoc.header;
    const count = ddoc.numbering.counter();
    const decorations = [];
    // 문단을 차례로: 같은 부모 안의 앞 문단과 스타일을 견준다 (contextualSpacing)
    const visit = (parent, base) => {
      let prev = null;
      parent.forEach((node, offset) => {
        const pos = base + offset;
        if (node.type.name !== "paragraph") {
          prev = null;
          if (!node.isLeaf) visit(node, pos + 1);
          return;
        }
        const para = header.paraPr(node.attrs.paraPr);
        if (para?.contextual && prev && prev.para?.styleId === para.styleId) {
          decorations.push(Decoration.node(pos, pos + node.nodeSize, { class: "docx-ctx-top" }));
          decorations.push(Decoration.node(prev.pos, prev.pos + prev.node.nodeSize, { class: "docx-ctx-bottom" }));
        } else if (para && prev?.para) {
          // Word는 맞닿은 두 문단 사이에 (앞 문단 아래 간격, 이 문단 위 간격) 가운데 큰 쪽만 둔다.
          // 화면은 둘 다 그리므로 겹치는 몫(작은 쪽)을 이 문단의 위 간격에서 뺀다 (Word로 찍은 PDF에서 잼, 2026-11-23)
          const overlap = Math.min(prev.para.next || 0, para.prev || 0);
          if (overlap > 0) {
            const side = para.borders?.top && para.borders.top.type !== "NONE" ? "margin-top" : "padding-top";
            decorations.push(Decoration.node(pos, pos + node.nodeSize, { style: `${side}:${(para.prev - overlap) / 100}pt` }));
          }
        }
        prev = { node, pos, para };
        if (!para?.numbering) return;
        const found = count(para.numbering.numId, para.numbering.ilvl);
        if (!found || !found.text) return;
        const { text, level } = found;
        const hanging = para.indent < 0 ? -para.indent : 0;
        const label = level.suffix === "space" ? `${text} ` : text;
        decorations.push(
          Decoration.widget(
            pos + 1,
            () => {
              const dom = document.createElement("span");
              dom.className = `docx-num cp-${node.attrs.emptyCp}`;
              dom.contentEditable = "false";
              dom.textContent = label;
              // 번호 뒤 탭: 내어쓰기 자리까지 (Word 기본)
              if (level.suffix === "tab" && hanging) dom.style.minWidth = `${hanging / 100}pt`;
              else if (level.suffix === "tab") dom.style.paddingRight = "0.5em";
              return dom;
            },
            { side: -1, ignoreSelection: true, key: `num-${pos}-${label}-${hanging}-${node.attrs.emptyCp}` }
          )
        );
      });
    };
    visit(doc, 0);
    return DecorationSet.create(doc, decorations);
  };
  return new Plugin({
    key: numberingKey,
    state: {
      init: (_config, state) => build(state.doc),
      apply: (tr, value, _old, state) => (tr.docChanged ? build(state.doc) : value),
    },
    props: { decorations: (state) => numberingKey.getState(state) },
  });
};
