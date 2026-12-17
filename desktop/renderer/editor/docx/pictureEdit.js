// Word 문서의 그림 배치·자리·크기를 손으로 바꾼다 (한글 문서 화면의 그림 메뉴와 같은 일).
// 그림은 object 노드(kind "pic")이고 XML(w:drawing)은 store에 있다. 바꿀 때는 고친 사본을 store에 넣고
// 노드가 그 사본을 가리키게 한다(실행 취소 한 단계). 건드리지 않은 속성·자식(docPr·graphic 등)은 그대로 둔다.
//   글자처럼: wp:inline   글 앞으로: wp:anchor + wrapNone   글 뒤로: wp:anchor behindDoc="1" + wrapNone
// 길이는 mm로 주고받는다 (EMU: 1mm = 36000).
import { NodeSelection, Plugin, PluginKey } from "prosemirror-state";
import { patchDrawing, pictureInfo, round } from "../../../docx/pictureXml.js";

const PX_TO_MM = 25.4 / 96;
/** 고른 것이 그림 하나면 { pos, node } */
export const selectedPicture = (state) => {
  const { selection } = state;
  if (!(selection instanceof NodeSelection)) return null;
  const { node } = selection;
  return node.type.name === "object" && node.attrs.kind === "pic" ? { pos: selection.from, node } : null;
};

export { patchDrawing, pictureInfo };

/** 그림 화면이 든 문단을 기준으로 잰 그림 자리 (mm, 편집기 배율을 뺀 값) */
export const measurePicture = (view, pos) => {
  const dom = view.nodeDOM(pos);
  const wrap = dom?.closest?.(".hwp-pic") || dom;
  const para = wrap?.closest?.("p");
  if (!wrap || !para) return null;
  const scale = view.dom.getBoundingClientRect().width / (view.dom.offsetWidth || 1) || 1;
  const box = (wrap.querySelector("img") || wrap).getBoundingClientRect(), paraBox = para.getBoundingClientRect();
  return { x: round(((box.left - paraBox.left) / scale) * PX_TO_MM), y: round(((box.top - paraBox.top) / scale) * PX_TO_MM) };
};

/** 그림 화면(dom)이 그리는 노드 자리 */
const pictureAt = (view, dom) => {
  let pos;
  try { pos = view.posAtDOM(dom, 0); } catch { return null; }
  for (const at of [pos, pos - 1]) {
    const node = at >= 0 ? view.state.doc.nodeAt(at) : null;
    if (node?.type.name === "object" && node.attrs.kind === "pic") return at;
  }
  return null;
};

export const pictureEditKey = new PluginKey("docx-picture-edit");

/**
 * 띄운 그림(글 앞·뒤)을 끌어 옮기고, 그림을 두 번 누르면 그림 속성 창을 연다.
 * @param {{ move: (pos: number, dx: number, dy: number) => void, open: () => void }} actions
 */
export const pictureEditPlugin = ({ move, open }) =>
  new Plugin({
    key: pictureEditKey,
    props: {
      handleDOMEvents: {
        mousedown(view, event) {
          if (event.button !== 0) return false;
          const wrap = event.target.closest?.(".hwp-pic.is-floating");
          if (!wrap || !view.dom.contains(wrap) || event.target.closest(".hwp-shape")) return false;
          const pos = pictureAt(view, wrap);
          if (pos === null) return false;
          event.preventDefault();
          view.focus();
          view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, pos)));
          const scale = view.dom.getBoundingClientRect().width / (view.dom.offsetWidth || 1) || 1;
          const startX = event.clientX, startY = event.clientY;
          let moved = false;
          const target = view.nodeDOM(pos) || wrap;
          const onMove = (e) => {
            const dx = e.clientX - startX, dy = e.clientY - startY;
            if (!moved && Math.hypot(dx, dy) < 3) return;
            moved = true;
            target.style.translate = `${dx / scale}px ${dy / scale}px`;
            target.classList.add("is-dragging");
          };
          const onUp = (e) => {
            window.removeEventListener("mousemove", onMove, true);
            window.removeEventListener("mouseup", onUp, true);
            target.style.translate = "";
            target.classList.remove("is-dragging");
            if (moved) move(pos, ((e.clientX - startX) / scale) * PX_TO_MM, ((e.clientY - startY) / scale) * PX_TO_MM);
          };
          window.addEventListener("mousemove", onMove, true);
          window.addEventListener("mouseup", onUp, true);
          return true;
        },
        dblclick(view, event) {
          const wrap = event.target.closest?.(".hwp-pic");
          if (!wrap || !view.dom.contains(wrap) || event.target.closest(".hwp-shape")) return false;
          const pos = pictureAt(view, wrap);
          if (pos === null) return false;
          event.preventDefault();
          view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, pos)));
          open();
          return true;
        },
      },
    },
  });
