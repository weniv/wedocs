// wedocs 웹 — 탭 틀 (데스크톱 desktop/main/main.cjs의 창·탭 관리를 브라우저 한 화면에서)
//
// 메뉴 줄, 탭 줄(desktop/renderer/tabs/tabs.js 그대로), 탭마다 문서 화면 하나(doc.html을 띄운 iframe).
// 문서 화면은 window.kodocsHost로 부탁하고(web/client/doc/bridge.js), 틀은 문서 화면이 넘겨준 통로(bridge)로 알린다.
import { createMenuBar } from "./menu.js";
import { fileRevision } from "../shared/fileSafety.js";
import { downloadItems } from "./family.js";
import { alertDialog, askDialog, toast } from "./dialogs.js";
import { clearRecent, deleteBackup, getRecent, getSetting, listBackups, putBackup, recentFiles, rememberRecent, removeRecent, setSetting } from "../shared/store.js";
import { canPickHandles, isDocFile, pickFiles, readDocument } from "../shared/files.js";
import { isMac, MOD, shortcutOf, TAB_KEYS } from "../shared/keys.js";
import guideMarkdown from "../../../desktop/guide.md?raw";
import "./host.css";
import { trackPageview } from "./analytics.js";

trackPageview();

const frames = document.querySelector(".frames");
/** PC 설치형 wedocs를 내려받는 곳 */
const DOWNLOAD_URL = "https://weniversity.co.kr/store/wedocs/";
const VERSION = __APP_VERSION__;
const GUIDE_NAME = "wedocs 사용 안내.hwpx";

// 이 창(세션)의 이름. 자동 보관본에 적어, 다른 창이 아직 쓰는 보관본을 되살리지 않게 한다
const SESSION = `s${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
const newBackupId = () => `b${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;

/** 탭: { id, frame, bridge, spec, name, handle, source, dirty, hasDoc, attached, backupId }. source: HWP를 HWPX로 바꿔 연 탭의 원본 .hwp 핸들 (handle은 없다) */
let tabs = [];
let activeId = null;
let tabCounter = 0;
let closedIndex = 0;
let tabListener = null;

const tabOf = (win) => tabs.find((tab) => tab.frame.contentWindow === win);
const activeTab = () => tabs.find((tab) => tab.id === activeId);
const displayName = (tab) => tab.name || "새 탭";
// 손대지 않은 시작 화면 탭 (파일을 열면 새 탭 대신 이 탭에 연다)
const isBlank = (tab) => tab && tab.attached && !tab.hasDoc && !tab.dirty && !tab.name;

// ── 탭 줄 (tabs.js가 쓰는 통로: desktop/tabsPreload.cjs와 같은 모양) ──
const sendTabs = () => {
  tabListener?.({
    tabs: tabs.map((tab) => ({ id: tab.id, title: displayName(tab), dirty: tab.dirty, path: tab.handle ? tab.name : "", ai: false })),
    activeId,
  });
  const tab = activeTab();
  document.title = tab ? `${tab.dirty ? "● " : ""}${displayName(tab)} - wedocs` : "wedocs";
};

window.kodocsTabs = {
  shortcuts: TAB_KEYS,
  onUpdate: (listener) => {
    tabListener = listener;
  },
  ready: () => sendTabs(),
  activate: (id) => activate(id),
  close: (id) => requestClose(tabs.find((tab) => tab.id === id)),
  // 데스크톱처럼 + 단추는 새 문서
  newTab: () => createTab({ kind: "new", format: "hwpx", name: "새 문서" }),
  move: (id, index) => {
    const from = tabs.findIndex((tab) => tab.id === id);
    if (from < 0) return;
    const [tab] = tabs.splice(from, 1);
    tabs.splice(Math.max(0, Math.min(tabs.length, index)), 0, tab);
    sendTabs();
  },
};

const focusActive = () => {
  if (document.querySelector(".host-backdrop")) return;
  const tab = activeTab();
  if (tab) {
    const editor = tab.frame.contentWindow?.__kodocsEditor;
    if (editor?.engine === "rhwp") editor.focus().catch(() => {});
    else tab.frame.contentWindow?.focus();
  }
};

const activate = (id) => {
  const tab = tabs.find((item) => item.id === id);
  if (!tab) return;
  activeId = id;
  // 숨긴 탭도 크기는 그대로 둔다 (쪽 나누기가 0으로 재지 않게 display:none을 쓰지 않는다)
  for (const item of tabs) item.frame.classList.toggle("is-active", item.id === id);
  sendTabs();
  focusActive();
};

/** 파일 핸들을 IndexedDB에 담을 수 있으면 그대로, 못 담는 브라우저면 null (되살리면 저장할 때 이름을 고른다) */
const cloneableHandle = (handle) => {
  if (!handle) return null;
  try {
    structuredClone(handle);
    return handle;
  } catch {
    return null;
  }
};

/** 탭의 자동 보관본을 쓰거나(entry) 지운다(null). 탭마다 차례로 (지우기 뒤에 늦은 쓰기가 보관본을 되살리지 않게, 닫은 탭은 더 쓰지 않는다) */
const queueBackup = (tab, entry) => {
  tab.backupQueue = (tab.backupQueue || Promise.resolve())
    .then(() => (entry ? (tab.closed ? null : putBackup(entry)) : deleteBackup(tab.backupId)))
    .catch(() => {});
  return tab.backupQueue;
};

/** 탭을 연다. spec: { kind: "file", format, name, bytes, handle, source?, importedFrom?, losses? } | { kind: "new", format, name } | 없음(시작 화면) */
const createTab = (spec = null) => {
  tabCounter += 1;
  const frame = document.createElement("iframe");
  frame.className = "doc-frame";
  frame.title = "문서";
  frame.src = "doc.html";
  const tab = { id: tabCounter, frame, bridge: null, spec, name: spec?.name || null, handle: spec?.handle || null, source: spec?.source || null, dirty: false, hasDoc: !!spec, attached: false, backupId: spec?.backupId || newBackupId() };
  const at = tabs.findIndex((item) => item.id === activeId);
  tabs.splice(at >= 0 ? at + 1 : tabs.length, 0, tab);
  frames.appendChild(frame);
  activate(tab.id);
  return tab;
};

const destroyTab = (tab) => {
  if (!tabs.includes(tab)) return;
  closedIndex = tabs.indexOf(tab);
  tabs = tabs.filter((item) => item !== tab);
  tab.frame.remove();
  // 닫기로 한 탭(저장했거나 '저장 안 함')의 자동 보관본은 지운다 (앞선 쓰기가 끝난 뒤에)
  tab.closed = true;
  queueBackup(tab, null);
  // 브라우저에서는 창을 닫을 수 없으니 마지막 탭을 닫으면 시작 화면 탭을 하나 둔다
  if (!tabs.length) {
    createTab();
    return;
  }
  if (activeId === tab.id) activate(tabs[Math.min(tabs.length - 1, Math.max(0, closedIndex))].id);
  else sendTabs();
};

/** 탭을 닫는다. 고친 내용이 있으면 저장할지 묻고, 저장하면 화면이 저장을 마친 뒤 answerClose로 다시 온다 */
const requestClose = async (tab) => {
  if (!tab || tab.asking) return;
  if (tab.dirty && tab.bridge) {
    tab.asking = true;
    activate(tab.id);
    const answer = await askDialog({
      message: `'${displayName(tab)}'의 변경 내용을 저장할까요?`,
      detail: "저장하지 않으면 고친 내용이 사라져요.",
      buttons: [
        { id: "save", label: "저장", primary: true },
        { id: "discard", label: "저장 안 함" },
        { id: "cancel", label: "취소" },
      ],
      cancelId: "cancel",
    });
    tab.asking = false;
    if (answer === "save") tab.bridge.closeRequest();
    else if (answer === "discard") destroyTab(tab);
    else focusActive();
    return;
  }
  destroyTab(tab);
};

const nextTab = (step) => {
  if (tabs.length < 2) return;
  const index = tabs.findIndex((tab) => tab.id === activeId);
  activate(tabs[(index + step + tabs.length) % tabs.length].id);
};

// ── 파일 열기 ─────────────────────────────────────────────────────────

const broadcastRecent = () => {
  for (const tab of tabs) if (isBlank(tab)) tab.bridge?.recentChanged();
};

const remember = (handle) => {
  if (!handle) return;
  rememberRecent(handle)
    .then(broadcastRecent)
    .catch(() => {});
};

/** 최근 문서를 다시 연다 (읽기를 다시 허락받아야 할 수 있다) */
const resolveRecent = async (id) => {
  const entry = await getRecent(id).catch(() => null);
  if (!entry) {
    broadcastRecent();
    return null;
  }
  try {
    const options = { mode: "read" };
    if ((await entry.handle.queryPermission(options)) !== "granted" && (await entry.handle.requestPermission(options)) !== "granted") {
      await alertDialog({ message: `'${entry.name}'을(를) 열지 못했어요.`, detail: "파일을 읽을 수 있게 허락해 주세요." });
      return null;
    }
    return { file: await entry.handle.getFile(), handle: entry.handle };
  } catch (error) {
    if (error?.name === "NotFoundError") {
      await removeRecent(id);
      broadcastRecent();
    }
    await alertDialog({ message: `'${entry.name}'을(를) 열지 못했어요.`, detail: error?.name === "NotFoundError" ? "파일이 없어요. 옮겼거나 지웠을 수 있어요." : error.message });
    return null;
  }
};

/** 이미 연 파일이면 그 탭 (HWP를 바꿔 연 탭은 원본 .hwp로도) */
const findOpen = async (handle) => {
  for (const tab of tabs) {
    for (const held of [tab.handle, tab.source]) {
      if (held && (await held.isSameEntry(handle).catch(() => false))) return tab;
    }
  }
  return null;
};

/** 문서를 연다: 손대지 않은 시작 화면 탭이면 그 탭에, 아니면 새 탭으로 */
const openDoc = (spec, source) => {
  if (isBlank(source)) {
    Object.assign(source, { name: spec.name, handle: spec.handle || null, source: spec.source || null, hasDoc: true, dirty: false, ...(spec.backupId ? { backupId: spec.backupId } : {}) });
    source.bridge.load(spec);
    activate(source.id);
    return source;
  }
  return createTab(spec);
};

/**
 * 파일을 탭으로 연다 (desktop main.cjs openPaths). 이미 연 파일이면 그 탭으로.
 * @param {Array<{ file?: File, handle?: FileSystemFileHandle, recentId?: string }>} entries
 */
const openEntries = async (entries, source = activeTab()) => {
  let reusable = source;
  for (const entry of entries || []) {
    let { file, handle = null } = entry;
    if (entry.recentId) {
      const found = await resolveRecent(entry.recentId);
      if (!found) continue;
      ({ file, handle } = found);
    }
    if (!file) continue;
    if (handle) {
      const opened = await findOpen(handle);
      if (opened) {
        activate(opened.id);
        continue;
      }
    }
    let read;
    // 처음 HWP를 열 때는 바꾸는 엔진(WASM)을 받느라 조금 걸린다. 다 바꾸면 문서 화면이 따로 알린다
    const converting = /\.hwp$/i.test(file.name) ? toast("옛 HWP 문서를 HWPX로 바꾸는 중이에요…", 30000) : null;
    try {
      read = await readDocument(file);
    } catch (error) {
      converting?.();
      await alertDialog({ message: `'${file.name}'을(를) 열지 못했어요.`, detail: error.message });
      continue;
    }
    converting?.();
    // HWP를 바꿔 연 문서는 원본 .hwp에 다시 쓰지 않는다: 저장할 핸들 없이 열어 저장하면 새 HWPX 이름을 고르게 한다
    const imported = read.importedFrom ? { handle: null, source: handle, importedFrom: read.importedFrom, losses: read.losses } : { handle };
    reusable = openDoc({ kind: "file", format: read.format, name: file.name, bytes: read.bytes, revision: fileRevision(file), ...imported }, reusable);
    remember(handle);
  }
};

const openDialog = async (source = activeTab()) => {
  const entries = await pickFiles({ kind: "doc" });
  if (entries) await openEntries(entries, source);
};

const newDocument = (source = activeTab(), format = "hwpx") => {
  const spec = { kind: "new", format, name: "새 문서" };
  return openDoc(spec, source);
};

// ── 사용 안내 (처음 들어왔을 때 한 번, 데스크톱 main.cjs makeGuide와 같은 엔진으로) ──

/** 웹판에 맞게 안내 글을 조금 바꾼다 (단축키, AI 연결은 PC 설치형) */
const webGuide = () =>
  guideMarkdown
    .replace("새 문서(Ctrl+N)", `새 문서(${TAB_KEYS.newTab})`)
    .replace(/\n## 3\. AI와 함께 쓰기\n/, "\n## 3. AI와 함께 쓰기\n\n> AI 연결은 PC 설치형 wedocs에서 쓸 수 있어요. 웹판 메뉴의 **다운로드**에서 내려받아요.\n");

/** 사용 안내 문서를 연 spec. 만들지 못하면 null */
const guideSpec = async () => {
  try {
    const [{ createBlankDocument }, { fillBlankDocument }] = await Promise.all([import("../../../desktop/hwpx/blank.js"), import("../../../desktop/hwpx/ops.js")]);
    const doc = createBlankDocument({ title: "wedocs 사용 안내", appVersion: VERSION });
    fillBlankDocument(doc, webGuide());
    return { kind: "file", format: "hwpx", name: GUIDE_NAME, bytes: doc.toBytes(), handle: null };
  } catch (error) {
    console.error("[wedocs] 사용 안내를 만들지 못했어요.", error);
    return null;
  }
};

const openGuide = async () => {
  const spec = await guideSpec();
  if (spec) openDoc(spec, activeTab());
  else toast("사용 안내를 만들지 못했어요.");
};

// ── 문서 화면이 부탁하는 것 (desktop/preload.cjs → main.cjs ipcMain) ──

window.kodocsHost = {
  /** 문서 화면이 준비됐다. 열 문서(spec)를 돌려준다 */
  attach: (win, bridge) => {
    const tab = tabOf(win);
    if (!tab) return {};
    tab.bridge = bridge;
    tab.attached = true;
    const spec = tab.spec || {};
    // 바이트는 문서 화면이 가져가므로 틀에서는 놓는다
    tab.spec = null;
    return spec;
  },
  ready: (win, hasDoc) => {
    const tab = tabOf(win);
    if (!tab) return;
    tab.hasDoc = hasDoc || tab.hasDoc;
  },
  setMarginGuides: (shown) => {
    setSetting("showMarginGuides", !!shown);
    for (const tab of tabs) tab.bridge?.viewSettings({ showMarginGuides: !!shown });
  },
  setMenuState: (win, state) => {
    const tab = tabOf(win);
    if (tab) tab.menuState = state;
  },
  setDirty: (win, dirty) => {
    const tab = tabOf(win);
    if (!tab || tab.dirty === dirty) return;
    tab.dirty = dirty;
    sendTabs();
  },
  setName: (win, name) => {
    const tab = tabOf(win);
    if (!tab) return;
    Object.assign(tab, { name, handle: null, hasDoc: true });
    sendTabs();
  },
  saved: (win, { name, handle }) => {
    const tab = tabOf(win);
    if (!tab) return;
    Object.assign(tab, { name, handle: handle || null, source: null, hasDoc: true });
    sendTabs();
    remember(handle);
  },
  /** 자동 보관본: { bytes, format } 이면 남기고, { clear } 면 지운다 (이 브라우저의 IndexedDB에만) */
  backup: (win, payload) => {
    const tab = tabOf(win);
    if (!tab) return;
    if (!payload || payload.clear || !payload.bytes) {
      queueBackup(tab, null);
      return;
    }
    queueBackup(tab, { id: tab.backupId, session: SESSION, name: displayName(tab), format: payload.format === "docx" ? "docx" : "hwpx", bytes: payload.bytes, handle: cloneableHandle(tab.handle), revision: payload.revision || null, savedAt: Date.now() });
  },
  openEntries: (win, entries) => openEntries(entries, tabOf(win)),
  openDialog: (win) => openDialog(tabOf(win)),
  /** 새 문서: 이 탭이 시작 화면이면 이 탭에 만들고 true, 아니면 새 탭을 열고 false */
  newDocument: (win, format = "hwpx") => {
    const tab = tabOf(win);
    if (isBlank(tab)) {
      Object.assign(tab, { name: "새 문서", hasDoc: true });
      sendTabs();
      return true;
    }
    createTab({ kind: "new", format, name: "새 문서" });
    return false;
  },
  /** 닫기 요청("저장")에 답한다: 저장했으면 닫는다 */
  answerClose: (win, confirmed) => {
    const tab = tabOf(win);
    if (!tab) return;
    if (confirmed) {
      tab.dirty = false;
      destroyTab(tab);
    } else focusActive();
  },
  menu: (_win, action) => {
    const features = { connectClaude: "Claude Desktop 연결", connectClaudeCode: "Claude Code 연결", openClaudeCode: "Claude Code 열기 기능", connectChatGPT: "ChatGPT Desktop 연결", connectCodex: "Codex 연결", openCodex: "Codex 열기", chooseAiFolders: "AI 연결" };
    if (Object.hasOwn(features, action)) desktopOnly(features[action]);
  },
  toast: (message, timeout) => toast(message, timeout),
  action: (_win, name) => actions[name]?.(),
};

// ── 메뉴 ──────────────────────────────────────────────────────────────

const send = (command) => () => {
  activeTab()?.bridge?.command(command);
};

const showAbout = () =>
  alertDialog({
    message: `wedocs ${VERSION} (웹)`,
    detail:
      "HWPX 문서 편집기 — 브라우저에서 쓰는 wedocs\n한글 문서 엔진: rhwp (MIT)\n\n" +
      "문서는 이 브라우저 안에서만 열고 고쳐요. 서버로 보내지 않아요.\n최근 문서는 이 브라우저에만 남아요.\nAI 연결(Claude·ChatGPT)은 PC 설치형에서 쓸 수 있어요.\n\n" +
      "HWPX는 국가표준 KS X 6101(OWPML) 개방형 문서 형식입니다.\n" +
      "본 제품은 한글과컴퓨터의 한글 문서 파일(.hwp) 공개 문서를 참고하여 개발하였습니다.\n" +
      "'한글', '한컴', 'HWP', 'HWPX'는 주식회사 한글과컴퓨터의 등록 상표입니다. wedocs는 한글과컴퓨터와 제휴·후원·승인 관계가 없는 독립 제품입니다.\n\n© WENIV",
  });

const actions = {
  newDocument: (format) => newDocument(undefined, format),
  closeTab: () => requestClose(activeTab()),
  open: () => openDialog(),
};

/** PC 설치형에서만 되는 기능: 내려받는 곳을 알린다 (wenote·wepdf 웹판과 같다) */
const desktopOnly = async (feature) => {
  const answer = await askDialog({
    message: `${feature}은 PC 설치형 wedocs에서만 제공합니다.`,
    detail:
      "Windows·Mac용 wedocs를 위니버시티에서 내려받을 수 있어요. 설치한 뒤 메뉴 AI에서 Claude Desktop·Claude Code·ChatGPT Desktop·Codex에 연결하면, 채팅으로 부탁한 일을 AI가 문서 화면에서 바로 고치는 모습을 볼 수 있어요.",
    buttons: [
      { id: "download", label: "다운로드 페이지 열기", primary: true },
      { id: "close", label: "닫기" },
    ],
    cancelId: "close",
  });
  if (answer === "download") window.open(DOWNLOAD_URL, "_blank", "noopener");
  else focusActive();
};

const clipboardHint = () => toast(`브라우저에서는 ${MOD}+X · ${MOD}+C · ${MOD}+V 단축키로 잘라내기·복사·붙여넣기를 해요.`);

const recentSubmenu = async () => {
  const list = await recentFiles();
  return list.length
    ? [
        ...list.map((entry) => ({ label: entry.name, onClick: () => openEntries([{ recentId: entry.id }]) })),
        { separator: true },
        {
          label: "목록 지우기",
          onClick: async () => {
            await clearRecent();
            broadcastRecent();
          },
        },
      ]
    : [{ label: "최근 파일 없음", disabled: true }];
};
// 최근 파일 하위 메뉴는 메뉴를 열기 전에 미리 읽어 둔다
let recentItems = [{ label: "최근 파일 없음", disabled: true }];
const refreshRecentMenu = () =>
  recentSubmenu()
    .then((items) => {
      recentItems = items;
    })
    .catch(() => {});

// rhwp(한글 문서 화면)에만 있는 명령. 다른 편집기에서는 흐리게 둔다 (데스크톱 메뉴의 rhwp()와 같다)
const rhwpOnly = (label, command, hint) => ({ label, ...(hint ? { hint } : {}), disabled: !activeTab()?.menuState?.rhwp, onClick: send(command) });
// 데스크톱 메뉴(desktop/main/menu.cjs)와 같은 차례: 파일·편집·보기·입력·서식·쪽·표·도구·AI·도움말
const template = () => [
  {
    label: "파일",
    items: () => [
      { label: "새 문서", hint: TAB_KEYS.newTab, onClick: () => actions.newDocument("hwpx") },
      { label: "새 Word 문서", onClick: () => actions.newDocument("docx") },
      { label: "새 창", onClick: () => window.open(window.location.href.split("#")[0], "_blank") },
      { label: "열기…", hint: `${MOD}+O`, onClick: actions.open },
      ...(canPickHandles() ? [{ label: "최근 파일", submenu: recentItems }] : []),
      { separator: true },
      { label: "저장", hint: `${MOD}+S`, onClick: send("save") },
      { label: "다른 이름으로 저장…", hint: `${MOD}+Shift+S`, onClick: send("saveAs") },
      { label: "PDF로 내보내기…", title: "인쇄 창에서 'PDF로 저장'을 골라요.", onClick: send("exportPdf") },
      { separator: true },
      rhwpOnly("편집 용지…", "page:setup", "F7"),
      { label: "인쇄…", hint: `${MOD}+P`, onClick: send("print") },
      { separator: true },
      { label: "탭 닫기", hint: TAB_KEYS.closeTab, onClick: actions.closeTab },
    ],
  },
  {
    label: "편집",
    items: () => [
      { label: "실행 취소", hint: `${MOD}+Z`, onClick: send("edit:undo") },
      { label: "다시 실행", hint: isMac ? `Shift+${MOD}+Z` : `${MOD}+Y`, onClick: send("edit:redo") },
      { separator: true },
      { label: "잘라내기", hint: `${MOD}+X`, onClick: clipboardHint },
      { label: "복사", hint: `${MOD}+C`, onClick: clipboardHint },
      { label: "붙여넣기", hint: `${MOD}+V`, onClick: clipboardHint },
      { label: "모두 선택", hint: `${MOD}+A`, onClick: send("edit:selectAll") },
      rhwpOnly("모양 복사", "edit:formatCopy", "Alt+C"),
      { separator: true },
      { label: "찾기…", hint: `${MOD}+F`, onClick: send("edit:find") },
      { label: "찾아 바꾸기…", hint: `${MOD}+H`, onClick: send("edit:replace") },
      rhwpOnly("찾아가기…", "edit:goto", "Alt+G"),
    ],
  },
  {
    label: "보기",
    items: () => [
      { label: "확대", hint: `${MOD}+=`, onClick: send("zoom:in") },
      { label: "축소", hint: `${MOD}+-`, onClick: send("zoom:out") },
      { label: "100%", hint: `${MOD}+0`, onClick: send("zoom:reset") },
      { label: "폭 맞춤", onClick: send("zoom:width") },
      { label: "쪽 맞춤", onClick: send("zoom:page") },
      { separator: true },
      { label: "기본 도구 상자", ...(isMac ? {} : { hint: "Ctrl+F1" }), onClick: send("view:toolbox") },
      { label: "여백 표시", checked: getSetting("showMarginGuides") !== false, onClick: () => window.kodocsHost.setMarginGuides(getSetting("showMarginGuides") === false) },
      { label: "조판 부호", disabled: !activeTab()?.menuState?.rhwp, checked: !!activeTab()?.menuState?.showControlCodes, onClick: send("view:ctrl-mark") },
      { label: "문단 부호", disabled: !activeTab()?.menuState?.rhwp, checked: !!activeTab()?.menuState?.showParagraphMarks, onClick: send("view:para-mark") },
      { separator: true },
      { label: "다음 탭", disabled: tabs.length < 2, onClick: () => nextTab(1) },
      { label: "이전 탭", disabled: tabs.length < 2, onClick: () => nextTab(-1) },
      { separator: true },
      {
        label: "전체 화면",
        checked: !!document.fullscreenElement,
        hint: "F11",
        onClick: () => (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen()).catch(() => {}),
      },
    ],
  },
  {
    label: "입력",
    items: () => [
      { label: "표…", onClick: send("insert:table") },
      { label: "그림…", onClick: send("insert:image") },
      { label: "그래프…", onClick: send("insert:chart") },
      { label: "디자인 조각…", onClick: send("insert:design") },
      rhwpOnly("글상자", "insert:textbox"),
      rhwpOnly("수식…", "insert:equation"),
      rhwpOnly("도형…", "insert:shape"),
      { separator: true },
      rhwpOnly("문자표…", "insert:symbols", "Alt+F10"),
      rhwpOnly("하이퍼링크…", "insert:hyperlink"),
      rhwpOnly("책갈피…", "insert:bookmark"),
      { separator: true },
      rhwpOnly("각주", "insert:footnote"),
      rhwpOnly("미주", "insert:endnote"),
      { separator: true },
      { label: "줄 바꿈", hint: "Shift+Enter", onClick: send("insert:lineBreak") },
    ],
  },
  {
    label: "서식",
    items: () => [
      { label: "글자 모양…", hint: "Alt+L", onClick: send("format:charShape") },
      { label: "문단 모양…", hint: "Alt+T", onClick: send("format:paraShape") },
      rhwpOnly("스타일…", "format:styleDialog", "F6"),
      { separator: true },
      { label: "굵게", hint: `${MOD}+B`, onClick: send("format:bold") },
      { label: "기울임", hint: `${MOD}+I`, onClick: send("format:italic") },
      { label: "밑줄", hint: `${MOD}+U`, onClick: send("format:underline") },
      { label: "취소선", onClick: send("format:strike") },
      { label: "글자 크게", hint: `${MOD}+]`, onClick: send("format:grow") },
      { label: "글자 작게", hint: `${MOD}+[`, onClick: send("format:shrink") },
      { separator: true },
      { label: "왼쪽 정렬", hint: `${MOD}+Shift+L`, onClick: send("align:left") },
      { label: "가운데 정렬", hint: `${MOD}+Shift+C`, onClick: send("align:center") },
      { label: "오른쪽 정렬", hint: `${MOD}+Shift+R`, onClick: send("align:right") },
      { label: "양쪽 정렬", hint: `${MOD}+Shift+M`, onClick: send("align:justify") },
      rhwpOnly("배분 정렬", "align:distribute"),
      { label: "들여쓰기", onClick: send("format:indent") },
      { label: "내어쓰기", onClick: send("format:outdent") },
      { separator: true },
      { label: "글머리표", onClick: send("list:bullet") },
      { label: "문단 번호", onClick: send("list:number") },
      rhwpOnly("문단 번호/글머리표 모양…", "format:numberShape"),
      rhwpOnly("한 수준 증가", "list:levelIncrease"),
      rhwpOnly("한 수준 감소", "list:levelDecrease"),
      { separator: true },
      { label: "개체 속성…", onClick: send("picture:props") },
      { label: "글자처럼 취급", onClick: send("picture:inline") },
      { label: "글 앞으로", onClick: send("picture:front") },
      { label: "글 뒤로", onClick: send("picture:behind") },
      { separator: true },
      { label: "그림 지우기", onClick: send("picture:delete") },
      rhwpOnly("오른쪽으로 돌리기", "picture:rotateRight"),
      rhwpOnly("왼쪽으로 돌리기", "picture:rotateLeft"),
      rhwpOnly("좌우 뒤집기", "picture:flipH"),
      rhwpOnly("상하 뒤집기", "picture:flipV"),
      rhwpOnly("개체 묶기", "picture:group"),
      rhwpOnly("개체 풀기", "picture:ungroup"),
      rhwpOnly("캡션 넣기", "picture:caption"),
      { separator: true },
      { label: "맨 앞으로", onClick: send("picture:bringFront") },
      { label: "앞으로", onClick: send("picture:forward") },
      { label: "뒤로", onClick: send("picture:backward") },
      { label: "맨 뒤로", onClick: send("picture:sendBack") },
      { separator: true },
      rhwpOnly("차트 데이터 편집…", "insert:chart-data-edit"),
    ],
  },
  {
    label: "쪽",
    items: () => [
      rhwpOnly("편집 용지…", "page:setup", "F7"),
      rhwpOnly("쪽 테두리/배경…", "page:border"),
      { separator: true },
      rhwpOnly("머리말", "page:header-create"),
      rhwpOnly("꼬리말", "page:footer-create"),
      rhwpOnly("쪽 번호 넣기", "page:insert-field-pagenum"),
      rhwpOnly("새 번호로 시작…", "page:newNumber"),
      { separator: true },
      { label: "쪽 나누기", hint: `${MOD}+Enter`, onClick: send("insert:pageBreak") },
      rhwpOnly("단 나누기", "page:columnBreak"),
      rhwpOnly("다단…", "page:columns", `${MOD}+Alt+Enter`),
    ],
  },
  {
    label: "표",
    items: () => [
      { label: "표 만들기…", onClick: send("insert:table") },
      { label: "표/셀 속성…", onClick: send("table:props") },
      { label: "셀 테두리/배경…", onClick: send("table:border-each") },
      { separator: true },
      { label: "위에 줄 넣기", onClick: send("table:rowBefore") },
      { label: "아래에 줄 넣기", onClick: send("table:rowAfter") },
      { label: "왼쪽에 칸 넣기", onClick: send("table:colBefore") },
      { label: "오른쪽에 칸 넣기", onClick: send("table:colAfter") },
      { label: "줄 지우기", onClick: send("table:deleteRow") },
      { label: "칸 지우기", onClick: send("table:deleteCol") },
      { separator: true },
      { label: "셀 합치기", onClick: send("table:merge") },
      { label: "셀 나누기", onClick: send("table:split") },
      rhwpOnly("셀 높이를 같게", "table:cell-height-equal"),
      rhwpOnly("셀 너비를 같게", "table:cell-width-equal"),
      {
        label: "칸 안 여백",
        submenu: [
          { label: "기본", onClick: send("table:padding:normal") },
          { label: "넉넉하게", onClick: send("table:padding:roomy") },
          { label: "아주 넉넉하게", onClick: send("table:padding:wide") },
        ],
      },
      { separator: true },
      { label: "표 지우기", onClick: send("table:delete") },
    ],
  },
  {
    label: "도구",
    items: () => [
      { label: "누름틀 채우기…", onClick: send("edit:fillFields") },
      { label: "문서 점검…", onClick: send("doc:check") },
      { separator: true },
      { label: "한글 문서 편집기 바꾸기", onClick: send("view:legacyHwpx") },
    ],
  },
  {
    // AI 연결(MCP)은 PC 설치형에만 있다. 메뉴는 데스크톱과 같게 두고 누르면 내려받는 곳을 알린다
    label: "AI",
    items: () => [
      { label: "Claude Desktop에 연결…", hint: "PC 설치형", onClick: () => desktopOnly("Claude Desktop 연결") },
      { label: "Claude Code에 연결…", hint: "PC 설치형", onClick: () => desktopOnly("Claude Code 연결") },
      { label: "Claude Code 열기", hint: "PC 설치형", onClick: () => desktopOnly("Claude Code 열기 기능") },
      { label: "ChatGPT Desktop에 연결…", hint: "PC 설치형", onClick: () => desktopOnly("ChatGPT Desktop 연결") },
      { label: "Codex에 연결…", hint: "PC 설치형", onClick: () => desktopOnly("Codex 연결") },
      { label: "Codex 열기", hint: "PC 설치형", onClick: () => desktopOnly("Codex 열기") },
      { label: "AI가 볼 문서 폴더…", hint: "PC 설치형", onClick: () => desktopOnly("AI 연결") },
      { label: "스킬…", hint: "PC 설치형", onClick: () => desktopOnly("AI 스킬") },
      { separator: true },
      { label: "AI 활동 기록", onClick: send("ai:log") },
    ],
  },
  {
    label: "도움말",
    items: () => [
      { label: "단축키", hint: `${MOD}+/`, onClick: send("help:shortcuts") },
      { label: "사용 안내 열기", onClick: openGuide },
      { separator: true },
      { label: "사용 라이선스", onClick: () => window.open("LICENSE.txt", "_blank", "noopener") },
      { label: "제3자 라이선스 고지", onClick: () => window.open("THIRD-PARTY-NOTICES.txt", "_blank", "noopener") },
      { separator: true },
      { label: "wedocs 정보", onClick: showAbout },
      { separator: true },
      { label: "PC 설치형 내려받기", submenu: downloadItems("wedocs") },
    ],
  },
];

const menu = createMenuBar(document.querySelector(".menubar-menus"), template, { onClose: focusActive });
document.querySelector(".menubar-menus").addEventListener("mousedown", refreshRecentMenu, true);
refreshRecentMenu();

// ── 틀에서 받는 글쇠 (메뉴 줄·탭 줄에 초점이 있을 때) ────────────────
document.addEventListener("keydown", (event) => {
  if (event.defaultPrevented || event.isComposing || menu.isOpen()) return;
  const shortcut = shortcutOf(event);
  if (!shortcut) return;
  event.preventDefault();
  if (shortcut.command) send(shortcut.command)();
  else actions[shortcut.action]?.();
});

// ── 탭 줄·메뉴 줄에 끌어다 놓은 파일 ──────────────────────────────────
const hasFiles = (event) => [...(event.dataTransfer?.types || [])].includes("Files");
document.addEventListener("dragover", (event) => {
  if (!hasFiles(event)) return;
  event.preventDefault();
  event.dataTransfer.dropEffect = "copy";
});
document.addEventListener("drop", (event) => {
  if (!hasFiles(event)) return;
  event.preventDefault();
  const items = [...event.dataTransfer.items].filter((item) => item.kind === "file");
  const pending = items.map((item) => ({
    file: item.getAsFile(),
    handle: typeof item.getAsFileSystemHandle === "function" ? item.getAsFileSystemHandle().then((value) => (value?.kind === "file" ? value : null), () => null) : null,
  }));
  Promise.all(pending.map(async (entry) => ({ file: entry.file, handle: await entry.handle }))).then((entries) =>
    openEntries(entries.filter((entry) => entry.file && isDocFile(entry.file)))
  );
});

// 저장하지 않은 탭이 있으면 창을 닫거나 새로 고칠 때 묻는다 (브라우저가 정한 문구로 묻는다)
window.addEventListener("beforeunload", (event) => {
  if (!tabs.some((tab) => tab.dirty)) return;
  event.preventDefault();
  event.returnValue = "";
});

// 처음 들어왔을 때는 사용 안내 문서로 연다 (데스크톱 처음 켤 때와 같다). 그 밖에는 시작 화면
let firstSpec = null;
if (!getSetting("guideShown")) {
  setSetting("guideShown", true);
  firstSpec = await guideSpec();
}
createTab(firstSpec);

// 같은 브라우저에 열린 다른 창(세션)이 묻으면 살아 있다고 답한다 (그 창이 이 창의 보관본을 되살리지 않게)
const sessions = typeof BroadcastChannel === "function" ? new BroadcastChannel("wenote-kodocs-sessions") : null;
sessions?.addEventListener("message", (event) => {
  if (event.data?.type === "ping") sessions.postMessage({ type: "pong", session: SESSION });
});
// 창이 살아 있는 동안 쥐는 자물쇠 (얼린 백그라운드 탭도 쥐고 있다). 다른 창은 이 자물쇠로 살아 있는지 안다
const LOCK_PREFIX = "wenote-kodocs-session:";
const locks = typeof navigator !== "undefined" && navigator.locks?.request && navigator.locks?.query ? navigator.locks : null;
locks?.request(LOCK_PREFIX + SESSION, () => new Promise(() => {})).catch(() => {});

/** 지금 열려 있는 다른 창들 (자물쇠가 있으면 자물쇠로, 없으면 BroadcastChannel로 물어서) */
const liveSessions = async () => {
  if (locks) {
    try {
      const { held = [] } = await locks.query();
      return new Set(held.map((lock) => lock.name).filter((name) => name?.startsWith(LOCK_PREFIX)).map((name) => name.slice(LOCK_PREFIX.length)));
    } catch {
      // 아래 방법으로
    }
  }
  return pingSessions();
};
const pingSessions = () =>
  new Promise((resolve) => {
    if (!sessions) return resolve(new Set());
    const found = new Set();
    const listen = (event) => {
      if (event.data?.type === "pong") found.add(event.data.session);
    };
    sessions.addEventListener("message", listen);
    sessions.postMessage({ type: "ping" });
    setTimeout(() => {
      sessions.removeEventListener("message", listen);
      resolve(found);
    }, 400);
  });

/** 지난번에 저장하지 않고 닫힌 창의 자동 보관본이 있으면 되살릴지 묻는다 (데스크톱 offerBackups) */
const offerBackups = async () => {
  const alive = await liveSessions();
  const found = (await listBackups()).filter((entry) => entry.session !== SESSION && !alive.has(entry.session));
  if (!found.length) return;
  const when = (time) => new Date(time).toLocaleString("ko-KR", { month: "long", day: "numeric", hour: "2-digit", minute: "2-digit" });
  const list = found.slice(0, 8).map((entry) => `• ${entry.name || "새 문서"} (${when(entry.savedAt)})`);
  if (found.length > 8) list.push(`… 외 ${found.length - 8}개`);
  const answer = await askDialog({
    message: `저장하지 않은 문서 ${found.length}개를 되살릴까요?`,
    detail: `이 브라우저에서 저장하지 않고 닫았을 때 남겨 둔 자동 보관본이에요 (서버에는 보내지 않아요).\n${list.join("\n")}\n\n되살린 문서는 저장하기 전까지 원래 파일을 바꾸지 않아요.`,
    buttons: [
      { id: "restore", label: "되살리기", primary: true },
      { id: "later", label: "나중에" },
      { id: "discard", label: "버리기" },
    ],
    cancelId: "later",
  });
  if (answer === "discard") {
    for (const entry of found) await deleteBackup(entry.id);
    return;
  }
  if (answer !== "restore") return;
  for (const entry of found) {
    // 다른 창이 같은 보관본을 또 되살리지 않게 곧바로 이 창 것으로 적는다
    await putBackup({ ...entry, session: SESSION }).catch(() => {});
    openDoc({ kind: "file", format: entry.format, name: entry.name || "새 문서", bytes: entry.bytes, handle: entry.revision ? entry.handle || null : null, revision: entry.revision || null, backupId: entry.id, restoredAt: new Date(entry.savedAt).toISOString() }, activeTab());
  }
};
/**
 * 예전 이름(wenote kodocs)의 주소로 들어오면 새 주소를 알린다. 브라우저 저장소(최근 문서·자동 보관본)는 주소마다 따로라서
 * 예전 주소를 곧바로 넘기지 않고 한동안 그대로 열어 둔다 (web/docker-compose.yml). 넘어가기 전에 저장할 수 있게 한 창에서 한 번만 묻는다.
 */
const FORMER_HOSTS = ["wenote-kodocs.weniv.co.kr"];
const NEW_ORIGIN = "https://wedocs.weniv.co.kr";
const offerNewAddress = async () => {
  if (!FORMER_HOSTS.includes(location.hostname)) return;
  try {
    if (sessionStorage.getItem("wedocs-moved-asked")) return;
    sessionStorage.setItem("wedocs-moved-asked", "1");
  } catch {
    // 저장소를 못 쓰면 매번 묻는다
  }
  const answer = await askDialog({
    message: "wenote kodocs가 wedocs로 이름을 바꿨어요.",
    detail:
      `새 주소: ${NEW_ORIGIN}

` +
      "최근 문서 목록과 자동 보관본은 이 브라우저의 예전 주소에 남아 있어서 새 주소로 옮겨지지 않아요. " +
      "고치던 문서가 있으면 먼저 저장한 뒤 새 주소로 가 주세요. 문서 파일은 그대로 열 수 있어요.",
    buttons: [
      { id: "go", label: "새 주소로 가기", primary: true },
      { id: "later", label: "나중에" },
    ],
    cancelId: "later",
  });
  if (answer !== "go") return focusActive();
  if (tabs.some((tab) => tab.dirty)) {
    await alertDialog({ message: "저장하지 않은 문서가 있어요.", detail: "문서를 저장한 뒤 이 창을 새로 고치면 다시 물어요." });
    try { sessionStorage.removeItem("wedocs-moved-asked"); } catch { /* 그대로 */ }
    return;
  }
  location.href = NEW_ORIGIN + location.pathname + location.search;
};
offerBackups().catch(() => {}).finally(() => offerNewAddress().catch(() => {}));

// 탭 줄은 데스크톱과 같은 코드다. window.kodocsTabs를 둔 뒤에 읽는다 (import는 이 파일보다 먼저 돌기 때문)
import("../../../desktop/renderer/tabs/tabs.js");
