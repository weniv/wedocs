// 표 바깥 글과 표를 걸쳐 고른 선택 다루기.
// ProseMirror는 표를 반쪽만 지우지 못해서, 글에서 표 안까지(또는 표 안에서 표 뒤 글까지) 고르고 지우면
// 칸 몇 개의 글만 지워지거나 아무 일도 없었다. 한글처럼 선택이 걸친 표는 통째로 넣어서 지우고, 잘라 내고, 덮어 쓴다.
import { Plugin, Selection, TextSelection } from "prosemirror-state";

const isTable = (node) => node.type.spec.tableRole === "table";

/**
 * 선택이 표 경계를 넘으면 걸친 표를 통째로 넣은 범위 { from, to }. 넘지 않으면 null.
 * 같은 표의 칸끼리 고른 것(칸 선택·한 칸 안)은 표 편집(prosemirror-tables)이 다루니 null.
 */
export const crossTableRange = (state) => {
  const { selection } = state;
  if (!(selection instanceof TextSelection) || selection.empty) return null;
  const { $from, $to } = selection;
  const shared = $from.sharedDepth($to.pos);
  const role = $from.node(shared).type.spec.tableRole;
  if (role === "table" || role === "row") return null;
  // 공통 조상 아래에서 가장 바깥 표 (그 표의 부모가 공통 조상이다)
  const outerTable = ($pos) => {
    for (let depth = shared + 1; depth <= $pos.depth; depth += 1) if (isTable($pos.node(depth))) return depth;
    return null;
  };
  const fromTable = outerTable($from);
  const toTable = outerTable($to);
  if (fromTable === null && toTable === null) return null;
  return { from: fromTable === null ? $from.pos : $from.before(fromTable), to: toTable === null ? $to.pos : $to.after(toTable) };
};

/** 범위를 지우고 그 자리에 커서를 둔 거래. 넣을 것(slice·글)이 있으면 그 자리에 넣는다 */
const replaceRange = (state, range, insert) => {
  const tr = state.tr.delete(range.from, range.to);
  const at = Math.min(tr.mapping.map(range.from, -1), tr.doc.content.size);
  tr.setSelection(Selection.near(tr.doc.resolve(at), 1));
  if (insert) insert(tr);
  return tr.scrollIntoView();
};

/** Backspace·Delete: 표에 걸친 선택이면 걸친 표까지 지운다 */
export const deleteAcrossTables = (state, dispatch) => {
  const range = crossTableRange(state);
  if (!range) return false;
  dispatch?.(replaceRange(state, range));
  return true;
};

/** 표에 걸친 선택을 지우기·잘라 내기·글 입력·붙여 넣기에서 표째 다루는 플러그인 */
export const tableRangePlugin = () =>
  new Plugin({
    props: {
      handleKeyDown(view, event) {
        if (event.isComposing) return false;
        if (event.key === "Backspace" || event.key === "Delete") return deleteAcrossTables(view.state, view.dispatch);
        // 한글 입력기: 조합이 시작되기 전(첫 키, keyCode 229)에 걸친 범위를 지워 두고, 조합은 그 자리에서 이어지게 둔다.
        // 조합 글자는 handleTextInput을 거치지 않아 그대로 두면 브라우저가 표를 반쪽만 지운다
        if (event.keyCode === 229 || event.key === "Process") deleteAcrossTables(view.state, view.dispatch);
        return false;
      },
      handleTextInput(view, _from, _to, text) {
        const range = crossTableRange(view.state);
        if (!range) return false;
        view.dispatch(replaceRange(view.state, range, (tr) => tr.insertText(text)));
        return true;
      },
      handlePaste(view, _event, slice) {
        const range = crossTableRange(view.state);
        if (!range) return false;
        view.dispatch(replaceRange(view.state, range, (tr) => tr.replaceSelection(slice)));
        return true;
      },
      handleDOMEvents: {
        cut(view, event) {
          const range = crossTableRange(view.state);
          if (!range || !event.clipboardData) return false;
          const { dom, text } = view.serializeForClipboard(view.state.doc.slice(range.from, range.to));
          event.preventDefault();
          event.clipboardData.clearData();
          event.clipboardData.setData("text/html", dom.innerHTML);
          event.clipboardData.setData("text/plain", text);
          view.dispatch(replaceRange(view.state, range).setMeta("uiEvent", "cut"));
          return true;
        },
      },
    },
  });
