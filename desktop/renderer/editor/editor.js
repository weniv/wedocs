// 문서 하나의 편집기. 문서 바이트(HWPX·DOCX)를 받아 화면에 그리고, 저장할 바이트를 만들고, AI 명령을 그 자리에서 실행한다.
// 형식마다 다른 일(읽기·변환·CSS·그림)은 형식 짝(formats.js)이 하고, 편집기 문서 모양(schema.js)과 서식 명령은 함께 쓴다.
//
// AI 명령: 지금 화면 내용을 형식 문서로 맞춘 뒤(sync) 명령(hwpx/commands.js 등)을 실행하고, 결과를 다시 편집기 문서로 바꿔
// 달라진 블록만 갈아 끼운다. 그 한 번이 실행 취소 한 단계라 사용자가 Ctrl+Z로 되돌릴 수 있다. 고친 곳은 잠시 칠하고 그리로 넘긴다.
import { EditorState, NodeSelection, Plugin, TextSelection } from "prosemirror-state";
import { EditorView } from "prosemirror-view";
import { history, undo, redo, undoDepth, closeHistory } from "prosemirror-history";
import { keymap } from "prosemirror-keymap";
import { baseKeymap, chainCommands, exitCode } from "prosemirror-commands";
import { dropCursor } from "prosemirror-dropcursor";
import { gapCursor } from "prosemirror-gapcursor";
import { goToNextCell, tableEditing, fixTables } from "prosemirror-tables";
import { serializeNode } from "../../common/xml.js";
import { cleanXmlText } from "../../common/xmlText.js";
import { MAX_IMAGE_BYTES, imageInfo, isInsertableImageType } from "../../common/image.js";
import { schema, cpOf } from "./schema.js";
import { createStore } from "./store.js";
import { tableRangePlugin } from "./tableRange.js";
import { bodyWidth, editorFormat } from "./formats.js";
import { createImageCache, objectNodeView } from "./objectView.js";
import { aiFlashKey, aiFlashPlugin, fieldHintPlugin, findKey, findPlugin, paginationPlugin, remeasure } from "./plugins.js";
import * as cmd from "./commands.js";
import { addRowAtTableEnd, deleteRowsByKey, insertRowBelow, tableKeysPlugin } from "./tableKeys.js";
import { COPY_DOC_ATTR, COPY_LOOK_ATTR, prepareExternalHtml } from "./paste.js";
import { DOMSerializer, Fragment, Slice } from "prosemirror-model";
import { layoutInfo } from "./layoutReport.js";
import { measurePicture, patchDrawing, pictureEditPlugin, pictureInfo, selectedPicture } from "./docx/pictureEdit.js";
import { planZOrder } from "../../common/pictures.js";

/**
 * 노드 모양 (보관소 열쇠 대신 그 내용). AI가 고치기 전후를 견줄 때 쓴다.
 * 개체(글과 같은 문단의 표 등)는 열쇠가 바뀌어도 내용이 같으면 같고, 내용이 바뀌면 달라야 한다.
 */
const KEY_ATTRS = new Set(["orig", "xml", "wrap"]);
export const createShapeOf = (store) => {
  const cache = new WeakMap();
  return (node) => {
    if (cache.has(node)) return cache.get(node);
    // 보관소 열쇠는 읽을 때마다 새로 매기므로 열쇠 대신 그 XML로 견준다
    const content = (key) => {
      const value = store.get(key);
      const el = value?.el ?? value;
      return el?.name ? serializeNode(el) : "";
    };
    const strip = (json) => {
      if (json.attrs) {
        const xml = json.type === "object" || json.type === "tab" ? store.get(json.attrs.xml) : null;
        json.attrs = Object.fromEntries(Object.entries(json.attrs).filter(([key]) => !KEY_ATTRS.has(key)));
        if (xml) json.attrs.content = serializeNode(xml);
        // DOCX 문단의 구역 설정·감싸개 열쇠 (extra["@…"])
        const extra = json.attrs.extra;
        if (extra && Object.keys(extra).some((key) => key.startsWith("@"))) {
          json.attrs.extra = Object.fromEntries(Object.entries(extra).map(([key, value]) => [key, key.startsWith("@") ? content(value) : value]));
        }
      }
      // DOCX 글 감싸개(wrap 표시)의 열쇠
      json.marks = json.marks?.map((mark) => (mark.type === "wrap" ? { type: "wrap", attrs: { kinds: mark.attrs.kinds, content: mark.attrs.keys.split(" ").map(content).join("|") } } : mark));
      json.content?.forEach(strip);
      return json;
    };
    const value = JSON.stringify(strip(node.toJSON()));
    cache.set(node, value);
    return value;
  };
};

/** 글에 글자 모양(cp)이 없으면 (붙여넣은 글 등) 앞 글자나 문단의 모양을 붙인다 */
const ensureCpPlugin = () =>
  new Plugin({
    appendTransaction(transactions, _old, state) {
      if (!transactions.some((tr) => tr.docChanged)) return null;
      let tr = null;
      state.doc.descendants((node, pos) => {
        if (!node.isTextblock) return true;
        let last = null;
        node.forEach((child, offset) => {
          if (!child.isText) {
            if (child.attrs?.cp !== undefined) last = child.attrs.cp;
            return;
          }
          const cp = cpOf(child.marks);
          if (cp) {
            last = cp;
            return;
          }
          tr ||= state.tr;
          const from = pos + 1 + offset;
          tr.addMark(from, from + child.nodeSize, schema.marks.cp.create({ id: String(last ?? node.attrs.emptyCp ?? "0") }));
        });
        return false;
      });
      return tr;
    },
  });

/**
 * @param {HTMLElement} mount 편집기를 넣을 곳
 * @param {{ bytes: Uint8Array, format?: string, onChange?: (info) => void, onPages?: (info) => void, gap?: () => number }} options format: "hwpx" | "docx"
 */
const cleanPastedText = (slice) => {
  const map = (fragment) => {
    const nodes = [];
    fragment.forEach((node) => {
      if (node.isText) { const text = cleanXmlText(node.text); if (text) nodes.push(text === node.text ? node : node.type.schema.text(text, node.marks)); }
      else nodes.push(node.copy(map(node.content)));
    });
    return Fragment.fromArray(nodes);
  };
  return new Slice(map(slice.content), slice.openStart, slice.openEnd);
};

export const createEditor = (mount, { bytes, format: formatId, onChange, onPages, gap, onNotice = () => {} }) => {
  const format = editorFormat(formatId);
  const hdoc = format.load(bytes);
  const store = createStore();
  const shapeOf = createShapeOf(store);
  // AI 편집 바로 뒤의 사람 편집은 따로 되돌리게 새 실행 취소 단계로 시작한다
  let afterAi = false;
  const images = createImageCache(hdoc);
  const page = () => format.page(hdoc);
  const style = document.createElement("style");
  document.head.appendChild(style);
  let cssVersion = -1;
  const refreshCss = (force = false) => {
    if (cssVersion === hdoc.header.version && force !== true) return;
    cssVersion = hdoc.header.version;
    style.textContent = format.css(hdoc.header);
  };
  refreshCss();
  // 뒤늦게 온 글꼴로 빈칸 너비를 다시 잰다 (Word 문서). 쪽 나누기도 같은 일로 다시 잰다
  const onFonts = () => { if (hdoc.header.balanceSpaces) refreshCss(true); running?.reset(); };
  document.fonts?.addEventListener("loadingdone", onFonts);

  let dirty = false, changeSeq = 0;
  const context = {
    get header() { return hdoc.header; },
    get bodyWidth() {
      return bodyWidth(page());
    },
  };
  const toggleFlag = (flag) => () => cmd.toggleFlag(hdoc.header, flag)(view.state, view.dispatch, view);
  const keys = keymap({
    "Mod-z": undo,
    "Mod-y": redo,
    "Shift-Mod-z": redo,
    "Mod-b": (state, dispatch) => cmd.toggleFlag(hdoc.header, "bold")(state, dispatch),
    "Mod-i": (state, dispatch) => cmd.toggleFlag(hdoc.header, "italic")(state, dispatch),
    "Mod-u": (state, dispatch) => cmd.toggleFlag(hdoc.header, "underline")(state, dispatch),
    "Mod-]": (state, dispatch) => cmd.growFont(hdoc.header, 1)(state, dispatch),
    "Mod-[": (state, dispatch) => cmd.growFont(hdoc.header, -1)(state, dispatch),
    "Alt-Shift-e": (state, dispatch) => cmd.growFont(hdoc.header, 1)(state, dispatch),
    "Alt-Shift-r": (state, dispatch) => cmd.growFont(hdoc.header, -1)(state, dispatch),
    "Mod-Shift-l": (state, dispatch) => cmd.setAlign(hdoc.header, "left")(state, dispatch),
    "Mod-Shift-c": (state, dispatch) => cmd.setAlign(hdoc.header, "center")(state, dispatch),
    "Mod-Shift-r": (state, dispatch) => cmd.setAlign(hdoc.header, "right")(state, dispatch),
    "Mod-Shift-m": (state, dispatch) => cmd.setAlign(hdoc.header, "justify")(state, dispatch),
    Enter: cmd.splitParagraph,
    "Shift-Enter": chainCommands(exitCode, cmd.lineBreak),
    // 표 안: 아래에 줄 넣기 (한글처럼), 표 밖: 쪽 나누기
    "Mod-Enter": chainCommands(insertRowBelow, cmd.pageBreak),
    // 표 안: 지금 줄 지우기 (한글처럼). Mac의 Cmd+Backspace(줄 앞까지 지우기)는 그대로 둔다
    "Ctrl-Backspace": deleteRowsByKey,
    // 표 마지막 칸의 Tab은 한글·Word처럼 아래에 줄을 넣고 그 첫 칸으로 간다
    Tab: chainCommands(goToNextCell(1), addRowAtTableEnd, cmd.insertTab),
    "Shift-Tab": goToNextCell(-1),
    // Word 문서는 Word의 정렬 키도 받는다 (한글 키 Ctrl+Shift+L/C/R/M은 두 형식 모두)
    ...(format.id === "docx" ? Object.fromEntries([["e", "center"], ["l", "left"], ["r", "right"], ["j", "justify"]].map(([key, align]) =>
      [`Mod-${key}`, (state, dispatch) => cmd.setAlign(hdoc.header, align)(state, dispatch)])) : {}),
  });

  const listeners = new Set();
  const pictureDialogListeners = new Set();
  /** 그림 하나를 고친다 (patchDrawing). 실행 취소 한 단계, 그림은 고른 채로 둔다 */
  const changePicture = (pos, patch) => {
    const node = view.state.doc.nodeAt(pos);
    const drawing = node?.attrs.kind === "pic" ? store.get(node.attrs.xml) : null;
    if (!drawing) return false;
    const next = patchDrawing(drawing, patch, measurePicture(view, pos));
    const tr = view.state.tr.setNodeMarkup(pos, null, { ...node.attrs, xml: store.put(next) });
    tr.setSelection(NodeSelection.create(tr.doc, pos));
    view.dispatch(tr.scrollIntoView());
    return true;
  };
  const notify = () => {
    const info = { dirty, canUndo: undoDepth(view.state) > 0 };
    onChange?.(info);
    for (const listener of listeners) listener(view.state);
  };

  const formatPlugins = format.plugins(hdoc);
  // 구역과 머리글·바닥글 (Word 문서). 머리글 파일의 글자 모양을 새로 읽으면 CSS도 다시 쓴다
  const running = format.running?.({ ddoc: hdoc, store, mount, page, onStyles: refreshCss }) || null;
  // 쪽을 재기 전에 형식이 화면을 맞춘다 (HWPX: 한글 줄 나눔을 따르다 넘치는 문단 고르기)
  const prepare = (editorView) => formatPlugins.reduce((changed, plugin) => (plugin.check ? plugin.check(editorView) || changed : changed), false);
  let state = EditorState.create({
    doc: format.toEditor(hdoc, store),
    plugins: [
      ensureCpPlugin(),
      history({ newGroupDelay: 600 }),
      // 표에 걸친 선택은 기본 키·표 편집보다 먼저 받는다
      tableRangePlugin(),
      // F5 칸 고르기·Ctrl+방향키 크기 바꾸기 (줄 높이: HWPX는 칸이, DOCX는 줄이 든다)
      tableKeysPlugin({ rowMode: format.id === "docx" ? "row" : "cell" }),
      keys,
      keymap(baseKeymap),
      dropCursor({ color: "#2f6fec", width: 2 }),
      gapCursor(),
      tableEditing({ allowTableNodeSelection: true }),
      paginationPlugin({ page, onPages, gap, prepare, keepOf: format.keepOf?.(hdoc, store), running }),
      aiFlashPlugin(),
      fieldHintPlugin(),
      findPlugin(),
      // Word 문서의 그림: 띄운 그림 끌어 옮기기, 두 번 눌러 그림 속성 창
      ...(format.id === "docx" ? [pictureEditPlugin({ move: (pos, dx, dy) => changePicture(pos, { dx, dy }), open: () => { for (const listener of pictureDialogListeners) listener(); } })] : []),
      ...formatPlugins,
      ...(running?.plugins || []),
    ],
  });
  // 표 짜임이 어긋난 문서는 열 때 한 번 맞춘다 (실행 취소 기록에는 넣지 않는다)
  const fixed = fixTables(state);
  if (fixed) state = state.apply(fixed.setMeta("addToHistory", false));

  // 복사: 글자 모양 번호와 함께 이 문서의 표시와 실제 모양(굵게·색·크기·글꼴)을 적어 둔다.
  // 다른 문서에 붙이면 번호가 다른 모양을 가리키므로 paste.js가 이 모양으로 다시 번호를 매긴다 (같은 문서면 그대로)
  const docId = `d${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
  const baseSerializer = DOMSerializer.fromSchema(schema);
  const copySerializer = new DOMSerializer(baseSerializer.nodes, {
    ...baseSerializer.marks,
    cp: (mark) => {
      const charPr = hdoc.header.charPr(mark.attrs.id) || {};
      const color = /^#[0-9a-f]{6}$/i.test(charPr.textColor || "") ? charPr.textColor.toUpperCase() : null;
      const look = { bold: !!charPr.bold, italic: !!charPr.italic, underline: !!charPr.underline, strike: !!charPr.strike, color,
        size: charPr.size || undefined, font: (charPr.fontRef || charPr.fonts ? hdoc.header.fontsOf(charPr)?.hangul : undefined) || undefined };
      const css = [look.bold && "font-weight:bold", look.italic && "font-style:italic",
        (look.underline || look.strike) && `text-decoration:${[look.underline && "underline", look.strike && "line-through"].filter(Boolean).join(" ")}`,
        look.color && look.color !== "#000000" && `color:${look.color}`].filter(Boolean).join(";");
      return ["span", { class: `cp-${mark.attrs.id}`, "data-cp": mark.attrs.id, [COPY_DOC_ATTR]: docId, [COPY_LOOK_ATTR]: JSON.stringify(look), ...(css ? { style: css } : {}) }, 0];
    },
  });
  const clipboardSerializer = Object.create(copySerializer);
  clipboardSerializer.serializeFragment = (fragment, options, target) => {
    const out = copySerializer.serializeFragment(fragment, options, target);
    for (const el of out.children || []) el.setAttribute(COPY_DOC_ATTR, docId);
    return out;
  };

  // 이번 붙이기가 목록 구조로 시작하는지 (transformPastedHTML이 적고 바로 뒤 transformPasted가 읽는다)
  const pasteReport = { listStart: false };
  const view = new EditorView(mount, {
    state,
    attributes: { class: "kodocs-editor", spellcheck: "false" },
    clipboardSerializer,
    // 웹·Word·한글에서 복사한 굵게·색·목록·표 테두리를 이 문서의 모양 번호로 바꿔 붙인다 (paste.js)
    // 붙인 것이 목록 문단(• · 1.)으로 시작하면 커서 문단에 이어 붙이지 않고 새 문단으로 시작한다
    // (문단 끝에서 목록을 붙이면 첫 기호가 앞 문단 끝에 붙던 것. Word도 목록은 제 문단으로 붙는다)
    // 목록 구조(ul·ol·Word 목록)를 붙일 때만이다. "1. 목적" 같은 보통 글은 문단 가운데에 그대로 들어간다
    transformPasted: (pasted) => {
      // 쪽 넘김(\f) 같은 XML 금지 문자를 붙이는 순간 정리한다 (저장하면 Word·한글이 못 여는 파일이 된다)
      const slice = cleanPastedText(pasted);
      const listStart = pasteReport.listStart;
      pasteReport.listStart = false;
      if (listStart && slice.openStart > 0 && slice.content.firstChild?.type.name === "paragraph") return new Slice(slice.content, 0, slice.openEnd);
      return slice;
    },
    transformPastedHTML: (html) => {
      try {
        const { $from } = view.state.selection;
        let paraPr = "0";
        for (let depth = $from.depth; depth >= 0; depth -= 1) if ($from.node(depth).type.name === "paragraph") { paraPr = $from.node(depth).attrs.paraPr; break; }
        return prepareExternalHtml(html, { header: hdoc.header, baseCp: cmd.currentCp(view.state), basePara: paraPr, docId, report: pasteReport });
      } catch (error) {
        console.warn("[wedocs] 붙인 글의 모양을 옮기지 못해 글만 붙여요.", error);
        return html;
      }
    },
    // 그림 붙여넣기(스크린샷·복사한 그림)와 끌어다 놓기: 그림 파일이면 insertImage와 같은 길로 넣는다.
    // 표·글이 함께 복사된 것(Excel 범위 등)은 글로 붙이도록 그림만 있을 때만 받는다
    handlePaste: (_view, event) => {
      const data = event.clipboardData;
      const file = [...(data?.files || [])].find((item) => isInsertableImageType(item.type));
      if (!file || data.getData("text/plain").trim()) return false;
      event.preventDefault();
      insertImageFile(file);
      return true;
    },
    handleDrop: (dropView, event, _slice, moved) => {
      if (moved) return false;
      const file = [...(event.dataTransfer?.files || [])].find((item) => isInsertableImageType(item.type));
      if (!file) return false;
      event.preventDefault();
      const hit = dropView.posAtCoords({ left: event.clientX, top: event.clientY });
      if (hit) dropView.dispatch(dropView.state.tr.setSelection(TextSelection.near(dropView.state.doc.resolve(hit.pos))));
      insertImageFile(file);
      return true;
    },
    nodeViews: { object: objectNodeView({ store, images, renderObject: format.renderObject, doc: hdoc }) },
    dispatchTransaction(tr) {
      if (afterAi && tr.docChanged && !tr.getMeta("ai")) {
        closeHistory(tr);
        afterAi = false;
      }
      const next = view.state.apply(tr);
      if (next.doc !== view.state.doc) { dirty = true; changeSeq += 1; }
      view.updateState(next);
      refreshCss();
      notify();
    },
  });

  const assertInputFinished = () => {
    if (view.composing) throw new Error("글자 입력을 마친 뒤 다시 시도해 주세요.");
  };
  /** 화면 내용 → 형식 문서 (본문만 다시 쓴다) */
  const sync = () => format.fromEditor(view.state.doc, hdoc, store);

  /** 화면 위치로 부드럽게 넘긴다 */
  const scrollToPos = (pos) => {
    try {
      const dom = view.domAtPos(Math.min(pos + 1, view.state.doc.content.size)).node;
      const el = dom.nodeType === 1 ? dom : dom.parentElement;
      el?.scrollIntoView({ behavior: "smooth", block: "center" });
    } catch {
      // 자리를 못 찾으면 넘기지 않는다
    }
  };

  let flashTimer = 0;
  const insertImageFile = async (file) => {
    try {
      if (file.size > MAX_IMAGE_BYTES) throw new Error(`그림이 너무 커요. ${MAX_IMAGE_BYTES / 1048576}MB 이하로 줄여 주세요.`);
      api.insertImage(new Uint8Array(await file.arrayBuffer()));
    } catch (error) { onNotice(error.message); }
  };
  /**
   * AI 명령 실행.
   * @returns {{ text: string, edited: boolean }}
   */
  const runAi = (name, args = {}) => {
    assertInputFinished();
    sync();
    const candidate = hdoc.cloneForEdit();
    const checkpoint = store.checkpoint();
    const prepareEdit = () => {
    const result = format.runCommand(candidate, name, args);
    if (!result.edited) return { result };
    const next = format.toEditor(candidate, store);
    next.check();
    const old = view.state.doc;
    // 맨 위 블록 단위로 앞뒤에서 같은 것을 걸러 달라진 곳만 갈아 끼운다
    let start = 0;
    while (start < old.childCount && start < next.childCount && shapeOf(old.child(start)) === shapeOf(next.child(start))) start += 1;
    let endOld = old.childCount;
    let endNew = next.childCount;
    while (endOld > start && endNew > start && shapeOf(old.child(endOld - 1)) === shapeOf(next.child(endNew - 1))) {
      endOld -= 1;
      endNew -= 1;
    }
    if (start === endOld && start === endNew) return { result };
    let from = 0;
    for (let i = 0; i < start; i += 1) from += old.child(i).nodeSize;
    let to = from;
    for (let i = start; i < endOld; i += 1) to += old.child(i).nodeSize;
    const nodes = [];
    for (let i = start; i < endNew; i += 1) nodes.push(next.child(i));
    const before = view.state.selection;
    const tr = closeHistory(view.state.tr.replaceWith(from, to, nodes));
    const size = nodes.reduce((sum, node) => sum + node.nodeSize, 0);
    // 표는 바뀐 칸만 칠한다
    const ranges = narrowTableChange(old, start, endOld, nodes, from) || [{ from, to: from + size }];
    tr.setMeta(aiFlashKey, { ranges });
    tr.setMeta("ai", name);
    // 커서는 그대로 둔다. 갈아 끼운 자리 안에 있었을 때만 고친 곳 끝으로 옮긴다
    if (before.from >= from && before.to <= to) {
      try {
        tr.setSelection(TextSelection.near(tr.doc.resolve(Math.min(from + size, tr.doc.content.size)), -1));
      } catch {
        // 그대로 둔다
      }
    }
    return { result, tr, ranges };
    };
    let prepared;
    try { prepared = prepareEdit(); }
    catch (error) { store.rollback(checkpoint); throw error; }
    if (!prepared.tr) { store.rollback(checkpoint); return prepared.result; }
    // 명령 실행과 PM 변환·검증이 끝난 뒤에만 문서와 화면을 한 번에 갱신한다.
    // hdoc의 객체 정체성은 유지하여 그림 캐시·플러그인과 기존 Undo 참조가 살아 있게 한다.
    Object.assign(hdoc, candidate);
    cssVersion = -1;
    const { result, tr, ranges } = prepared;
    view.dispatch(tr);
    afterAi = true;
    scrollToPos(ranges[0].from);
    clearTimeout(flashTimer);
    flashTimer = setTimeout(() => view.dispatch(view.state.tr.setMeta(aiFlashKey, { clear: true }).setMeta("addToHistory", false)), 3200);
    return result;
  };

  /** 표 하나만 바뀌었으면 달라진 칸의 범위 */
  const narrowTableChange = (old, start, endOld, nodes, from) => {
    if (endOld - start !== 1 || nodes.length !== 1) return null;
    const before = old.child(start);
    const after = nodes[0];
    if (before.type.name !== "table" || after.type.name !== "table") return null;
    const cellsOf = (table, base) => {
      const cells = [];
      table.descendants((node, pos) => {
        if (node.type.name === "table_cell") {
          cells.push({ node, pos: base + 1 + pos });
          return false;
        }
        return true;
      });
      return cells;
    };
    const a = cellsOf(before, from);
    const b = cellsOf(after, from);
    // 칸 수가 같으면 달라진 칸만, 행이 늘었으면 같은 칸을 앞뒤에서 걸러 새 칸들만
    let head = 0;
    while (head < a.length && head < b.length && shapeOf(a[head].node) === shapeOf(b[head].node)) head += 1;
    let tail = 0;
    while (tail < a.length - head && tail < b.length - head && shapeOf(a[a.length - 1 - tail].node) === shapeOf(b[b.length - 1 - tail].node)) tail += 1;
    const changed = a.length === b.length ? b.filter((cell, index) => shapeOf(cell.node) !== shapeOf(a[index].node)) : b.slice(head, b.length - tail);
    if (!changed.length) return null;
    return changed.map((cell) => ({ from: cell.pos, to: cell.pos + cell.node.nodeSize }));
  };

  const api = {
    hdoc,
    format: format.id,
    view,
    get header() {
      return hdoc.header;
    },
    get dirty() {
      return dirty;
    },
    page,
      noteCommitted() {
        // 실제 파일을 쓴 순간부터, 현재 snapshot 저장 확인 전에는 이전 clean 상태로 돌아가지 않는다.
        dirty = true;
        notify();
      },
    markSaved(savedVersion) {
        if (savedVersion !== undefined && savedVersion !== changeSeq) { dirty = true; notify(); return false; }
      dirty = false;
      notify();
      return true;
    },
    /** 저장하지 않은 내용이 있는 문서로 (자동 보관본으로 되살린 문서) */
    markChanged() {
      dirty = true;
      changeSeq += 1;
      notify();
    },
    prepareSave() {
      const bytes = api.toBytes();
      return { bytes, version: changeSeq };
    },
    /** 저장할 바이트 */
    toBytes() {
      sync();
      return hdoc.toBytes();
    },
    text() {
      sync();
      return hdoc.text();
    },
    runAi,
    /** 누름틀 목록 (list_fields와 같은 것). 누름틀 채우기 창이 쓰고, 채우기는 runAi("fill_fields")로 한다 */
    fields: () => {
      assertInputFinished();
      sync();
      return format.listFields(hdoc);
    },
    undo(steps = 1) {
      assertInputFinished();
      let count = 0;
      for (let i = 0; i < steps; i += 1) if (undo(view.state, view.dispatch)) count += 1;
      return count;
    },
    redo: () => {
      assertInputFinished();
      return redo(view.state, view.dispatch);
    },
    exec: (command) => {
      const done = command(view.state, view.dispatch, view);
      view.focus();
      return done;
    },
    focus: () => view.focus(),
    /** 쪽 나누기를 다시 잰다 (인쇄 전 등) */
    remeasure: () => remeasure(view),
    layoutInfo: () => layoutInfo(api),
    /** 쪽 k의 자리에서 본문이 놓이는 위·아래 끝 (px). 구역의 용지·여백이나 머리글 높이가 다르면 쪽마다 다르다 */
    bodyArea: (k) => {
      const geometry = page(), inset = running?.inset(k) || { header: 0, footer: 0 };
      return {
        top: (geometry.top + geometry.header + inset.header) / 75,
        bottom: ((running?.tall() || geometry.height) - geometry.bottom - geometry.footer - inset.footer) / 75,
      };
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    commands: {
      bold: toggleFlag("bold"),
      italic: toggleFlag("italic"),
      underline: toggleFlag("underline"),
      strike: toggleFlag("strike"),
    },
    /** 찾기 */
    find(query, index = 0) {
      view.dispatch(view.state.tr.setMeta(findKey, { query, index }).setMeta("addToHistory", false));
      const found = findKey.getState(view.state);
      const match = found.matches[found.index];
      if (match) scrollToPos(match.from);
      return { count: found.matches.length, index: found.index };
    },
    replaceCurrent(replacement) {
      const found = findKey.getState(view.state);
      const match = found.matches[found.index];
      if (!match) return false;
      const marks = view.state.doc.resolve(match.from).marksAcross(view.state.doc.resolve(match.to)) || [];
      const tr = view.state.tr;
      if (replacement) tr.replaceWith(match.from, match.to, schema.text(replacement, marks));
      else tr.delete(match.from, match.to);
      view.dispatch(tr);
      return true;
    },
    replaceAll(replacement) {
      const found = findKey.getState(view.state);
      if (!found.matches.length) return 0;
      const tr = view.state.tr;
      for (const match of [...found.matches].reverse()) {
        const marks = view.state.doc.resolve(match.from).marksAcross(view.state.doc.resolve(match.to)) || [];
        if (replacement) tr.replaceWith(match.from, match.to, schema.text(replacement, marks));
        else tr.delete(match.from, match.to);
      }
      view.dispatch(tr);
      return found.matches.length;
    },
    /** 고른 그림의 배치·자리·크기 (Word 문서, mm). 그림을 고르지 않았으면 null */
    pictureState() {
      if (format.id !== "docx") return null;
      const picked = selectedPicture(view.state);
      const drawing = picked && store.get(picked.node.attrs.xml);
      const info = drawing && pictureInfo(drawing);
      if (!info) return null;
      // 맞춤(가운데 등)·글자처럼인 그림은 화면에서 잰 문단 기준 자리를 보인다
      const measured = info.x === null || info.y === null ? measurePicture(view, picked.pos) : null;
      return { pos: picked.pos, ...info, x: info.x ?? measured?.x ?? null, y: info.y ?? measured?.y ?? null };
    },
    /** 고른 그림 고치기: { layout: "inline"|"front"|"behind", x, y, width, height } (mm) */
    setPicture(patch) {
      assertInputFinished();
      const picked = selectedPicture(view.state);
      return picked ? changePicture(picked.pos, patch) : false;
    },
    /**
     * 고른 그림의 겹침 차례 (Word의 맨 앞으로·앞으로·뒤로·맨 뒤로): "front"|"forward"|"backward"|"back".
     * 같은 층(글 앞/글 뒤)에 뜬 그림끼리 relativeHeight를 다시 매기고, 실행 취소 한 단계. 글자처럼 놓인 그림이면 "inline", 이미 끝이면 "edge"
     */
    arrangePicture(order) {
      assertInputFinished();
      const picked = selectedPicture(view.state);
      const drawing = picked && store.get(picked.node.attrs.xml);
      const anchor = drawing && drawing.children.find((item) => item.name === "wp:anchor");
      if (!anchor) return picked ? "inline" : false;
      const behind = anchor.attrs.behindDoc === "1";
      const group = [];
      view.state.doc.descendants((node, pos) => {
        if (node.type.name !== "object" || node.attrs.kind !== "pic") return;
        const item = store.get(node.attrs.xml)?.children.find((child) => child.name === "wp:anchor");
        if (item && (item.attrs.behindDoc === "1") === behind) group.push({ pos, node, drawing: store.get(node.attrs.xml), height: Number(item.attrs.relativeHeight) || 0 });
      });
      const moves = planZOrder(group.map((item) => item.height), group.findIndex((item) => item.pos === picked.pos), order);
      if (!moves.length) return "edge";
      const tr = view.state.tr;
      for (const { index, z } of moves) {
        const item = group[index];
        tr.setNodeMarkup(item.pos, null, { ...item.node.attrs, xml: store.put(patchDrawing(item.drawing, { relativeHeight: z })) });
      }
      tr.setSelection(NodeSelection.create(tr.doc, picked.pos));
      view.dispatch(tr.scrollIntoView());
      return "ok";
    },
    /** 고른 그림 지우기 */
    deletePicture() {
      const picked = selectedPicture(view.state);
      if (!picked) return false;
      view.dispatch(view.state.tr.delete(picked.pos, picked.pos + picked.node.nodeSize).scrollIntoView());
      view.focus();
      return true;
    },
    /** 그림을 두 번 눌렀을 때 (그림 속성 창) */
    onPictureDialog(listener) {
      pictureDialogListeners.add(listener);
      return () => pictureDialogListeners.delete(listener);
    },
    /** 그림 넣기 (커서 자리에 글자처럼) */
    insertImage(bytesValue) {
      if ((bytesValue?.byteLength ?? bytesValue?.length ?? 0) > MAX_IMAGE_BYTES) throw new Error(`그림이 너무 커요. ${MAX_IMAGE_BYTES / 1048576}MB 이하로 줄여 주세요.`);
      const info = imageInfo(bytesValue);
      if (!info) throw new Error("PNG·JPEG·GIF·BMP 그림만 넣을 수 있어요.");
      const pic = format.newPicture(hdoc, bytesValue, info, bodyWidth(page()));
      const key = store.put(pic);
      const done = api.exec(cmd.insertObject(key, cmd.currentCp(view.state)));
      // Word 문서는 넣은 그림을 바로 골라 그림 메뉴(글 앞으로·글 뒤로·자리·폭)를 보인다 (한글 문서 화면과 같다)
      const at = view.state.selection.from - 1;
      if (done && format.id === "docx" && view.state.doc.nodeAt(at)?.attrs.xml === key) view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, at)));
      return done;
    },
    context,
    destroy() {
      clearTimeout(flashTimer);
      view.destroy();
      style.remove();
      images.dispose();
      running?.dispose();
      document.fonts?.removeEventListener("loadingdone", onFonts);
    },
  };
  return api;
};
