// 문서 탭 하나의 화면: 도구 막대, 쪽으로 나눈 문서, AI 패널, 상태 줄.
// AI(MCP) 부탁은 편집기의 runAi로 넘긴다. HWPX는 rhwp 어댑터, DOCX는 지금 편집기가 맡는다.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { deleteColumn, deleteRow, deleteTable, isInTable, mergeCells, splitCell } from "prosemirror-tables";
import { selectAll } from "prosemirror-commands";
import { NodeSelection, TextSelection } from "prosemirror-state";
import { formatById, formatOfName, stripDocExtension } from "../formats.js";
import { createEditor } from "./editor/editor.js";
import { pageVars } from "./editor/styles.js";
import * as cmd from "./editor/commands.js";
import { insertColumn, insertRow } from "./editor/tableKeys.js";
import Toolbar, { COMMON_FONTS as EDITOR_FONTS } from "./components/Toolbar.jsx";
import ToolBox from "./components/ToolBox.jsx";
import AiPanel from "./components/AiPanel.jsx";
import StartScreen from "./components/StartScreen.jsx";
import FindBar from "./components/FindBar.jsx";
import ShapeDialog from "./components/ShapeDialog.jsx";
import PictureBar from "./components/PictureBar.jsx";
import EditorContextMenu from "./components/EditorContextMenu.jsx";
import FieldsDialog from "./components/FieldsDialog.jsx";
import ChartDialog from "./components/ChartDialog.jsx";
import { SkillsDialog } from "./components/Skills.jsx";
import CheckDialog from "./components/CheckDialog.jsx";
import DesignDialog from "./components/DesignDialog.jsx";
import { chartPng } from "./lib/chartPng.js";
import { normalizeChart } from "../common/chart.js";
import Icon from "./components/Icon.jsx";
import { aiLabel } from "./lib/aiLabels.js";
import { documentPages } from "./print/document.js";
import { showPrintPreview } from "./print/preview.js";
import RhwpTab from "./rhwp/RhwpTab.jsx";
import { saveCurrentDocument } from "./save.js";
import { startDocumentBackup } from "./backup.js";

const api = window.kodocs;
const PT_TO_PX = 96 / 72;
const ZOOMS = [50, 67, 75, 90, 100, 110, 125, 150, 175, 200, 250, 300];
const GAP = 24;

/** 커서 자리의 모양 (도구 막대에 보일 것) */
const lookOf = (editor) => {
  const state = editor.view.state;
  const header = editor.header;
  const cp = cmd.currentCp(state);
  const charPr = header.charPr(cp) || header.charPr(0);
  const fonts = charPr ? header.fontsOf(charPr) : {};
  const { $from } = state.selection;
  let paragraph = null;
  for (let depth = $from.depth; depth >= 0; depth -= 1) {
    if ($from.node(depth).type.name === "paragraph") {
      paragraph = $from.node(depth);
      break;
    }
  }
  const paraPr = header.paraPr(paragraph?.attrs.paraPr ?? 0);
  return {
    size: charPr?.size ?? 10,
    bold: !!charPr?.bold,
    italic: !!charPr?.italic,
    underline: !!charPr?.underline,
    strike: !!charPr?.strike,
    color: /^#[0-9a-f]{6}$/i.test(charPr?.textColor || "") ? charPr.textColor : "#000000",
    font: fonts.hangul || "",
    docFonts: header.fontNames("HANGUL"),
    align: paraPr?.align || "JUSTIFY",
    lineSpacing: paraPr?.lineSpacing.type === "PERCENT" ? paraPr.lineSpacing.value : 160,
    style: Number(paragraph?.attrs.style ?? 0),
    highlight: cmd.selectionHas(state, header, "shadeColor"),
    supscript: !!charPr?.supscript,
    subscript: !!charPr?.subscript,
    list: cmd.listKind(state),
    // 표 도구: 커서가 표 안일 때 보이고, 합치기는 칸을 여러 개 골랐을 때, 나누기는 합친 칸에서만
    inTable: isInTable(state),
    cellBlock: isInTable(state) && mergeCells(state),
    merged: isInTable(state) && splitCell(state),
    canUndo: true,
    // Word 문서에서 그림 하나를 골랐으면 그 배치·자리·크기 (그림 메뉴, 오른쪽 클릭 메뉴)
    picture: editor.pictureState?.() || null,
  };
};

const IS_MAC = /Mac|iPhone|iPad/.test(navigator.userAgentData?.platform || navigator.platform || "");
// 누름틀 채우기 창이 다루는 필드 (HWPX 누름틀, Word의 글·서식 있는 글 콘텐츠 컨트롤). 하이퍼링크·날짜 같은 필드는 뺀다
const FILLABLE_FIELDS = new Set(["CLICK_HERE", "text", "richText"]);
/** 누름틀 목록이 그대로인지 견줄 지문 (id·종류·이름·안내·지금 글) */
const fieldsSignature = (fields) => fields.map((field) => JSON.stringify([field.id, field.type, field.name, field.direction, field.text])).join("\n");

/** 커서가 든 문단 */
const currentParagraph = (state) => {
  const { $from } = state.selection;
  for (let depth = $from.depth; depth >= 0; depth -= 1) if ($from.node(depth).type.name === "paragraph") return $from.node(depth);
  return null;
};

/**
 * 오른쪽 클릭 메뉴의 잘라내기·복사·붙여넣기. 데스크톱은 앱이 진짜 글쇠처럼 보내고(webContents.cut 등),
 * 웹판은 브라우저가 허락하는 길(복사·잘라내기는 execCommand, 붙여넣기는 클립보드 읽기)을 쓴다.
 */
const clipboardAction = async (editor, action, flash) => {
  editor?.focus();
  if (api.clipboard) return api.clipboard(action);
  if (action !== "paste") return document.execCommand(action);
  try {
    const items = await navigator.clipboard.read();
    const html = items.find((item) => item.types.includes("text/html"));
    if (html) return editor.view.pasteHTML(await (await html.getType("text/html")).text());
    const text = items.find((item) => item.types.includes("text/plain"));
    if (text) return editor.view.pasteText(await (await text.getType("text/plain")).text());
  } catch { /* 브라우저가 클립보드 읽기를 막았다 */ }
  flash("붙여넣기는 Ctrl+V를 눌러 주세요.");
  return null;
};

const errorPayload = (error) => ({ error: { message: error?.message || String(error), code: error?.name === "AbortError" ? "CANCELLED" : error?.name === "OpError" ? "OP" : "APP" } });

/** 문서 화면 (편집기를 품는다) */
const DocView = ({ bytes, format, reveal, zoom, onZoom, onReady, onLook, onDirty, onContextMenu, onPictureDialog, onArrange, onNotice, modalOpen }) => {
  const mountRef = useRef(null);
  const workspaceRef = useRef(null);
  const [editor, setEditor] = useState(null);
  const [picture, setPicture] = useState(null);
  const [pages, setPages] = useState({ pages: 1, stride: 0, height: 0 });

  useEffect(() => {
    let instance;
    try {
      instance = createEditor(mountRef.current, {
        bytes,
        format,
        gap: () => GAP,
        onNotice: (message) => onNotice?.(message),
        onChange: ({ dirty }) => onDirty(dirty),
        onPages: (info) => setPages((current) => (current.pages === info.pages && current.stride === info.stride && JSON.stringify(current.papers || null) === JSON.stringify(info.papers || null) ? current : info)),
      });
    } catch (error) {
      // 열기 검사를 지나도 속이 깨진 문서는 화면 전체가 멈추지 않게 알리고 이 탭만 비워 둔다
      console.warn("[wedocs] 문서를 열지 못했어요.", error);
      onNotice?.(`문서를 열지 못했어요. ${error?.message || ""}`.trim());
      return undefined;
    }
    setEditor(instance);
    onReady(instance);
    const publish = () => {
      const current = lookOf(instance);
      onLook(current);
      setPicture((before) => (JSON.stringify(before) === JSON.stringify(current.picture) ? before : current.picture));
    };
    publish();
    const unsubscribe = instance.subscribe(publish);
    const offPicture = instance.onPictureDialog?.(() => onPictureDialog?.());
    if (reveal) {
      instance.view.dom.classList.add("is-reveal");
      setTimeout(() => instance.view.dom.classList.remove("is-reveal"), 4000);
    }
    instance.focus();
    return () => {
      unsubscribe();
      offPicture?.();
      instance.destroy();
    };
    // 문서 바이트가 바뀔 때만 새로 만든다
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bytes]);

  // 오른쪽 클릭: 앱의 편집 메뉴 (브라우저 기본 메뉴 대신)
  useEffect(() => {
    const dom = editor?.view.dom;
    if (!dom) return undefined;
    const open = (event) => {
      event.preventDefault();
      // 고른 범위 밖을 누르면 그 자리로 커서를 옮긴다 (한글·Word처럼 누른 칸·문단에 메뉴가 듣는다)
      const view = editor.view, hit = view.posAtCoords({ left: event.clientX, top: event.clientY });
      const { from, to } = view.state.selection;
      // 그림 위면 그 그림을 고른다 (메뉴에 글 앞으로·글 뒤로·그림 속성이 보인다)
      const pictureDom = event.target.closest?.(".hwp-pic");
      let picturePos = null;
      if (pictureDom) {
        try {
          const at = view.posAtDOM(pictureDom, 0);
          picturePos = [at, at - 1].find((pos) => pos >= 0 && view.state.doc.nodeAt(pos)?.attrs.kind === "pic") ?? null;
        } catch { picturePos = null; }
      }
      if (picturePos !== null) view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, picturePos)));
      else if (hit && (hit.pos < from || hit.pos > to)) view.dispatch(view.state.tr.setSelection(TextSelection.near(view.state.doc.resolve(hit.pos))));
      onContextMenu?.({ x: event.clientX, y: event.clientY });
    };
    dom.addEventListener("contextmenu", open);
    return () => dom.removeEventListener("contextmenu", open);
  }, [editor, onContextMenu]);

  // Ctrl+휠: 배율
  useEffect(() => {
    const el = workspaceRef.current;
    const onWheel = (event) => {
      if (!event.ctrlKey) return;
      event.preventDefault();
      onZoom((current) => (event.deltaY < 0 ? ZOOMS.find((step) => step > current) : [...ZOOMS].reverse().find((step) => step < current)) ?? current);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [onZoom]);

  const page = editor?.page();
  const vars = page ? pageVars(page) : {};
  const pageWidth = page ? (page.width / 100) * PT_TO_PX : 794;
  const pageHeight = page ? (page.height / 100) * PT_TO_PX : 1123;
  const stride = pages.stride || pageHeight + GAP;
  const totalHeight = pages.pages * stride - GAP;
  const scale = zoom / 100;
  // 구역마다 용지가 다른 Word 문서: 넓은 쪽(가로 쪽)에 맞춰 자리를 잡고 쪽들을 가운데로 맞춘다
  const fullWidth = Math.max(pageWidth, ...(pages.papers || []).map((paper) => paper.width));

  // 편집기 생성 직후에는 용지 여백 변수가 아직 DOM에 없다. 변수를 적용한 뒤
  // 다시 재야 첫 판의 빈 칸 높이에 위 여백이 중복으로 들어가지 않는다.
  useLayoutEffect(() => {
    editor?.remeasure();
  }, [editor]);

  // 인쇄용 용지 크기
  useLayoutEffect(() => {
    if (!page) return undefined;
    const style = document.createElement("style");
    style.textContent = `@page{size:${page.width / 100}pt ${page.height / 100}pt;margin:0}`;
    document.head.appendChild(style);
    return () => style.remove();
  }, [page?.width, page?.height]);

  return (
    <div className="workspace" ref={workspaceRef}>
      <div className="zoom-box" style={{ width: fullWidth * scale, height: totalHeight * scale }}>
        <div className="kodocs" style={{ ...vars, left: ((fullWidth - pageWidth) / 2) * scale, transform: scale === 1 ? "none" : `scale(${scale})`, width: pageWidth }}>
          <div className="sheets" aria-hidden="true">
            {Array.from({ length: pages.pages }, (_, index) => {
              const paper = pages.papers?.[index];
              return (
                <div key={index} className="sheet" style={{ top: index * stride, height: paper?.height ?? pageHeight, ...(paper && { left: paper.x, right: "auto", width: paper.width }) }}>
                  <span className="sheet-number">{index + 1}</span>
                </div>
              );
            })}
          </div>
          <div ref={mountRef} className="mount" style={{ minHeight: totalHeight }} />
        </div>
      </div>
      {editor && picture && !modalOpen && <PictureBar editor={editor} picture={picture} onOpenDialog={() => onPictureDialog?.()} onArrange={onArrange} />}
    </div>
  );
};

const App = () => {
  const [mode, setMode] = useState("loading");
  const [doc, setDoc] = useState(null); // { bytes, format, reveal, key }
  const [legacyHwpx, setLegacyHwpx] = useState(() => localStorage.getItem("kodocs.legacyHwpx") === "true");
  const [name, setName] = useState("");
  const [filePath, setFilePath] = useState(null);
  // 옛 HWP를 HWPX로 바꿔 연 문서면 "hwp" (저장하면 새 HWPX 파일이 되고, 그 뒤로는 null)
  const [importedFrom, setImportedFrom] = useState(null);
  const [recentFiles, setRecentFiles] = useState([]);
  const [look, setLook] = useState(null);
  const [dirty, setDirty] = useState(false);
  const setDocumentDirty = useCallback((value) => {
    // React 화면 갱신을 기다리지 않는다. 직후 닫기 요청도 변경 내용을 알아야 한다.
    api.setDirty(!!value);
    setDirty(!!value);
  }, []);
  const [zoom, setZoomState] = useState(100);
  const [findOpen, setFindOpen] = useState(null); // null | "find" | "replace"
  // Word 문서의 글자 모양·문단 모양·셀 테두리/배경 창 { kind, initial }, 오른쪽 클릭 메뉴 { x, y }
  const [shapeDialog, setShapeDialog] = useState(null);
  const [contextMenu, setContextMenu] = useState(null);
  const closeContextMenu = useCallback(() => setContextMenu(null), []);
  // 누름틀 채우기 창 { fields } (두 형식 모두)
  const [fieldsDialog, setFieldsDialog] = useState(null);
  // 그래프 넣기 창 (두 형식 모두): true면 열림
  const [chartDialog, setChartDialog] = useState(false);
  // 스킬은 PC 설치형에만 있다 (웹판은 api.skills가 없다)
  const [skills, setSkills] = useState(null);
  const [skillsOpen, setSkillsOpen] = useState(false);
  const [checkOpen, setCheckOpen] = useState(false);
  const [designOpen, setDesignOpen] = useState(false);
  // 창(글자 모양·문단 모양·셀 테두리/배경·누름틀 채우기)이 떠 있는 동안 문서는 키 입력·초점을 받지 않는다.
  // AI가 그사이 문서를 고쳐 다시 실어도(rhwp) 초점이 문서로 넘어가 창에서 치던 글이 창 뒤 본문에 들어가지 않게 한다
  const modalOpen = !!(shapeDialog || fieldsDialog || chartDialog || skillsOpen || checkOpen || designOpen);
  useEffect(() => {
    const area = document.querySelector(".doc-area > .workspace, .doc-area > .rhwp-workspace");
    if (!area) return undefined;
    area.inert = modalOpen;
    return () => { area.inert = false; };
  }, [modalOpen, doc?.key]);
  const [aiOpen, setAiOpen] = useState(false);
  // 기본 도구 상자 (한글처럼 기본은 펴 둔다). 접은 상태는 이 PC(브라우저)에 기억한다
  const [toolboxOpen, setToolboxOpen] = useState(() => { try { return localStorage.getItem("kodocs.toolbox") !== "closed"; } catch { return true; } });
  const toggleToolbox = useCallback(() => setToolboxOpen((open) => {
    try { localStorage.setItem("kodocs.toolbox", open ? "closed" : "open"); } catch { /* 저장소를 못 쓰면 이번 창에서만 */ }
    return !open;
  }), []);
  const [aiConnected, setAiConnected] = useState(false);
  const [aiFolders, setAiFolders] = useState([]);
  const [aiLog, setAiLog] = useState([]);
  const [aiBusy, setAiBusy] = useState(null); // { label } 또는 null
  const printBusy = useRef(false);
  const savingRef = useRef(null);
  const aiControllers = useRef(new Map());
  const [notice, setNotice] = useState(null);
  const editorRef = useRef(null);
  const marginGuidesRef = useRef(true);
  const loadIdRef = useRef(undefined);
  const busyTimer = useRef(0);
  const nameRef = useRef("");
  nameRef.current = name;
  const filePathRef = useRef(null);
  filePathRef.current = filePath;
  // 자동 보관본으로 되살린 문서면 그 보관본을 남긴 때
  const restoredRef = useRef(null);
  const preservedDirtyRef = useRef(false);
  // 편집기 내용이 바뀐 횟수 (자동 보관할 것이 있는지 본다)
  const changesRef = useRef(0);
  // 이번에 연 문서가 고친 내용이 있는 채였나 (자동 보관본을 지울지)
  const backedRef = useRef(false);

  const setZoom = useCallback((value) => {
    setZoomState((current) => {
      const next = Math.max(30, Math.min(400, Math.round(typeof value === "function" ? value(current) : value)));
      api.setZoom(next);
      return next;
    });
  }, []);

  const flash = useCallback((message, kind = "info", duration = 0) => {
    setNotice({ message, kind, duration, id: Date.now() });
  }, []);
  useEffect(() => {
    if (!notice) return undefined;
    const timer = setTimeout(() => setNotice(null), notice.duration || (notice.kind === "error" ? 6000 : 2600));
    return () => clearTimeout(timer);
  }, [notice]);

  const cancelPendingAi = useCallback((message) => {
    for (const [id, controller] of aiControllers.current) {
      api.answerAi(id, { error: { message, code: "CANCELLED" } });
      controller.abort();
    }
    aiControllers.current.clear();
    clearTimeout(busyTimer.current);
    setAiBusy(null);
  }, []);

  const setup = useCallback((payload) => {
    if (!payload) return;
    cancelPendingAi("다른 문서를 열어 앞선 AI 부탁을 취소했어요.");
    loadIdRef.current = payload.loadId;
    setRecentFiles(payload.recentFiles || []);
    setZoomState(payload.zoom || 100);
    marginGuidesRef.current = payload.showMarginGuides !== false;
    setAiConnected(!!payload.aiConnected);
    setAiFolders(payload.aiFolders || []);
    setFilePath(payload.filePath || null);
    setName(payload.name || "");
    setImportedFrom(payload.importedFrom || null);
    restoredRef.current = payload.restoredAt || null;
    preservedDirtyRef.current = false;
    editorRef.current = null;
    window.__kodocsEditor = null;
    setLook(null);
    setLegacyHwpx(localStorage.getItem("kodocs.legacyHwpx") === "true");
    const format = formatById(payload.format || formatOfName(payload.filePath || payload.name)?.id).id;
    if (payload.bytes) {
      setDoc({ bytes: payload.bytes, format, losses: payload.losses || 0, reveal: payload.reveal, key: Date.now() });
      setMode("doc");
      if (payload.importedFrom) {
        const lost = payload.losses ? ` 다만 ${payload.losses}군데는 그대로 옮기지 못했을 수 있어요.` : "";
        setNotice({ message: `옛 HWP 문서를 HWPX로 바꿔 열었어요. 저장하면 원본은 그대로 두고 새 HWPX 파일로 저장해요.${lost}`, kind: "info", duration: 7000, id: Date.now() });
      }
    } else if (payload.newDocument) {
      setDoc({ bytes: formatById(format).createBlank().toBytes({ touch: false }), format, reveal: false, key: Date.now() });
      setMode("doc");
    } else {
      setMode("start");
      api.ready(false, payload.loadId);
    }
    if (payload.recoveryNotice) setNotice({ ...payload.recoveryNotice, duration: 8000, id: Date.now() });
  }, [cancelPendingAi]);

  useEffect(() => {
    api.getInitialDocument().then(setup);
    const offs = [
      api.on("doc:load", setup),
      api.on("app:recent", setRecentFiles),
      api.on("view:settings", ({ showMarginGuides }) => {
        marginGuidesRef.current = showMarginGuides !== false;
        if (editorRef.current?.engine === "rhwp") editorRef.current.command("view:marginGuides", marginGuidesRef.current).catch((error) => flash(error.message, "error"));
      }),
      // 메인 프로세스가 띄우는 잠깐 알림 (Claude Code를 열었어요 등)
      api.on("app:notice", ({ message, kind } = {}) => message && setNotice({ message, kind: kind || "info", duration: 0, id: Date.now() })),
      api.on("ai:settings", (settings) => {
        if (settings.aiFolders) setAiFolders(settings.aiFolders);
        if (settings.aiConnected !== undefined) setAiConnected(settings.aiConnected);
      }),
    ];
    return () => offs.forEach((off) => off());
  }, [setup, flash]);

  // ── 자동 보관 ──
  // 입력이 잠잠하면 자동 보관한다. 큰 문서는 다음 보관 간격을 늘린다.
  // 저장하거나 고친 내용이 없어지면 지운다.
  useEffect(() => {
    if (!api.backup) return undefined;
    if (!dirty) {
      // 고친 내용이 있다가 없어졌을 때만 지운다 (되살린 문서를 열자마자 보관본을 지우지 않게)
      if (backedRef.current) api.backup(null);
      backedRef.current = false;
      return undefined;
    }
    backedRef.current = true;
    return startDocumentBackup({
      getEditor: () => editorRef.current,
      getChanges: () => changesRef.current,
      write: (backup) => api.backup({ ...backup, losses: editorRef.current?.backupLosses ?? doc?.losses ?? 0 }),
    });
  }, [dirty, doc]);

  // ── 저장 ──
  const saveDocument = useCallback(
    async ({ saveAs = false, target = null, signal, aiRequestId } = {}) => {
      try {
        const result = await saveCurrentDocument({
          getEditor: () => editorRef.current,
          signal,
          write: ({ bytes, format }) => api.save({ bytes, saveAs, target, format, aiRequestId, suggestedName: stripDocExtension(nameRef.current) }),
          onCommitted: (saved) => {
            setFilePath(saved.filePath);
            setName(saved.name);
            setImportedFrom(null);
          },
        });
        if (!result) return null;
        if (result.error) flash(result.error, "error");
        else if (result.warning) flash(`파일은 저장했지만 편집 상태를 확인하지 못했어요. ${result.warning}`, "error");
        else if (result.pendingChanges) flash("파일을 저장했어요. 저장하는 동안 고친 내용은 아직 저장하지 않았어요.", "info", 6000);
        else flash(`저장했어요: ${result.name}`);
        return result;
      } catch (error) {
        if (signal?.aborted) throw error;
        flash(`저장하지 못했어요: ${error.message}`, "error");
        return { error: error.message };
      }
    },
    [flash]
  );
  const save = useCallback((options) => {
    // 서로 다른 save_as·취소 신호를 앞선 저장 결과 하나로 합치지 않는다.
    const pending = (savingRef.current || Promise.resolve()).catch(() => {}).then(() => saveDocument(options));
    savingRef.current = pending;
    const clear = () => { if (savingRef.current === pending) savingRef.current = null; };
    pending.then(clear, clear);
    return pending;
  }, [saveDocument]);

  useEffect(
    () =>
      api.on("app:close-request", async () => {
        const result = await save();
        api.answerClose(!!result && !result.error && !result.pendingChanges && !editorRef.current?.dirty);
      }),
    [save]
  );

  // ── 인쇄·PDF ──
  const previewPrint = useCallback(async (primary) => {
    if (printBusy.current) return;
    printBusy.current = true;
    try {
      const load = () => documentPages(editorRef.current);
      return await showPrintPreview({
        source: await load(), reload: load, title: nameRef.current, primary,
        onPrint: () => api.print(),
        onExportPdf: () => api.exportPdf({ suggestedName: stripDocExtension(nameRef.current) }),
      });
    } catch (error) {
      flash(error.message || "인쇄를 준비하지 못했어요.", "error");
    } finally {
      printBusy.current = false;
    }
  }, [flash]);

  // ── 메뉴·도구 막대 명령 ──
  const runCommand = useCallback(
    async (command, value) => {
      const editor = editorRef.current;
      if (command === "view:toolbox") return toggleToolbox();
      if (command === "view:legacyHwpx" && editor?.format === "hwpx") {
        try {
          cancelPendingAi("편집기를 바꾸어 AI 부탁을 취소했어요.");
          const bytes = await (editor.legacyBytes ? editor.legacyBytes() : editor.toBytes());
          if (!bytes) return null;
          preservedDirtyRef.current = editor.dirty;
          editorRef.current = null;
          window.__kodocsEditor = null;
          setLook(null);
          setLegacyHwpx((current) => {
            localStorage.setItem("kodocs.legacyHwpx", String(!current));
            return !current;
          });
          setDoc((current) => ({ ...current, bytes, key: Date.now() }));
          setFindOpen(null);
        } catch (error) { flash(`편집기를 바꾸지 못했어요: ${error.message}`, "error"); }
        return null;
      }
      // 한글 문서의 잘라내기·복사·붙여넣기 단추: 데스크톱은 편집 메뉴처럼 Electron이 문서 칸(rhwp 입력 칸)에 한다.
      // 웹판의 붙여넣기는 브라우저가 막으므로(document.execCommand("paste")) Ctrl+V를 알린다. 잘라내기·복사는 rhwp 명령으로 된다
      if (editor?.engine === "rhwp" && ["edit:cut", "edit:copy", "edit:paste"].includes(command)) {
        const action = command.split(":")[1];
        if (api.clipboard) { await editor.focus(); return api.clipboard(action); }
        if (action === "paste") { flash("붙여넣기는 Ctrl+V를 눌러 주세요."); return null; }
        try { return await editor.command(command); }
        catch (error) { flash(error.message, "error"); return null; }
      }
      if (command === "file:open") return api.openDialog();
      if (command === "file:new") return api.newDocument("hwpx");
      if (editor?.engine === "rhwp" && !["save", "saveAs", "print", "exportPdf", "edit:undo", "edit:redo", "ai:log", "ai:skills", "doc:check", "insert:design", "help:shortcuts", "edit:fillFields", "insert:chart"].includes(command)) {
        try {
          const result = await editor.command(command, value);
          // 그림 메뉴 명령은 그림을 고르지 않았으면 rhwp가 꺼 둔다. 왜 안 되는지 알린다
          if (command.startsWith("picture:") && result?.ok === false) flash("그림을 먼저 눌러 고르세요.");
          return result;
        }
        catch (error) { flash(error.message, "error"); return null; }
      }
      const header = editor?.header;
      const exec = (fn) => editor && editor.exec(fn);
      switch (command) {
        case "save":
          return save();
        case "saveAs":
          return save({ saveAs: true });
        case "print":
          return previewPrint("print");
        case "exportPdf":
          return previewPrint("pdf");
        case "edit:undo":
        case "edit:redo":
          try { return await (command === "edit:undo" ? editor?.undo() : editor?.redo()); }
          catch (error) { flash(error.message, "error"); return null; }
        case "edit:selectAll":
          return exec(selectAll);
        case "edit:fillFields": {
          if (!editor?.fields) return null;
          try {
            const all = await editor.fields();
            // 창에는 글을 넣는 누름틀(HWPX 누름틀, Word의 글 콘텐츠 컨트롤)만 보인다. #번호는 전체 목록의 차례다
            const entries = all.map((field, index) => ({ field, index })).filter(({ field }) => FILLABLE_FIELDS.has(field.type));
            if (!entries.length) return flash("이 문서에는 누름틀이 없어요.");
            return setFieldsDialog({ entries, signature: fieldsSignature(all) });
          } catch (error) { flash(error.message, "error"); return null; }
        }
        case "insert:chart":
          return editor ? setChartDialog(true) : null;
        case "edit:cut":
        case "edit:copy":
        case "edit:paste":
          return clipboardAction(editor, command.split(":")[1], flash);
        case "format:charShape": {
          if (!editor) return null;
          const current = lookOf(editor);
          return setShapeDialog({ kind: "char", fonts: [...new Set([...current.docFonts, ...EDITOR_FONTS])],
            initial: { font: current.font, size: current.size, bold: current.bold, italic: current.italic, underline: current.underline, strike: current.strike, color: current.color } });
        }
        case "format:paraShape": {
          if (!editor) return null;
          const paraPr = header.paraPr(currentParagraph(editor.view.state)?.attrs.paraPr ?? 0) || {};
          const indent = paraPr.indent || 0;
          return setShapeDialog({ kind: "para", initial: { align: paraPr.align || "JUSTIFY", left: (paraPr.left || 0) / 100,
            firstLine: indent > 0 ? "indent" : indent < 0 ? "hanging" : "normal", firstAmount: Math.abs(indent) / 100,
            lineSpacing: paraPr.lineSpacing?.type === "PERCENT" ? paraPr.lineSpacing.value : 160, prev: (paraPr.prev || 0) / 100, next: (paraPr.next || 0) / 100 } });
        }
        case "picture:props": {
          const picture = editor?.pictureState?.();
          if (!picture) return flash("그림을 먼저 눌러 고르세요.");
          return setShapeDialog({ kind: "picture", initial: { layout: picture.layout, x: picture.x ?? 0, y: picture.y ?? 0, width: picture.width, height: picture.height, keepRatio: true } });
        }
        case "picture:inline":
        case "picture:front":
        case "picture:behind": {
          if (!editor?.pictureState?.()) return flash("그림을 먼저 눌러 고르세요.");
          try { return editor.setPicture({ layout: command.split(":")[1] }); }
          catch (error) { flash(error.message, "error"); return null; }
        }
        // 겹침 순서 (Word 문서): 한글 문서는 위 rhwp 길로 간다
        case "picture:bringFront":
        case "picture:forward":
        case "picture:backward":
        case "picture:sendBack": {
          if (!editor?.pictureState?.()) return flash("그림을 먼저 눌러 고르세요.");
          const order = { "picture:bringFront": "front", "picture:forward": "forward", "picture:backward": "backward", "picture:sendBack": "back" }[command];
          try {
            const result = editor.arrangePicture(order);
            if (result === "inline") flash("글자처럼 놓인 그림은 겹침 순서가 없어요. 글 앞으로·글 뒤로 바꾸면 겹쳐 놓을 수 있어요.");
            else if (result === "edge") flash(order === "front" || order === "forward" ? "이미 가장 앞에 있어요." : "이미 가장 뒤에 있어요.");
            return result;
          } catch (error) { flash(error.message, "error"); return null; }
        }
        // 그림 지우기: Word 문서는 고른 그림을 지우고, 한글 문서는 rhwp 명령으로 간다 (위 rhwp 길)
        case "picture:delete": {
          if (!editor?.pictureState?.()) return flash("그림을 먼저 눌러 고르세요.");
          return editor.deletePicture();
        }
        case "table:border-each": {
          const cell = editor && cmd.currentCellLook(editor.view.state, header);
          if (!cell) return flash("셀 테두리/배경은 표 칸 안에서 쓸 수 있어요.");
          return setShapeDialog({ kind: "cell", initial: { border: "keep", useFill: !!cell.fill, fill: cell.fill || "#FFFF99" } });
        }
        case "edit:find":
          return setFindOpen("find");
        case "edit:replace":
          return setFindOpen("replace");
        case "format:bold":
        case "format:italic":
        case "format:underline":
        case "format:strike":
          return exec(cmd.toggleFlag(header, command.split(":")[1]));
        case "format:grow":
          return exec(cmd.growFont(header, 1));
        case "format:shrink":
          return exec(cmd.growFont(header, -1));
        case "format:indent":
          return exec(cmd.indent(header, 1));
        case "format:outdent":
          return exec(cmd.indent(header, -1));
        case "align:left":
        case "align:center":
        case "align:right":
        case "align:justify":
          return exec(cmd.setAlign(header, command.split(":")[1]));
        case "style":
          return exec(cmd.applyStyle(header, value));
        case "font":
          return exec(cmd.setCharStyle(header, { font: value }));
        case "size":
          return exec(cmd.setCharStyle(header, { size: value }));
        case "color":
          return exec(cmd.setCharStyle(header, { color: value }));
        case "lineSpacing":
          return exec(cmd.setLineSpacing(header, value));
        case "format:highlight":
          return exec(cmd.toggleHighlight(header, value || cmd.HIGHLIGHT));
        case "format:superscript":
          return exec(cmd.toggleScript(header, "supscript"));
        case "format:subscript":
          return exec(cmd.toggleScript(header, "subscript"));
        case "list:bullet":
        case "list:number":
          return exec(cmd.toggleList(header, command.split(":")[1]));
        case "insert:table":
          return exec(cmd.insertTable(editor.context, value?.rows || 3, value?.cols || 3));
        case "insert:image": {
          const picked = await api.pickImage();
          if (!picked) return null;
          try {
            return editor.insertImage(picked.bytes);
          } catch (error) {
            flash(error.message, "error");
            return null;
          }
        }
        case "insert:pageBreak":
          return exec(cmd.pageBreak);
        case "insert:lineBreak":
          return exec(cmd.lineBreak);
        // 새 줄·칸은 옆 칸의 테두리·너비·여백을 이어받는다 (editor/tableKeys.js)
        case "table:rowBefore":
          return exec(insertRow("before"));
        case "table:rowAfter":
          return exec(insertRow("after"));
        case "table:colBefore":
          return exec(insertColumn("before"));
        case "table:colAfter":
          return exec(insertColumn("after"));
        case "table:deleteRow":
          return exec(deleteRow);
        case "table:deleteCol":
          return exec(deleteColumn);
        case "table:delete":
          return exec(deleteTable);
        case "table:merge":
          return exec(mergeCells);
        case "table:split":
          return exec(splitCell);
        case "table:props":
          return flash("표/셀 속성 창은 한글 문서에서 쓸 수 있어요. 이 편집기는 표 팝오버의 칸 안 여백을 써 주세요.");
        case "table:padding:normal":
        case "table:padding:roomy":
        case "table:padding:wide":
          return exec(cmd.setCellPadding(cmd.CELL_PADDINGS[command.split(":")[2]]));
        case "zoom:in":
          return setZoom((current) => ZOOMS.find((step) => step > current) ?? current);
        case "zoom:out":
          return setZoom((current) => [...ZOOMS].reverse().find((step) => step < current) ?? current);
        case "zoom:reset":
          return setZoom(100);
        case "zoom:width": {
          const workspace = document.querySelector(".workspace");
          const page = editor?.page();
          if (workspace && page) setZoom(((workspace.clientWidth - 64) / ((page.width / 100) * PT_TO_PX)) * 100);
          return null;
        }
        case "zoom:page": {
          // 쪽 하나가 화면에 다 들어오게 (폭·높이 가운데 작은 쪽에 맞춘다)
          const workspace = document.querySelector(".workspace");
          const page = editor?.page();
          if (workspace && page) setZoom(Math.min((workspace.clientWidth - 64) / ((page.width / 100) * PT_TO_PX), (workspace.clientHeight - 48) / ((page.height / 100) * PT_TO_PX)) * 100);
          return null;
        }
        case "ai:log":
          return setAiOpen(true);
        case "insert:design":
          return editor ? setDesignOpen(true) : null;
        case "doc:check":
          return editor ? setCheckOpen(true) : null;
        case "ai:skills":
          if (!api.skills) return null;
          // 내 스킬 폴더에서 직접 고친 것도 보이게 열 때마다 다시 읽는다
          api.skills.list().then(setSkills, () => {});
          return setSkillsOpen(true);
        case "help:shortcuts":
          return flash("Ctrl+B 굵게 · Ctrl+I 기울임 · Ctrl+U 밑줄 · Ctrl+Enter 쪽 나누기 · Shift+Enter 줄 바꿈 · Ctrl+]·[ 글자 크기 · Ctrl+Shift+L/C/R/M 정렬 (Word 문서는 Ctrl+L/E/R/J도) · Ctrl+F 찾기 · Ctrl+H 찾아 바꾸기 · Alt+N 새 문서 · 한글 문서: Alt+L 글자 모양 · Alt+T 문단 모양 · F6 스타일 · Ctrl+1~9 스타일 적용 · Alt+C 모양 복사 · Alt+G 찾아가기 · Alt+F10 문자표 · F7 편집 용지 · 표: Ctrl+Enter 줄 넣기 · Ctrl+Backspace 줄 지우기 · F5 칸 고르기(Shift+방향키로 넓히기) · Ctrl+방향키 칸 크기 · 고른 칸에서 M 합치기·S 나누기, 한글 문서는 L 테두리·C 하나처럼 테두리·P 셀 속성·H 높이 같게·W 너비 같게 · 그림: 두 번 눌러 개체 속성, 오른쪽 클릭으로 글 앞으로·글 뒤로 (띄운 그림은 끌어 옮겨요)");
        default:
          return null;
      }
    },
    [cancelPendingAi, save, setZoom, previewPrint, flash, toggleToolbox]
  );

  useEffect(() => api.on("menu:command", (command) => runCommand(command)), [runCommand]);

  /** 누름틀 채우기 창: AI의 fill_fields를 그대로 한 번 (실행 취소 한 단계) */
  const fillFields = useCallback(async (values, signature) => {
    const editor = editorRef.current;
    if (!editor) return;
    try {
      if (Object.keys(values).length) {
        // 창을 연 동안 AI가 누름틀을 넣거나 지웠으면 #번호가 다른 칸을 가리킨다. 채우지 않고 알린다
        if (fieldsSignature(await editor.fields()) !== signature) {
          flash("창을 연 뒤 문서의 누름틀이 바뀌었어요. 아무것도 채우지 않았어요. 누름틀 채우기를 다시 열어 주세요.", "error");
          editor.focus();
          return;
        }
        const result = await editor.runAi("fill_fields", { values });
        flash(result?.text || "누름틀을 채웠어요.");
      }
    } catch (error) { flash(error.message, "error"); }
    editor.focus();
  }, [flash]);

  /** 그래프 창에서 만든 차트: PNG 그림으로 바꿔 커서 자리에 넣는다 (실행 취소 한 단계) */
  const applyChart = useCallback(async (spec) => {
    const editor = editorRef.current;
    setChartDialog(false);
    if (!editor) return;
    try {
      const result = await editor.insertImage(await chartPng(spec));
      if (result?.ok === false) flash(result.message || "지금은 그래프를 넣을 수 없어요.", "error");
    } catch (error) { flash(error.message, "error"); }
    editor.focus();
  }, [flash]);

  /** 글자 모양·문단 모양·셀 테두리/배경 창에서 고른 값: 바꾼 것만 서식 명령 한 번으로 (실행 취소 한 단계) */
  const applyShape = useCallback(({ kind, initial }, values) => {
    const editor = editorRef.current;
    if (!editor?.header) return;
    const header = editor.header;
    const changed = (key) => String(values[key]) !== String(initial[key]);
    const number = (key) => Number(values[key]);
    let command = null;
    if (kind === "char") {
      const patch = {};
      for (const key of ["bold", "italic", "underline", "strike"]) if (changed(key)) patch[key] = !!values[key];
      if (changed("font") && values.font) patch.font = values.font;
      if (changed("size") && number("size") >= 1) patch.size = Math.min(200, number("size"));
      if (changed("color")) patch.color = values.color;
      if (Object.keys(patch).length) command = cmd.setCharStyle(header, patch);
    } else if (kind === "para") {
      const patch = {};
      if (changed("align")) patch.align = values.align;
      if (changed("left")) patch.left = Math.max(0, Math.round(number("left") * 100));
      if (changed("firstLine") || changed("firstAmount")) {
        const amount = Math.max(0, Math.round(number("firstAmount") * 100));
        patch.indent = values.firstLine === "indent" ? amount : values.firstLine === "hanging" ? -amount : 0;
      }
      if (changed("lineSpacing") && number("lineSpacing") > 0) patch.lineSpacing = Math.round(number("lineSpacing"));
      if (changed("prev")) patch.prev = Math.max(0, Math.round(number("prev") * 100));
      if (changed("next")) patch.next = Math.max(0, Math.round(number("next") * 100));
      if (Object.keys(patch).length) command = cmd.setParaStyle(header, patch);
    } else if (kind === "cell") {
      // 바꾼 것만: 테두리를 "그대로" 두면 표 스타일의 색·굵기를 지키고, 배경을 안 바꾸면 칸마다 지금 배경을 둔다
      const change = {};
      if (values.border !== "keep") change.border = { border: values.border === "none" ? "NONE" : "SOLID", width: values.border === "thick" ? "0.4 mm" : "0.12 mm" };
      if (changed("useFill") || (values.useFill && String(values.fill).toUpperCase() !== String(initial.fill).toUpperCase())) change.fill = values.useFill ? String(values.fill).toUpperCase() : null;
      if (change.border || change.fill !== undefined) command = cmd.setCellBorderFill(header, change);
    }
    if (kind === "picture") {
      // 바꾼 것만 넘긴다 (자리를 안 바꾸면 맞춤·기준을 그대로 둔다)
      const patch = {};
      if (changed("layout") && values.layout !== "wrap") patch.layout = values.layout;
      // 글자처럼 놓였던 그림을 띄우면 자리를 안 바꾼 한 지금 보이는 자리에 둔다 (편집기가 화면에서 잰다)
      if (values.layout !== "inline" && values.x !== "" && changed("x")) patch.x = number("x");
      if (values.layout !== "inline" && values.y !== "" && changed("y")) patch.y = number("y");
      if (changed("width") && number("width") > 0) patch.width = number("width");
      if (changed("height") && number("height") > 0) patch.height = number("height");
      if (Object.keys(patch).length) {
        try { editor.setPicture(patch); } catch (error) { flash(error.message, "error"); }
      }
      editor.focus();
      return;
    }
    if (command) editor.exec(command);
    editor.focus();
  }, []);

  // 한글의 새 문서 키 Alt+N, 그리고 Word 문서(와 이전 HWPX 편집기)의 글자 모양(Alt+L·Word Ctrl+D)·문단 모양(Alt+T)
  // 한글 문서 화면(rhwp) 안의 글쇠는 RhwpTab과 rhwp가 받는다
  // 문서 안(또는 아무 칸에도 초점이 없을 때)에서만 듣는다: 찾기 막대·창의 입력 칸에서는 그 칸의 글쇠다.
  // Mac의 Option+글자는 글자(ñ ¬ †)를 치는 키라 받지 않고, 글자 모양은 Word for Mac처럼 Cmd+D다
  useEffect(() => {
    const keydown = (event) => {
      if (event.defaultPrevented || event.isComposing || event.shiftKey || event.key === "Dead") return;
      const target = event.target;
      if (!(target?.closest?.(".kodocs-editor") || target === document.body || target === document.documentElement)) return;
      const mod = IS_MAC ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
      const command = !IS_MAC && event.altKey && !event.ctrlKey && !event.metaKey ? { KeyN: "file:new", KeyL: "format:charShape", KeyT: "format:paraShape" }[event.code]
        : mod && !event.altKey && event.code === "KeyD" ? "format:charShape" : null;
      if (!command || (command !== "file:new" && !editorRef.current?.header)) return;
      event.preventDefault();
      runCommand(command);
    };
    window.addEventListener("keydown", keydown);
    return () => window.removeEventListener("keydown", keydown);
  }, [runCommand]);

  // ── AI 부탁 ──
  const addLog = useCallback((entry) => {
    setAiLog((log) => [...log.slice(-199), { id: `${Date.now()}-${Math.random()}`, at: new Date(), ...entry }]);
  }, []);

  const markBusy = useCallback((label) => {
    setAiBusy({ label, count: aiControllers.current.size });
    clearTimeout(busyTimer.current);
    busyTimer.current = setTimeout(() => { if (!aiControllers.current.size) setAiBusy(null); }, 2500);
  }, []);
  const cancelAiWork = useCallback(() => {
    if (!aiControllers.current.size) return;
    for (const [id, controller] of aiControllers.current) {
      api.answerAi(id, { error: { message: "사용자가 AI 부탁을 취소했어요.", code: "CANCELLED" } });
      controller.abort();
    }
    setAiBusy((current) => current && { ...current, cancelling: true });
  }, []);

  useEffect(
    () =>
      api.on("ai:activity", ({ method, command, title }) => {
        markBusy(aiLabel(method, command));
        if (method === "skill" && title) addLog({ label: `'${title}' 스킬 읽기`, kind: "read", text: "" });
      }),
    [markBusy, addLog]
  );

  // ── 스킬 ──
  useEffect(() => {
    if (!api.skills) return undefined;
    api.skills.list().then(setSkills, () => {});
    return api.on("skills:changed", setSkills);
  }, []);
  const checkDocument = useCallback(async (style) => {
    const result = await editorRef.current.runAi("check_document", { style });
    return result.text;
  }, []);
  const listPlaces = useCallback(async () => JSON.parse((await editorRef.current.runAi("list_places")).text), []);
  /** 디자인 조각 창: AI의 insert_design과 같은 명령으로 넣는다 (실행 취소 한 단계) */
  const applyDesign = useCallback(async (spec) => {
    const editor = editorRef.current;
    setDesignOpen(false);
    if (!editor) return;
    try { await editor.runAi("insert_design", spec); }
    catch (error) { flash(error.message, "error"); }
    editor.focus();
  }, [flash]);
  const closeSkills = useCallback(() => { setSkillsOpen(false); editorRef.current?.focus(); }, []);
  const copySkillRequest = useCallback((text) => {
    navigator.clipboard.writeText(text).then(() => flash("부탁 글을 복사했어요. AI 앱의 대화창에 붙여 넣고 내용을 바꿔 보내세요."), () => flash("복사하지 못했어요.", "error"));
  }, [flash]);
  const skillPanel = { skills, onStartSkill: (id, client) => api.skills.start(id, client), onCopy: copySkillRequest, onManageSkills: () => runCommand("ai:skills") };
  const skillsDialog = skillsOpen && skills && (
    <SkillsDialog skills={skills} onClose={closeSkills} onState={(id, state) => api.skills.setState(id, state)} onImport={(kind) => api.skills.importFrom(kind)}
      onEdit={(id) => api.skills.edit(id)} onRemove={(id) => api.skills.remove(id)} onOpenFolder={() => api.skills.openFolder()} />
  );

  useEffect(() => {
      const offRequest = api.on("ai:request", async ({ id, method, params }) => {
        const editor = editorRef.current;
        const label = aiLabel(method, params?.command);
        if (!editor) {
          api.answerAi(id, { error: { message: "이 탭에는 아직 문서가 열려 있지 않아요.", code: "NO_DOC" } });
          return;
        }
        const controller = new AbortController();
        aiControllers.current.set(id, controller);
        markBusy(label);
        const active = () => { if (controller.signal.aborted) throw new DOMException("AI 부탁을 취소했어요.", "AbortError"); };
        const answer = (payload) => {
          if (controller.signal.aborted) return;
          if (editor !== editorRef.current) {
            api.answerAi(id, { error: { message: "문서 화면이 바뀌어 AI 부탁을 취소했어요.", code: "CANCELLED" } });
            controller.abort();
            return;
          }
          api.answerAi(id, payload);
        };
        try {
          if (method === "read") {
            const result = await editor.runAi(params.command, params.args || {}, { signal: controller.signal });
            if (params.command === "document_info") result.text += `\n${await editor.layoutInfo()}`;
            active();
            addLog({ kind: "read", label, text: "" });
            answer({ result: { text: result.text } });
          } else if (method === "apply") {
            let command = params.command, args = params.args || {};
            if (command === "insert_chart") {
              // 차트는 화면 캔버스에서 PNG로 그려 insert_image와 같은 길로 넣는다 (Node에는 캔버스가 없다)
              const { type, title, labels, series, ...place } = args;
              const png = await chartPng(normalizeChart({ type, title, labels, series }));
              active();
              command = "insert_image";
              args = { width_mm: 150, ...place, data: png };
            }
            const result = await editor.runAi(command, args, { signal: controller.signal });
            active();
            addLog({ kind: "edit", label, text: result.text });
            answer({ result: { text: result.text } });
          } else if (method === "save") {
            const result = await save({ target: params.path || null, signal: controller.signal, aiRequestId: id });
            active();
            if (!result) throw new Error("저장을 취소했어요.");
            if (result.error) throw new Error(result.error);
            if (result.pendingChanges) throw new Error("파일을 저장했지만 저장하는 동안 고친 내용이 남아 있어요. 문서를 다시 읽고 저장해 주세요.");
            addLog({ kind: "edit", label: "저장", text: result.filePath });
            answer({ result: { path: result.filePath } });
          } else if (method === "undo") {
            const count = await editor.undo(params.steps || 1, { signal: controller.signal });
            active();
            addLog({ kind: "edit", label: "되돌리기", text: `${count}번 되돌렸어요.` });
            answer({ result: { count } });
          } else {
            answer({ error: { message: `알 수 없는 부탁: ${method}`, code: "METHOD" } });
          }
        } catch (error) {
          if (controller.signal.aborted) return;
          addLog({ kind: method === "read" ? "read" : "edit", label, text: error.message, error: true });
          answer(errorPayload(error));
        } finally {
          if (aiControllers.current.get(id) === controller) aiControllers.current.delete(id);
          if (!aiControllers.current.size) { clearTimeout(busyTimer.current); setAiBusy(null); }
          else setAiBusy((current) => current && { ...current, count: aiControllers.current.size });
        }
      });
      const offCancel = api.on("ai:cancel", ({ id }) => aiControllers.current.get(id)?.abort());
      return () => {
        offRequest(); offCancel();
        clearTimeout(busyTimer.current);
        cancelPendingAi("문서 화면을 닫아 AI 부탁을 취소했어요.");
      };
  }, [addLog, cancelPendingAi, markBusy, save]);

  // ── 끌어다 놓기 ──
  useEffect(() => {
    const onDragOver = (event) => {
      if (event.dataTransfer?.types?.includes("Files")) event.preventDefault();
    };
    const onDrop = (event) => {
      const files = [...(event.dataTransfer?.files || [])];
      const paths = files.map((file) => api.pathForFile(file)).filter((item) => /\.(hwpx?|docx?)$/i.test(item));
      if (!paths.length) return;
      event.preventDefault();
      api.openPaths(paths);
    };
    window.addEventListener("dragover", onDragOver);
    window.addEventListener("drop", onDrop);
    return () => {
      window.removeEventListener("dragover", onDragOver);
      window.removeEventListener("drop", onDrop);
    };
  }, []);

  const onReady = useCallback((editor) => {
    if (editorRef.current && editorRef.current !== editor) cancelPendingAi("편집기가 바뀌어 AI 부탁을 취소했어요.");
    editorRef.current = editor;
    // 점검 스크립트(scripts/smoke.cjs)가 편집기를 다룰 수 있게
    window.__kodocsEditor = editor;
    const restoredAt = restoredRef.current;
    const preserveDirty = !!restoredAt || preservedDirtyRef.current;
    restoredRef.current = null;
    preservedDirtyRef.current = false;
    setDocumentDirty(preserveDirty || editor.dirty);
    changesRef.current = 0;
    editor.subscribe(() => {
      changesRef.current += 1;
    });
    if (editor.engine === "rhwp") {
      editor.command("view:marginGuides", marginGuidesRef.current).catch((error) => { if (editor === editorRef.current) flash(error.message, "error"); });
      setLook(editor.look);
      editor.subscribeLook(() => { if (editor === editorRef.current) setLook(editor.look); });
    }
    if (preserveDirty) Promise.resolve(editor.markChanged()).catch((error) => { if (editor === editorRef.current) flash(error.message, "error"); });
    if (restoredAt) {
      const at = new Date(restoredAt);
      const when = Number.isNaN(at.getTime()) ? "" : `(${at.toLocaleString("ko-KR", { month: "long", day: "numeric", hour: "2-digit", minute: "2-digit" })}) `;
      setNotice({ message: `자동 보관본${when}으로 되살렸어요. 저장하기 전까지 원래 파일은 그대로예요.`, kind: "info", duration: 8000, id: Date.now() });
    }
    api.ready(true, loadIdRef.current);
  }, [cancelPendingAi, flash, setDocumentDirty]);

  const newDocument = useCallback(
    async (format) => {
      const here = await api.newDocument(format);
      if (here) setup({ newDocument: true, format, name: "새 문서", recentFiles, zoom, showMarginGuides: marginGuidesRef.current, aiConnected, aiFolders });
    },
    [setup, recentFiles, zoom, aiConnected, aiFolders]
  );

  const status = useMemo(() => {
    if (!filePath) return name || "새 문서";
    return filePath;
  }, [filePath, name]);
  const useRhwp = doc?.format === "hwpx" && !legacyHwpx;
  useEffect(() => {
    api.setMenuState?.({ rhwp: mode === "doc" && useRhwp && !!look,
      showControlCodes: !!look?.showControlCodes, showParagraphMarks: !!look?.showParagraphMarks }, loadIdRef.current);
  }, [mode, useRhwp, !!look, look?.showControlCodes, look?.showParagraphMarks]);
  const onRhwpError = useCallback((error) => flash(error.message || String(error), "error"), [flash]);
  const fallbackRhwp = useCallback(() => {
    cancelPendingAi("편집기를 바꾸어 AI 부탁을 취소했어요.");
    editorRef.current = null;
    setLegacyHwpx(true);
    setLook(null);
    flash("한글 문서를 열지 못해 이전 편집기로 열었어요. 보기 메뉴에서 편집기를 다시 바꿀 수 있어요.", "error", 10000);
  }, [cancelPendingAi, flash]);

  if (mode === "loading") return <div className="app-loading">불러오는 중…</div>;

  if (mode === "start") {
    return (
      <div className="app is-start">
        <StartScreen
          recentFiles={recentFiles}
          onNew={(format) => newDocument(format)}
          onOpen={() => api.openDialog()}
          onOpenPath={(item) => api.openPaths([item])}
          aiConnected={aiConnected}
          onAi={() => setAiOpen(true)}
        />
        {aiOpen && (
          <div className="start-ai">
            <AiPanel connected={aiConnected} folders={aiFolders} log={aiLog} onClose={() => setAiOpen(false)} onConnect={(action) => api.menu(action)} onUndo={() => {}} {...skillPanel} />
          </div>
        )}
        {skillsDialog}
        {notice && <div className={`notice is-${notice.kind}`} role="status">{notice.message}</div>}
      </div>
    );
  }

  return (
    <div className={`app${aiOpen ? " with-ai" : ""}${toolboxOpen ? " with-toolbox" : ""}`}>
      {toolboxOpen && <ToolBox editor={editorRef.current} look={look} onCommand={runCommand} />}
      <Toolbar
        toolboxOpen={toolboxOpen}
        onToggleToolbox={toggleToolbox}
        editor={editorRef.current}
        look={look}
        onSave={() => runCommand("save")}
        onFind={() => runCommand("edit:find")}
        aiOpen={aiOpen}
        aiBusy={!!aiBusy}
        aiConnected={aiConnected}
        onToggleAi={() => setAiOpen((open) => !open)}
        onCommand={runCommand}
      />
      <div className="main">
        <div className="doc-area">
          {findOpen && <FindBar editor={editorRef.current} replace={findOpen === "replace"} onClose={() => setFindOpen(null)} />}
          {aiBusy && (
            <div className="ai-pill" role="status">
              <span className="ai-pill-dot" aria-hidden="true" />
              <span>{aiBusy.cancelling ? "AI 부탁을 취소하는 중" : `AI가 ${aiBusy.label} 중`}</span>
              {aiBusy.count > 0 && <button type="button" aria-label="AI 작업 취소" disabled={aiBusy.cancelling} onClick={cancelAiWork}>취소</button>}
            </div>
          )}
          {doc && (useRhwp ? <RhwpTab key={doc.key} bytes={doc.bytes} name={name} losses={doc.losses}
            onReady={onReady} onDirty={setDocumentDirty} onFallback={fallbackRhwp} onCommand={runCommand} onError={onRhwpError} /> :
            <DocView
              key={doc.key}
              bytes={doc.bytes}
              format={doc.format}
              reveal={doc.reveal}
              zoom={zoom}
              onZoom={setZoom}
              onReady={onReady}
              onLook={setLook}
              onDirty={setDocumentDirty}
              onContextMenu={setContextMenu}
              onPictureDialog={() => runCommand("picture:props")}
              onArrange={(order) => runCommand({ front: "picture:bringFront", forward: "picture:forward", backward: "picture:backward", back: "picture:sendBack" }[order])}
              onNotice={(message) => flash(message, "error")}
              modalOpen={modalOpen}
            />
          )}
          {contextMenu && !useRhwp && <EditorContextMenu x={contextMenu.x} y={contextMenu.y} look={look} onCommand={runCommand} onClose={closeContextMenu} />}
          {shapeDialog && <ShapeDialog key={shapeDialog.kind} kind={shapeDialog.kind} initial={shapeDialog.initial} fonts={shapeDialog.fonts}
            onApply={(values) => { const opened = shapeDialog; setShapeDialog(null); applyShape(opened, values); }}
            onClose={() => { setShapeDialog(null); editorRef.current?.focus(); }} />}
          {fieldsDialog && <FieldsDialog entries={fieldsDialog.entries} onClose={() => { setFieldsDialog(null); editorRef.current?.focus(); }}
            onApply={(values) => { const { signature } = fieldsDialog; setFieldsDialog(null); fillFields(values, signature); }} />}
          {skillsDialog}
          {designOpen && <DesignDialog onPlaces={listPlaces} onApply={applyDesign} onClose={() => { setDesignOpen(false); editorRef.current?.focus(); }} />}
          {checkOpen && <CheckDialog onCheck={checkDocument} onClose={() => { setCheckOpen(false); editorRef.current?.focus(); }} />}
          {chartDialog && <ChartDialog onClose={() => { setChartDialog(false); editorRef.current?.focus(); }} onApply={applyChart} />}
          {notice && (
            <div className={`notice is-${notice.kind}`} role="status">
              {notice.message}
            </div>
          )}
        </div>
        {aiOpen && (
          <AiPanel
            connected={aiConnected}
            folders={aiFolders}
            log={aiLog}
            onClose={() => setAiOpen(false)}
            onConnect={(action) => api.menu(action)}
            onUndo={() => runCommand("edit:undo")}
            {...skillPanel}
          />
        )}
      </div>
      <footer className="statusbar">
        <span className="status-path" title={status}>
          {status}
        </span>
        {importedFrom && (
          <span className="status-import" title="옛 HWP 문서를 HWPX로 바꿔 열었어요. 원본 HWP는 덮어쓰지 않아요.">
            HWP에서 바꿔 엶 · 저장하면 HWPX로
          </span>
        )}
        {dirty && <span className="status-dirty">고친 내용 있음</span>}
        <span className="status-spacer" />
        {useRhwp && look?.headerFooterMode && <button type="button" className="status-mode-exit" onClick={() => runCommand("page:headerfooter-close")}>
          {look.headerFooterMode === "header" ? "머리말 닫기" : "꼬리말 닫기"} <span>Esc</span>
        </button>}
        {useRhwp && look && <span className="status-pages">쪽 {look.currentPage}/{look.pageCount}</span>}
        {/* 배율: 한글·Word의 아래 오른쪽처럼 폭 맞춤·쪽 맞춤과 −·+ 를 바로 둔다 */}
        <span className="status-zoom-group" role="group" aria-label="배율">
          <button type="button" className="status-zoom-fit" onClick={() => runCommand("zoom:width")} title="창 폭에 맞추기">폭 맞춤</button>
          <button type="button" className="status-zoom-fit" onClick={() => runCommand("zoom:page")} title="쪽 하나가 다 보이게">쪽 맞춤</button>
          <button type="button" className="status-zoom-step" onClick={() => runCommand("zoom:out")} title="축소 (Ctrl+-)" aria-label="축소"><Icon name="minus" size="12px" /></button>
          <button type="button" className="status-zoom" onClick={() => runCommand("zoom:reset")} title="100%로 (Ctrl+0)">
            {Math.round(useRhwp ? look?.zoom ?? 100 : zoom)}%
          </button>
          <button type="button" className="status-zoom-step" onClick={() => runCommand("zoom:in")} title="확대 (Ctrl+=)" aria-label="확대"><Icon name="plus" size="12px" /></button>
        </span>
        {aiBusy ? (
          <span className="status-ai is-busy">
            <Icon name="sparkles" size="14px" />
            AI 작업 중
          </span>
        ) : aiConnected ? (
          <span className="status-ai">
            <Icon name="sparkles" size="14px" />
            AI 연결됨
          </span>
        ) : null}
      </footer>
    </div>
  );
};

export default App;
