// wedocs — Electron 메인 프로세스
//
// wenote·wepdf와 같은 짜임이다: 창 하나에 탭 여러 개, 탭 하나가 문서(HWPX·DOCX) 하나다. 탭마다 문서 화면(WebContentsView)을
// 따로 띄우고 창 위쪽에는 탭 줄 화면(renderer/tabs.html)을 둔다. 문서를 읽고 고치고 묶는 일은 문서 화면이 하고
// (desktop/formats.js), 여기서는 파일을 읽고 쓰기만 한다.
//
// AI 연결(메뉴 AI): Claude Desktop·Claude Code·ChatGPT Desktop 설정에 이 앱의 MCP 서버(desktop/mcp/server.cjs)를 넣는다. MCP 서버는
// AI 통로(aiBridge.cjs)로 이 앱에 부탁하고, 앱은 그 문서 화면이 명령을 실행하게 해 사용자가 고치는 모습을 보게 한다.
const { app, BrowserWindow, WebContentsView, clipboard, dialog, ipcMain, nativeTheme, protocol, screen, session, shell } = require("electron");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { buildMenu } = require("./menu.cjs");
const { createSettings } = require("./settings.cjs");
const { runtimeCacheKey, prepareRuntimeCache } = require("./runtimeCache.cjs");
const { DOC_TYPES, DOC_EXTENSIONS, HWP, describeFileCode, describeSaveError, formatOfPath, isOldDocPath, isOpenablePath, readOpenableFile, writeFileSafely } = require("./files.cjs");
const { startBridge } = require("./aiBridge.cjs");
const { createAiRequests, waitForAiDocument } = require("./aiRequests.cjs");
const { canonicalPath } = require("../common/pathAccess.cjs");
const claudeConfig = require("./claudeConfig.cjs");
const claudeCodeConfig = require("./claudeCodeConfig.cjs");
const codexConfig = require("./codexConfig.cjs");
const formerName = require("./formerName.cjs");
const { createCodexConnection } = require("./codexConnection.cjs");
const { createSkillsMain } = require("./skillsMain.cjs");
const chatgptConfig = require("./chatgptConfig.cjs");
const { createFolderAccess, isWideFolder } = require("./folderAccess.cjs");
const { backupDir, backupTitle, cleanOrphans, clearBackup, clearBackupSync, listBackups, writeBackup } = require("./backups.cjs");

const isMac = process.platform === "darwin";
// 개발·점검용 환경 변수는 설치판에서 듣지 않는다
const DEV = !app.isPackaged;
const DEV_URL = (DEV && process.env.WEDOCS_DEV_URL) || "";
const DIST = path.join(__dirname, "../../dist-desktop");
const FONT_DIR = path.join(__dirname, "../fonts");
const PRELOAD = path.join(__dirname, "../preload.cjs");
const TABS_PRELOAD = path.join(__dirname, "../tabsPreload.cjs");
// AI 앱이 띄우는 MCP 서버. 설치판에서는 app.asar 밖(app.asar.unpacked)에 있다 (electron-builder.yml asarUnpack)
const MCP_SERVER = path.join(__dirname, "../mcp/server.cjs").replace(/app\.asar(?=[\\/])/, "app.asar.unpacked");
// 탭 줄 높이 (renderer/tabs/tabs.css의 .tabs와 같다)
const TAB_BAR_HEIGHT = 38;
// 앱 화면 주소는 예전 이름(wenote kodocs) 그대로 둔다: rhwp 화면(desktop/rhwp-studio)이 이 주소만 받고, 화면이 남긴 설정(localStorage)도 이 주소에 묶여 있다
const APP_SCHEME = "wenote-kodocs";
const APP_ORIGIN = `${APP_SCHEME}://app/`;
const DEFAULT_FORMAT = "hwpx";
const saveFilters = (format) => [{ name: DOC_TYPES[format].label, extensions: [DOC_TYPES[format].ext] }];
// 옛 HWP는 열기만 한다 (HWPX로 바꿔 열고 저장은 HWPX로)
const OPEN_FILTERS = [
  { name: "문서", extensions: [...DOC_EXTENSIONS, HWP.ext] },
  ...DOC_EXTENSIONS.map((ext) => ({ name: DOC_TYPES[ext].label, extensions: [ext] })),
  { name: `${HWP.label} (HWPX로 바꿔 열기)`, extensions: [HWP.ext] },
  { name: "모든 파일", extensions: ["*"] },
];
const DOC_EXTENSION = new RegExp(`\\.(${[...DOC_EXTENSIONS, HWP.ext].join("|")})$`, "i");
const IMAGE_FILTERS = [{ name: "그림", extensions: ["png", "jpg", "jpeg", "gif", "bmp"] }];
const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".woff2": "font/woff2",
  ".wasm": "application/wasm",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
};

// 자동 검사·개발 중에 실제 설정(최근 파일 등)을 건드리지 않도록 설정 폴더를 바꿀 수 있다
if (DEV && process.env.WEDOCS_USER_DATA) app.setPath("userData", process.env.WEDOCS_USER_DATA);
// 예전 이름(wenote kodocs)의 설정 폴더가 있으면 옮겨 쓴다 (최근 파일·AI가 볼 폴더·자동 보관본·문서 화면 설정)
if (app.isPackaged) formerName.adoptFormerUserData(app);

protocol.registerSchemesAsPrivileged([
  { scheme: APP_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } },
]);

/** 문서 화면의 webContents.id → 탭 하나의 문서 상태 */
const documents = new Map();
/** BrowserWindow.id → 창 { win, tabs, activeId, closing, allowClose } */
const hosts = new Map();
let settings;
let bridge = null;
let quitting = false;
// Claude Code에 연결돼 있나 (claude mcp get으로 켤 때·연결할 때 확인해 둔다)
let claudeCodeConnected = false;
const pendingOpen = [];

const samePath = (a, b) => !!a && !!b && (isMac ? a === b : a.toLowerCase() === b.toLowerCase());
const stateOf = (event) => documents.get(event.sender.id);
const hostOfSender = (event) => [...hosts.values()].find((host) => host.win.webContents === event.sender);
const focusedHost = () => {
  const win = BrowserWindow.getFocusedWindow();
  return (win && hosts.get(win.id)) || [...hosts.values()].at(-1) || null;
};
const focusedState = () => {
  const host = focusedHost();
  return host ? documents.get(host.activeId) : undefined;
};
const displayName = (state) => (state.filePath ? path.basename(state.filePath) : state.name || "새 탭");
/** 탭 문서의 형식: 파일 확장자, 새 문서면 만들 때 고른 형식 */
const formatOf = (state) => formatOfPath(state.filePath) || (DOC_TYPES[state.format] ? state.format : DEFAULT_FORMAT);
const isBlank = (state) => state && !state.closed && !state.filePath && !state.hasDoc && !state.dirty;
/** 이 탭이 그 파일을 열었나 (HWP를 바꿔 연 탭은 원본 .hwp 경로로도) */
const holds = (state, filePath) => samePath(state.filePath, filePath) || samePath(state.sourcePath, filePath);
/** 탭 문서가 있는 폴더 (HWP를 바꿔 연 탭은 원본 자리) */
const folderOf = (state) => (state?.filePath || state?.sourcePath ? path.dirname(state.filePath || state.sourcePath) : null);

// ── AI 통로에 알릴 열린 문서 목록 ─────────────────────────────────────

let sessionTimer = null;
const openDocumentList = () => {
  const focused = focusedHost();
  return [...hosts.values()].flatMap((host) =>
    host.tabs
      .filter((tab) => tab.hasDoc)
      .map((tab) => ({ tab: tab.id, loadId: tab.loadId, path: tab.filePath, source: tab.sourcePath || null, title: displayName(tab), format: formatOf(tab), dirty: tab.dirty, active: host === focused && host.activeId === tab.id }))
  );
};
const writeAiSession = () => {
  clearTimeout(sessionTimer);
  sessionTimer = setTimeout(() => bridge?.setDocuments(openDocumentList()), 150);
};

/** 탭 줄에 지금 탭 목록을 보낸다 */
const sendTabs = (host) => {
  writeAiSession();
  if (!host || host.win.isDestroyed()) return;
  host.win.webContents.send("tabs:update", {
    tabs: host.tabs.map((tab) => ({ id: tab.id, title: displayName(tab), dirty: tab.dirty, path: tab.filePath, ai: !!tab.aiBusy })),
    activeId: host.activeId,
  });
};

const updateTitle = (state) => {
  const { host } = state;
  sendTabs(host);
  const { win } = host;
  if (win.isDestroyed() || host.activeId !== state.id) return;
  win.setTitle(`${state.dirty && !isMac ? "● " : ""}${displayName(state)} - wedocs`);
  if (isMac) {
    win.setRepresentedFilename(state.filePath || "");
    win.setDocumentEdited(state.dirty);
  }
};

/** AI 앱 하나라도 연결돼 있나 */
const anyAiConnected = () => !!(claudeConfig.isConnected() || chatgptConfig.isConnected() || claudeCodeConnected);

const refreshMenu = () =>
  buildMenu({
    recentFiles: settings.get("recentFiles"),
    claudeConnected: claudeConfig.isConnected(),
    claudeCodeConnected,
    chatgptConnected: chatgptConfig.isConnected(),
    codexConnected: chatgptConfig.isConnected(),
    openaiConfigured: !!chatgptConfig.readServerEntry(),
    showMarginGuides: settings.get("showMarginGuides"),
    documentState: focusedState()?.menuState,
    actions: menuActions,
  });

const rememberRecent = (filePath) => {
  settings.addRecent(filePath);
  app.addRecentDocument(filePath);
  refreshMenu();
  for (const state of documents.values()) if (isBlank(state)) state.contents.send("app:recent", settings.get("recentFiles"));
};

const showError = (win, message, detail) => dialog.showMessageBox(win && !win.isDestroyed() ? win : undefined, { type: "error", message, detail, buttons: ["확인"] });
const showInfo = (win, message, detail) => dialog.showMessageBox(win && !win.isDestroyed() ? win : undefined, { type: "info", message, detail, buttons: ["확인"] });

// ── 창 ────────────────────────────────────────────────────────────────

const isVisibleOnSomeDisplay = (bounds) =>
  screen.getAllDisplays().some(({ workArea }) => {
    const x = Math.max(bounds.x, workArea.x);
    const y = Math.max(bounds.y, workArea.y);
    return Math.min(bounds.x + bounds.width, workArea.x + workArea.width) - x > 100 && Math.min(bounds.y + bounds.height, workArea.y + workArea.height) - y > 100;
  });

const nextWindowBounds = () => {
  const saved = settings.get("windowBounds");
  const size = { width: saved?.width || 1240, height: saved?.height || 900 };
  const current = BrowserWindow.getFocusedWindow();
  if (current) {
    const [x, y] = current.getPosition();
    const cascaded = { ...size, x: x + 28, y: y + 28 };
    return isVisibleOnSomeDisplay(cascaded) ? cascaded : size;
  }
  if (saved && Number.isFinite(saved.x) && isVisibleOnSomeDisplay(saved)) return { ...size, x: saved.x, y: saved.y };
  return size;
};

const createHost = () => {
  const win = new BrowserWindow({
    ...nextWindowBounds(),
    minWidth: 640,
    minHeight: 420,
    show: false,
    backgroundColor: "#e9ebf0",
    title: "wedocs",
    ...(isMac ? {} : { icon: path.join(__dirname, "../build/icon.png") }),
    webPreferences: { preload: TABS_PRELOAD, contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false },
  });
  const host = { win, tabs: [], activeId: null, closing: false, allowClose: false };
  hosts.set(win.id, host);
  win.once("ready-to-show", () => {
    if (DEV && process.env.WEDOCS_SMOKE) win.showInactive();
    else win.show();
  });
  win.on("page-title-updated", (event) => event.preventDefault());
  win.on("resize", () => layoutTabs(host));
  win.on("focus", () => { writeAiSession(); refreshMenu(); });
  win.on("close", (event) => handleHostClose(event, host));
  win.on("closed", () => {
    for (const tab of [...host.tabs]) destroyTab(tab, { closingHost: true });
    hosts.delete(win.id);
    if (quitting) app.quit();
  });
  win.webContents.on("will-navigate", (event) => event.preventDefault());
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  let hostCrashes = 0;
  win.webContents.on("render-process-gone", (_event, details) => {
    if (details.reason === "clean-exit" || host.closing || win.isDestroyed()) return;
    if (++hostCrashes <= 2) {
      win.webContents.reload();
      documents.get(host.activeId)?.contents.send("app:notice", { message: "탭 줄이 멈춰 다시 열었어요.", kind: "info" });
    } else showError(win, "탭 줄을 다시 열지 못했어요.", "문서의 자동 보관본과 설정은 남아 있어요. 앱을 다시 켜 주세요.");
  });
  win.loadURL(DEV_URL ? new URL("tabs.html", DEV_URL).href : `${APP_ORIGIN}tabs.html`);
  return host;
};

const layoutTabs = (host) => {
  if (host.win.isDestroyed()) return;
  const [width, height] = host.win.getContentSize();
  const bounds = { x: 0, y: TAB_BAR_HEIGHT, width, height: Math.max(0, height - TAB_BAR_HEIGHT) };
  for (const tab of host.tabs) tab.view.setBounds(bounds);
};

const activateTab = (host, id) => {
  const state = documents.get(id);
  if (!state || state.host !== host) return;
  host.activeId = id;
  for (const tab of host.tabs) tab.view.setVisible(tab.id === id);
  layoutTabs(host);
  updateTitle(state);
  refreshMenu();
  if (!host.win.isDestroyed() && host.win.isFocused()) state.contents.focus();
};

/** 문서 화면이 처음(또는 다른 파일을 열어 다시) 받을 내용 */
const payloadOf = (state) => ({
  tabId: state.id,
  loadId: state.loadId,
  filePath: state.filePath,
  name: displayName(state),
  bytes: state.bytes || null,
  format: formatOf(state),
  newDocument: !!state.newDocument,
  importedFrom: state.importedFrom || null,
  losses: state.losses || 0,
  restoredAt: state.restoredAt || null,
  reveal: !!state.reveal,
  recentFiles: settings.get("recentFiles"),
  zoom: settings.get("zoom"),
  showMarginGuides: settings.get("showMarginGuides"),
  aiFolders: settings.get("aiFolders") || [],
  aiConnected: anyAiConnected(),
  recoveryNotice: state.recoveryNotice || null,
});

/**
 * 창에 탭을 연다.
 * @param {object} [doc] { filePath, bytes } 또는 { newDocument: true, name } 또는 {} (시작 화면)
 */
const addTab = (host, doc = {}, { activate = true } = {}) => {
  const view = new WebContentsView({ webPreferences: { preload: PRELOAD, contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false } });
  view.setBackgroundColor("#e4e6ea");
  view.setVisible(false);
  host.win.contentView.addChildView(view);
  const contents = view.webContents;
  const state = {
    host,
    view,
    contents,
    get win() {
      return this.host.win;
    },
    id: contents.id,
    filePath: null,
    sourcePath: null,
    name: null,
    bytes: null,
    hasDoc: false,
    newDocument: false,
    reveal: false,
    dirty: false,
    ready: false,
    // 자동 보관본 이름 (탭마다 하나, backups.cjs)
    backupId: doc.backupId || crypto.randomUUID(),
    backupQueue: Promise.resolve(),
    waiters: [],
    crashes: [],
    menuState: null,
  };
  documents.set(state.id, state);
  loadDocInto(state, doc);
  const activeIndex = host.tabs.findIndex((tab) => tab.id === host.activeId);
  host.tabs.splice(activeIndex >= 0 ? activeIndex + 1 : host.tabs.length, 0, state);

  contents.on("render-process-gone", (_event, details) => {
    if (details.reason === "clean-exit" || state.closed) return;
    const now = Date.now();
    state.crashes = [...state.crashes.filter((time) => now - time < 60 * 1000), now];
    if (state.host.closing) cancelClosing(state.host);
    rejectAiRequests(state, "문서 화면이 멈췄어요.");
    const wasDirty = state.dirty;
    state.dirty = false;
    updateTitle(state);
    if (state.crashes.length <= 2) {
      state.recoveryNotice = { message: "문서 화면이 멈춰 다시 열었어요.", kind: "info" };
      // 고친 내용이 있었으면 마지막 자동 보관본으로, 없으면 파일에서 다시 연다
      state.backupQueue
        // 보관본으로 되살리지 못하면(목록에 없음·읽기 오류) 파일에서 다시 연다 (시작 화면이 되지 않게)
        .then(() => (wasDirty && state.hasBackup ? reloadFromBackup(state) : false))
        .then((restored) => (restored ? true : reloadFromDisk(state).then(() => false)))
        .then((restored) => {
          if (wasDirty) showError(state.win, `'${displayName(state)}' 탭이 멈춰서 다시 열었어요.`, restored ? "마지막 자동 보관본으로 되살렸어요. 그 뒤에 고친 내용은 사라졌을 수 있어요." : "저장하지 않은 고친 내용은 사라졌어요.");
        })
        .finally(() => {
          if (!contents.isDestroyed()) contents.reload();
        });
      return;
    }
    showError(null, `'${displayName(state)}' 탭이 계속 멈춰서 닫았어요.`, wasDirty && state.hasBackup ? "문서가 너무 크거나 망가졌을 수 있어요. 고친 내용은 자동 보관본으로 남겨 두었다가 다음에 켤 때 되살릴 수 있어요." : "문서가 너무 크거나 망가졌을 수 있어요.").then(() => destroyTab(state, { keepBackup: true }));
  });
  guardNavigation(contents);
  const loadUrl = DEV_URL || `${APP_ORIGIN}index.html`;
  let failedLoads = 0;
  contents.on("did-fail-load", (_event, code, _description, _url, isMainFrame) => {
    if (!isMainFrame || code === -3 || state.closed || host.closing) return;
    state.recoveryNotice = { message: "문서 화면을 불러오지 못해 다시 시도했어요.", kind: "info" };
    if (++failedLoads <= 2) setTimeout(() => { if (!contents.isDestroyed() && !state.closed) contents.loadURL(loadUrl).catch(() => {}); }, 250);
    else showError(state.win, "문서 화면을 열지 못했어요.", "문서와 자동 보관본은 그대로 남아 있어요. 앱을 다시 켜 주세요.");
  });
  contents.loadURL(loadUrl).catch(() => {});
  if (activate || !host.activeId) activateTab(host, state.id);
  else sendTabs(host);
  return state;
};

const loadDocInto = (state, doc) => {
  rejectAiRequests(state, "다른 문서를 열어 AI 부탁을 취소했어요.", "STALE_DOCUMENT");
  // 읽을 때마다 번호를 매겨, 앞선 화면(시작 화면 등)이 늦게 보낸 "다 읽었다"를 무시한다
  state.loadId = (state.loadId || 0) + 1;
  state.filePath = doc.filePath || null;
  state.fileRevision = doc.revision || null;
  // HWP를 HWPX로 바꿔 연 탭: 원본 .hwp 자리. filePath가 없으니 저장하면 새 HWPX 이름을 묻는다
  state.sourcePath = doc.sourcePath || null;
  state.importedFrom = doc.importedFrom || null;
  state.losses = doc.losses || 0;
  state.name = doc.name || null;
  state.bytes = doc.bytes || null;
  state.newDocument = !!doc.newDocument;
  state.format = doc.format || formatOfPath(doc.filePath) || DEFAULT_FORMAT;
  state.hasDoc = !!(doc.bytes || doc.newDocument);
  state.reveal = !!doc.reveal;
  state.restoredAt = doc.restoredAt || null;
  if (doc.backupId) state.backupId = doc.backupId;
  state.ready = false;
  state.menuState = null;
  if (state.filePath || state.sourcePath) rememberRecent(state.filePath || state.sourcePath);
};

const reloadFromDisk = async (state) => {
  if (!state.filePath && !state.sourcePath) return;
  try {
    loadDocInto(state, await readOpenableFile(state.filePath || state.sourcePath));
  } catch {
    // 파일이 없어졌으면 가진 내용으로 다시 띄운다
  }
};

/** 탭의 자동 보관본으로 다시 연다 (멈춘 탭 되살리기). 되살렸으면 true */
const reloadFromBackup = async (state) => {
  const backup = listBackups(backupDir(app.getPath("userData"))).find((item) => item.id === state.backupId);
  if (!backup) return false;
  try {
    const bytes = new Uint8Array(await fs.promises.readFile(backup.file));
    loadDocInto(state, { filePath: state.filePath, revision: backup.revision, sourcePath: state.sourcePath, importedFrom: state.importedFrom, name: state.name, format: backup.format, bytes, losses: backup.losses, restoredAt: backup.savedAt });
    return true;
  } catch {
    return false;
  }
};

/** 보관본 하나 → 탭으로 열 문서. 원래 파일 자리를 지켜 저장하면 그리로 간다 (HWP를 바꿔 연 문서는 여전히 새 HWPX 이름을 묻는다) */
const docOfBackup = async (backup) => {
  const bytes = new Uint8Array(await fs.promises.readFile(backup.file));
  const common = { bytes, revision: backup.revision, losses: backup.losses, format: backup.format, backupId: backup.id, restoredAt: backup.savedAt };
  if (backup.filePath) return { ...common, filePath: backup.filePath };
  if (backup.sourcePath) return { ...common, sourcePath: backup.sourcePath, name: path.basename(backup.sourcePath), importedFrom: HWP.ext };
  return { ...common, name: backup.name || "새 문서" };
};

/** 켤 때: 지난번에 저장하지 않고 꺼져 남은 보관본이 있으면 되살릴지 묻는다 */
const offerBackups = async () => {
  const dir = backupDir(app.getPath("userData"));
  // 짝 없이 남은 문서·쓰다 만 파일은 지운다 (지금 탭이 쓰는 것은 빼고)
  cleanOrphans(dir, new Set([...documents.values()].map((state) => state.backupId)));
  const found = listBackups(dir).filter((backup) => ![...documents.values()].some((state) => state.backupId === backup.id));
  if (!found.length) return;
  const when = (backup) => new Date(backup.savedAt).toLocaleString("ko-KR", { month: "long", day: "numeric", hour: "2-digit", minute: "2-digit" });
  const list = found.slice(0, 8).map((backup) => `• ${backupTitle(backup)} (${when(backup)})`);
  if (found.length > 8) list.push(`… 외 ${found.length - 8}개`);
  const { response } = await dialog.showMessageBox(focusedHost()?.win, {
    type: "question",
    message: `저장하지 않은 문서 ${found.length}개를 되살릴까요?`,
    detail: `wedocs가 저장하지 않고 꺼졌을 때 남겨 둔 자동 보관본이에요.\n${list.join("\n")}\n\n되살린 문서는 저장하기 전까지 원래 파일을 바꾸지 않아요.`,
    buttons: ["되살리기", "나중에", "버리기"],
    defaultId: 0,
    cancelId: 1,
    noLink: true,
  });
  if (response === 2) {
    for (const backup of found) await clearBackup(dir, backup.id);
    return;
  }
  if (response !== 0) return;
  for (const backup of found) {
    try {
      openDoc(await docOfBackup(backup), focusedState());
    } catch {
      // 읽지 못한 보관본은 남겨 둔다
    }
  }
};

const createWindow = (doc = {}) => addTab(createHost(), doc).host.win;

const openTab = (doc = {}, host = focusedHost()) => {
  if (!host || host.win.isDestroyed() || host.closing) return addTab(createHost(), doc);
  const state = addTab(host, doc);
  if (host.win.isMinimized()) host.win.restore();
  host.win.focus();
  return state;
};

/** 문서를 연다: 손대지 않은 시작 화면 탭이면 그 탭에, 아니면 새 탭으로 */
const openDoc = (doc, source = focusedState()) => {
  if (isBlank(source)) {
    loadDocInto(source, doc);
    source.contents.send("doc:load", payloadOf(source));
    updateTitle(source);
    activateTab(source.host, source.id);
    source.win.focus();
    return source;
  }
  return openTab(doc, source?.host);
};

/** 탭의 자동 보관본을 쓰거나(bytes) 지운다(null). 탭마다 차례로 (지우기가 쓰기보다 먼저 끝나 보관본이 남지 않게) */
/** 닫기로 한 탭들의 보관본 이름 (끝낼 때 남은 쓰기가 다시 만들었으면 지운다) */
const discardedBackups = new Set();

const queueBackup = (state, backup) => {
  const dir = backupDir(app.getPath("userData"));
  const snapshot = backup && { ...backup, filePath: state.filePath, revision: state.fileRevision, sourcePath: state.sourcePath, name: displayName(state) };
  state.backupQueue = state.backupQueue
    .then(() =>
      backup
        ? state.discarded
          ? null
          : writeBackup(dir, state.backupId, snapshot).then((ok) => {
            state.hasBackup = ok || state.hasBackup;
          })
        : clearBackup(dir, state.backupId).then(() => {
            state.hasBackup = false;
          })
    )
    .catch(() => {});
  return state.backupQueue;
};

const destroyTab = (state, { closingHost = false, keepBackup = false } = {}) => {
  if (state.closed) return;
  state.closed = true;
  // 닫기로 한 탭(저장했거나 '저장 안 함')의 보관본은 지운다. 계속 멈춰서 닫은 탭은 다음에 되살리게 둔다
  if (!keepBackup) {
    // 앱을 끝내는 길이면 비동기 지우기를 기다리지 않고 꺼지므로 바로 지우고, 끝낼 때(will-quit) 한 번 더 지운다
    state.discarded = true;
    discardedBackups.add(state.backupId);
    clearBackupSync(backupDir(app.getPath("userData")), state.backupId);
    queueBackup(state, null);
  }
  rejectAiRequests(state, "탭이 닫혔어요.");
  const { host, view, contents } = state;
  documents.delete(state.id);
  host.tabs = host.tabs.filter((tab) => tab !== state);
  if (!contents.isDestroyed()) contents.close();
  if (!host.win.isDestroyed()) host.win.contentView.removeChildView(view);
  if (closingHost) return;
  if (!host.tabs.length) {
    if (!host.closing && hosts.size === 1) settings.set("openFiles", []);
    // 탭의 X는 그 탭만 닫는다: 마지막 탭이면 빈 탭(시작 화면)을 남긴다. 창을 닫거나 앱을 끝낼 때만 창을 닫는다
    if (!host.closing && !quitting && !host.win.isDestroyed()) { addTab(host); return; }
    host.allowClose = true;
    if (!host.win.isDestroyed()) host.win.close();
    return;
  }
  if (host.activeId === state.id) activateTab(host, host.tabs[Math.min(host.tabs.length - 1, Math.max(0, host.closedIndex ?? 0))].id);
  else sendTabs(host);
  if (host.closing) requestCloseTab(host.tabs[0]);
};

const cancelClosing = (host) => {
  if (host) host.closing = false;
  quitting = false;
};

const requestCloseTab = (state) => {
  if (!state || state.closed) return;
  const { host, contents } = state;
  host.closedIndex = host.tabs.indexOf(state);
  if (state.dirty && !contents.isDestroyed() && !contents.isCrashed()) {
    if (state.asking) return;
    state.asking = true;
    activateTab(host, state.id);
    const response = dialog.showMessageBoxSync(host.win, {
      type: "warning",
      message: `'${displayName(state)}'의 변경 내용을 저장할까요?`,
      detail: "저장하지 않으면 고친 내용이 사라져요.",
      buttons: ["저장", "저장 안 함", "취소"],
      defaultId: 0,
      cancelId: 2,
      noLink: true,
    });
    state.asking = false;
    if (response === 0) contents.send("app:close-request", "save");
    else if (response === 1) destroyTab(state);
    else cancelClosing(host);
    return;
  }
  destroyTab(state);
};

const handleHostClose = (event, host) => {
  if (host.allowClose || !host.tabs.length) {
    if (!host.win.isFullScreen()) settings.set("windowBounds", host.win.getNormalBounds());
    return;
  }
  event.preventDefault();
  if (host.closing) return;
  host.closing = true;
  if (hosts.size === 1) settings.set("openFiles", host.tabs.map((tab) => tab.filePath || tab.sourcePath).filter(Boolean));
  requestCloseTab(host.tabs.find((tab) => tab.id === host.activeId) || host.tabs[0]);
};

const isAppUrl = (url) => (DEV_URL ? url.startsWith(DEV_URL) : url.startsWith(APP_ORIGIN));

const guardNavigation = (contents) => {
  contents.on("will-navigate", (event, url) => {
    if (isAppUrl(url)) return;
    event.preventDefault();
    openLink(url);
  });
  contents.setWindowOpenHandler(({ url }) => {
    openLink(url);
    return { action: "deny" };
  });
  contents.on("will-attach-webview", (event) => event.preventDefault());
  contents.on("did-finish-load", () => contents.setVisualZoomLevelLimits(1, 1).catch(() => {}));
};

const openLink = (url) => {
  try {
    const parsed = new URL(url);
    if (["http:", "https:", "mailto:"].includes(parsed.protocol)) shell.openExternal(url);
  } catch {
    // 잘못된 주소는 무시한다
  }
};

// ── 파일 열기 ─────────────────────────────────────────────────────────

const loadDocFile = async (filePath, win) => {
  try {
    return await readOpenableFile(filePath);
  } catch (error) {
    if (error.code === "ENOENT") {
      settings.removeRecent(filePath);
      refreshMenu();
    }
    await showError(win, `'${path.basename(filePath)}'을(를) 열지 못했어요.`, error.code === "ENOENT" ? "파일이 없어요." : describeFileCode(error.code) || error.message);
    return null;
  }
};

/** 파일을 탭으로 연다 (이미 열려 있으면 그 탭으로) */
const openPaths = async (paths, source = focusedState()) => {
  let reusable = source;
  let last = null;
  for (const item of paths) {
    const filePath = path.resolve(item);
    const opened = [...documents.values()].find((state) => holds(state, filePath));
    if (opened) {
      activateTab(opened.host, opened.id);
      if (opened.win.isMinimized()) opened.win.restore();
      opened.win.focus();
      last = opened;
      continue;
    }
    const doc = await loadDocFile(filePath, reusable?.win);
    if (!doc) continue;
    const meanwhile = [...documents.values()].find((state) => holds(state, filePath));
    if (meanwhile) {
      activateTab(meanwhile.host, meanwhile.id);
      last = meanwhile;
      continue;
    }
    reusable = openDoc(doc, reusable);
    last = reusable;
  }
  return last;
};

const filesFromArgv = (argv, cwd) =>
  argv
    .slice(process.defaultApp ? 2 : 1)
    .filter((arg) => arg && !arg.startsWith("-"))
    .map((arg) => path.resolve(cwd, arg))
    .filter((filePath) => {
      try {
        return fs.statSync(filePath).isFile() && (isOpenablePath(filePath) || isOldDocPath(filePath));
      } catch {
        return false;
      }
    });

const openDialog = async () => {
  const state = focusedState();
  const result = await dialog.showOpenDialog(state?.win, {
    title: "열기",
    defaultPath: folderOf(state) || app.getPath("documents"),
    properties: ["openFile", "multiSelections"],
    filters: OPEN_FILTERS,
  });
  if (!result.canceled) await openPaths(result.filePaths, state);
};

const newDocument = (host, format = DEFAULT_FORMAT) => {
  const source = focusedState();
  const doc = { newDocument: true, format: DOC_TYPES[format] ? format : DEFAULT_FORMAT, name: "새 문서" };
  if (isBlank(source) && (!host || source.host === host)) return openDoc(doc, source);
  return openTab(doc, host || source?.host);
};

// ── 메뉴 ──────────────────────────────────────────────────────────────

const sendToFocused = (command) => {
  const state = focusedState();
  if (state && !state.contents.isDestroyed()) state.contents.send("menu:command", command);
};

const readTextAsset = (name) => {
  for (const candidate of [path.join(__dirname, "../..", name), path.join(process.resourcesPath || "", name)]) {
    try {
      return fs.readFileSync(candidate, "utf8");
    } catch {
      // 다음 자리에서 찾는다
    }
  }
  return null;
};

const showTextFile = async (title, name) => {
  const text = readTextAsset(name);
  if (!text) {
    showError(focusedHost()?.win, `${title}을(를) 찾지 못했어요.`);
    return;
  }
  const file = path.join(app.getPath("temp"), `wedocs-${name}${path.extname(name) ? "" : ".txt"}`);
  fs.writeFileSync(file, text);
  shell.openPath(file);
};

// ── AI 연결 (Claude Desktop · Claude Code · ChatGPT Desktop, MCP) ─────

const aiEntry = () =>
  claudeConfig.serverEntry({
    execPath: process.execPath,
    serverPath: MCP_SERVER,
    userDataDir: app.getPath("userData"),
    // 개발 실행(electron .)은 앱 폴더를 함께 줘야 MCP 서버가 앱을 켤 수 있다
    appDir: app.isPackaged ? undefined : app.getAppPath(),
  });

const pickAiFolders = async (win) => {
  const current = settings.get("aiFolders") || [];
  const state = focusedState();
  const result = await dialog.showOpenDialog(win, {
    title: "AI가 볼 문서 폴더 고르기 (Claude · ChatGPT · Claude Code 공통)",
    buttonLabel: "이 폴더 고르기",
    defaultPath: current[0] || folderOf(state) || app.getPath("documents"),
    properties: ["openDirectory", "multiSelections", "createDirectory"],
  });
  if (result.canceled || !result.filePaths.length) return null;
  return result.filePaths;
};

const portableBlocked = async (win, appName) => {
  if (!process.env.PORTABLE_EXECUTABLE_FILE) return false;
  await showError(win, `포터블판은 ${appName}에 연결할 수 없어요.`, "설치판 wedocs를 설치한 뒤 연결해 주세요.");
  return true;
};

const WHAT_AI_CAN_DO =
  "AI는 고른 폴더 안의 HWPX·Word(DOCX) 문서와 지금 wedocs에 열린 문서를 읽고 고칠 수 있어요. 옛 HWP 문서는 HWPX로 바꿔 읽고, 고친 것은 HWPX로 저장해요. " +
  "고칠 때는 이 앱에서 문서를 열어 그 자리에서 고치므로 고치는 모습을 바로 보고, Ctrl+Z로 되돌릴 수 있어요. 저장은 내가 할 때만 돼요.";
const EXAMPLES = '예: "wedocs에서 지금 보는 문서의 날짜를 10월 15일로 바꿔 줘", "이 신청서 표를 채워 줘", "회의록을 HWPX로 새로 만들어 줘"';

const connectClaude = async () => {
  const win = focusedState()?.win;
  if (await portableBlocked(win, "Claude Desktop")) return;
  const [configFile] = claudeConfig.configPaths();
  if (!claudeConfig.isClaudeInstalled()) {
    await showError(win, "Claude Desktop을 찾지 못했어요.", `Claude Desktop을 설치하고 한 번 켠 뒤 다시 해 주세요.\n(설정 파일 자리: ${configFile})`);
    return;
  }
  const { response } = await dialog.showMessageBox(win, {
    type: "info",
    message: "Claude Desktop이 HWPX·Word 문서를 읽고 고칠 수 있게 연결할까요?",
    detail: `AI가 볼 문서 폴더를 고르면 Claude Desktop 설정에 wedocs를 더해요.\n${WHAT_AI_CAN_DO}\n\n설정 파일: ${configFile}`,
    buttons: [settings.get("aiFolders")?.length ? "연결" : "폴더 고르고 연결", "취소"],
    defaultId: 0,
    cancelId: 1,
    noLink: true,
  });
  if (response !== 0) return;
  const folders = settings.get("aiFolders")?.length ? settings.get("aiFolders") : await pickAiFolders(win);
  if (!folders) return;
  try {
    claudeConfig.connectServer(aiEntry());
  } catch (error) {
    await showError(win, "Claude Desktop 설정을 고치지 못했어요.", error.message);
    return;
  }
  settings.set("aiFolders", folders);
  refreshMenu();
  broadcast("ai:settings", { aiFolders: folders, aiConnected: true });
  await showInfo(
    win,
    "Claude Desktop에 연결했어요.",
    `Claude Desktop을 완전히 끄고(${isMac ? "메뉴 막대의 Claude → 끝내기" : "작업 표시줄 오른쪽 Claude 아이콘 → 끝내기"}) 다시 켜면 wedocs 도구가 보여요.\n${EXAMPLES}\n\nAI가 볼 문서 폴더:\n${folders.join("\n")}`
  );
};

const connectChatGPT = async () => {
  const win = focusedState()?.win;
  if (await portableBlocked(win, "ChatGPT Desktop")) return;
  const { response } = await dialog.showMessageBox(win, {
    type: "info",
    message: "ChatGPT Desktop이 HWPX·Word 문서를 읽고 고칠 수 있게 연결할까요?",
    detail:
      "로컬 MCP를 지원하는 ChatGPT Desktop의 설정에 wedocs를 더해요. Codex와 같은 설정을 써요. 문서 폴더는 Claude 연결과 같이 써요.\n" +
      `${WHAT_AI_CAN_DO}\n\n설정 파일: ${chatgptConfig.configPath()}`,
    buttons: [settings.get("aiFolders")?.length ? "연결" : "폴더 고르고 연결", "취소"],
    defaultId: 0,
    cancelId: 1,
    noLink: true,
  });
  if (response !== 0) return;
  const folders = settings.get("aiFolders")?.length ? settings.get("aiFolders") : await pickAiFolders(win);
  if (!folders) return;
  try {
    chatgptConfig.connectServer(aiEntry());
  } catch (error) {
    await showError(win, "ChatGPT Desktop 설정을 고치지 못했어요.", error.message);
    return;
  }
  settings.set("aiFolders", folders);
  refreshMenu();
  broadcast("ai:settings", { aiFolders: folders, aiConnected: true });
  await showInfo(
    win,
    "ChatGPT Desktop 연결 설정을 저장했어요.",
    "ChatGPT Desktop의 설정 → MCP servers에서 wedocs를 확인하고 Restart를 누르거나 앱을 완전히 껐다 켜 주세요. " +
      "MCP servers 메뉴가 없다면 그 기능을 지원하는 Desktop 버전이 필요해요.\n" +
      `${EXAMPLES}\n\nAI가 볼 문서 폴더:\n${folders.join("\n")}`
  );
};

// ── Claude Code 연결 ──────────────────────────────────────────────────
// Claude Code(터미널)의 명령(claude mcp add-json/remove/get)으로 넣고 뺀다 (claudeCodeConfig.cjs → 가족 앱 공통 claudeCode.cjs).
// 연결 여부는 claude를 불러야 알 수 있어(몇 초 걸린다) 켤 때 한 번, 넣고 뺀 뒤에 다시 보고 메뉴에 기억해 둔다.

/** 지금 보는 탭 문서 화면에 잠깐 알림을 띄운다 (대화상자처럼 막지 않는다. 새로 연 터미널 창에서 초점을 뺏지 않게) */
const notifyFocused = (message, kind = "info") => {
  const state = focusedState();
  if (state && !state.closed && !state.contents.isDestroyed()) state.contents.send("app:notice", { message, kind });
};

const claudeNotFoundDetail = () =>
  isMac
    ? "PATH와 ~/.local/bin에서 claude를 찾지 못했어요."
    : "PATH와 사용자 설치 폴더에서 Claude Code 실행 파일을 찾지 못했어요.";

/**
 * Claude Code에 연결하지 못했을 때: 대화창에 붙여 넣을 등록 요청을 복사하게 한다.
 * claude를 못 찾은 경우(notFound)에는 설치 안내도 연다.
 */
const offerClaudeCodeRequest = async (win, message, detail, { notFound = false } = {}) => {
  const buttons = notFound ? ["등록 요청 복사", "설치 안내 열기", "닫기"] : ["등록 요청 복사", "닫기"];
  const { response } = await dialog.showMessageBox(win, {
    type: "warning",
    message,
    detail:
      `${detail}\n\n` +
      (notFound ? "Claude Code를 아직 설치하지 않았다면 '설치 안내 열기'를 눌러 주세요. " : "") +
      "'등록 요청 복사'를 누르고 Claude Code 대화창에 붙여 넣으면, Claude가 알아서 wedocs를 등록해요.",
    buttons,
    defaultId: 0,
    cancelId: buttons.length - 1,
    noLink: true,
  });
  if (notFound && response === 1) {
    shell.openExternal(claudeCodeConfig.INSTALL_URL);
    return;
  }
  if (response !== 0) return;
  clipboard.writeText(claudeCodeConfig.registrationRequest(aiEntry()));
  await showInfo(win, "등록 요청을 복사했어요.", "Claude Code 대화창에 붙여 넣고 보내세요. 등록이 끝나면 Claude Code를 새로 열면(또는 /mcp) 이 앱의 도구가 보여요.");
};

/**
 * Claude Code에 wedocs를 넣는다. 넣으면 true.
 * @param {{ opening?: boolean }} [options] opening: "Claude Code 열기"에서 불렀다 (끝난 뒤 안내 창 없이 바로 연다)
 */
const connectClaudeCode = async ({ opening = false } = {}) => {
  const win = focusedState()?.win;
  if (await portableBlocked(win, "Claude Code")) return false;
  const claude = claudeCodeConfig.findClaude();
  const { response } = await dialog.showMessageBox(win, {
    type: "info",
    message: "Claude Code가 HWPX·Word 문서를 읽고 고칠 수 있게 연결할까요?",
    detail:
      `AI가 볼 문서 폴더를 고르면 Claude Code에 wedocs를 사용자 범위(user)로 등록해요 (claude mcp add-json). 어느 폴더에서 Claude Code를 켜도 쓸 수 있어요. 문서 폴더는 Claude Desktop·ChatGPT 연결과 같이 써요.\n${WHAT_AI_CAN_DO}\n\n` +
      (claude ? `Claude Code: ${claude}` : "Claude Code(claude)를 찾지 못했어요. 폴더를 고른 뒤 등록 요청을 복사해 Claude Code 대화창에 붙여 넣을 수 있어요."),
    buttons: ["폴더 고르고 연결", "취소"],
    defaultId: 0,
    cancelId: 1,
    noLink: true,
  });
  if (response !== 0) return false;
  const folders = await pickAiFolders(win);
  if (!folders) return false;
  settings.set("aiFolders", folders);
  broadcast("ai:settings", { aiFolders: folders });
  if (!claude) {
    await offerClaudeCodeRequest(win, "Claude Code(claude)를 찾지 못했어요.", claudeNotFoundDetail(), { notFound: true });
    return false;
  }
  try {
    await claudeCodeConfig.connect(claude, aiEntry());
  } catch (error) {
    await offerClaudeCodeRequest(win, "Claude Code에 등록하지 못했어요.", error.message);
    return false;
  }
  claudeCodeConnected = true;
  refreshMenu();
  broadcast("ai:settings", { aiFolders: folders, aiConnected: true });
  if (opening) return true;
  const { response: next } = await dialog.showMessageBox(win, {
    type: "info",
    message: "Claude Code에 연결했어요.",
    detail:
      "'Claude Code 열기'를 누르면 새 터미널 창에 Claude Code가 지금 보는 문서의 폴더에서 열려요. " +
      `이미 켜 둔 Claude Code는 새로 열거나 대화창에서 /mcp를 누르면 이 앱의 도구가 보여요.\n${EXAMPLES}\n\nAI가 볼 문서 폴더:\n${folders.join("\n")}`,
    buttons: ["Claude Code 열기", "확인"],
    defaultId: 0,
    cancelId: 1,
    noLink: true,
  });
  if (next === 0) await openClaudeCode();
  return true;
};

/** 읽기만 하는 wedocs 도구. 앱에서 연 Claude Code 창에서는 묻지 않고 쓴다 (고치는 도구는 Claude Code가 그대로 묻는다) */
const READ_ONLY_TOOLS = require("../mcp/server.cjs")
  .TOOLS.filter((tool) => tool.annotations?.readOnlyHint === true)
  .map((tool) => tool.name);

/** 새로 연 Claude Code의 첫 부탁: wedocs에 붙었는지 바로 보이게 열린 문서만 확인한다 (문서 내용은 읽지 않는다) */
const CLAUDE_CODE_PROMPT = "wedocs 도구(get_open_documents)로 지금 wedocs에서 보는 문서를 확인하고, 그 문서로 무엇을 도와줄지 짧게 물어봐 줘.";

/**
 * 새 터미널 창에 Claude Code를 연다. 아직 연결하지 않았으면 먼저 연결한다.
 * 지금 보는 문서의 폴더(없으면 AI가 볼 문서 폴더)에서 연다.
 */
const openClaudeCode = () => startClaudeCode(CLAUDE_CODE_PROMPT);

const startClaudeCode = async (prompt) => {
  const state = focusedState();
  const win = state?.win;
  if (await portableBlocked(win, "Claude Code")) return;
  const claude = claudeCodeConfig.findClaude();
  if (!claude) {
    await offerClaudeCodeRequest(win, "Claude Code(claude)를 찾지 못했어요.", claudeNotFoundDetail(), { notFound: true });
    return;
  }
  // 켤 때 확인이 아직 끝나지 않았을 수 있어 한 번 더 본다
  if (!claudeCodeConnected) claudeCodeConnected = await claudeCodeConfig.isConnected(claude).catch(() => false);
  if (!claudeCodeConnected && !(await connectClaudeCode({ opening: true }))) return;
  // HWP를 바꿔 연 탭은 원본 .hwp 자리
  const activeFile = state?.filePath || state?.sourcePath || null;
  const cwd = claudeCodeConfig.startFolder({ activeFile, folders: settings.get("aiFolders") || [] });
  try {
    await claudeCodeConfig.openTerminal({ claude, cwd, prompt, readOnlyTools: READ_ONLY_TOOLS });
  } catch (error) {
    await showError(win, "Claude Code를 열지 못했어요.", error.message);
    return;
  }
  refreshMenu();
  broadcast("ai:settings", { aiConnected: true });
  notifyFocused(`Claude Code를 새 창에서 열었어요: ${cwd}`);
};

const disconnectClaudeCode = async () => {
  const win = focusedState()?.win;
  const claude = claudeCodeConfig.findClaude();
  if (!claude) {
    await showError(win, "Claude Code(claude)를 찾지 못했어요.", `Claude Code 대화창에서 "claude mcp remove --scope user ${claudeCodeConfig.SERVER_NAME}"을 실행해 달라고 부탁해 주세요.`);
    return;
  }
  try {
    await claudeCodeConfig.disconnect(claude);
  } catch (error) {
    await showError(win, "Claude Code 연결을 끊지 못했어요.", error.message);
    return;
  }
  claudeCodeConnected = false;
  refreshMenu();
  broadcast("ai:settings", { aiConnected: anyAiConnected() });
  await showInfo(win, "Claude Code 연결을 끊었어요.", "Claude Code를 새로 열면 반영돼요.");
};

/** 켤 때 Claude Code 연결 상태를 확인해 메뉴에 보인다 (기다리지 않는다). 설치판 자리가 바뀌었으면 다시 넣는다 */
const refreshClaudeCodeState = async () => {
  const claude = claudeCodeConfig.findClaude();
  if (!claude) return;
  let moveError = null;
  try {
    const description = await claudeCodeConfig.getServer(claude);
    claudeCodeConnected = claudeCodeConfig.isHealthy(description);
    // 설치판을 옮겨 실행 파일 자리가 바뀌었으면 다시 넣는다 (개발 실행·포터블판은 자리가 늘 바뀌니 다시 넣지 않는다)
    if (description !== null && app.isPackaged && !process.env.PORTABLE_EXECUTABLE_FILE && !claudeCodeConfig.pointsTo(description, aiEntry())) {
      try {
        await claudeCodeConfig.connect(claude, aiEntry());
      claudeCodeConnected = await claudeCodeConfig.isConnected(claude);
      } catch (error) {
        moveError = error;
        // 빼고 넣기 사이에 실패하면 연결이 사라졌을 수 있다
        claudeCodeConnected = await claudeCodeConfig.isConnected(claude).catch(() => false);
      }
    }
  } catch {
    // 다음에 연결 메뉴에서 오류를 확인할 수 있다
  }
  refreshMenu();
  if (claudeCodeConnected) broadcast("ai:settings", { aiConnected: true });
  // 빼고 다시 넣다 실패해 연결이 사라졌으면 말없이 두지 않고 알린다
  if (moveError && !claudeCodeConnected) {
    await offerClaudeCodeRequest(
      focusedHost()?.win,
      "Claude Code 연결을 새 설치 자리로 옮기지 못했어요.",
      `wedocs를 옮겨 설치해서 Claude Code 연결을 다시 넣다가 실패했어요. 지금은 Claude Code에서 wedocs 도구가 보이지 않아요.\n${moveError.message}`
    );
  }
};

const chooseAiFolders = async () => {
  const win = focusedState()?.win;
  const folders = await pickAiFolders(win);
  if (!folders) return;
  settings.set("aiFolders", folders);
  broadcast("ai:settings", { aiFolders: folders });
  await showInfo(win, "AI가 볼 문서 폴더를 바꿨어요.", folders.join("\n"));
};

const disconnect = async (config, appName, after) => {
  const win = focusedState()?.win;
  try {
    config.uninstallServer();
  } catch (error) {
    await showError(win, `${appName} 설정을 고치지 못했어요.`, error.message);
    return;
  }
  refreshMenu();
  broadcast("ai:settings", { aiConnected: anyAiConnected() });
  await showInfo(win, `${appName} 연결을 끊었어요.`, after);
};

/** 예전 이름(wenote kodocs, 'wenote-kodocs')으로 넣은 AI 연결을 'wedocs'로 옮긴다 (설치판만, 한 번) */
const migrateFormerAi = () => {
  if (!app.isPackaged || process.env.PORTABLE_EXECUTABLE_FILE || settings.get("formerAiMigrated")) return;
  formerName.migrateDesktopAi({ entry: aiEntry(), claudeConfig, chatgptConfig });
};
const migrateFormerClaudeCode = async () => {
  if (!app.isPackaged || process.env.PORTABLE_EXECUTABLE_FILE || settings.get("formerAiMigrated")) return;
  try {
    await formerName.migrateClaudeCode({ entry: aiEntry(), claudeCodeConfig });
    settings.set("formerAiMigrated", true);
  } catch {
    // claude가 답하지 않으면 다음에 켤 때 다시 옮긴다
  }
};

/** 설치판을 옮기거나 새로 설치해 실행 파일 자리가 바뀌었으면 연결 설정을 따라 고친다 (연결한 경우에만) */
const refreshAiEntries = () => {
  if (!app.isPackaged || process.env.PORTABLE_EXECUTABLE_FILE) return;
  for (const config of [claudeConfig, chatgptConfig]) {
    try {
      config.refreshServerEntry(aiEntry());
    } catch {
      // 다음에 연결 메뉴에서 오류를 확인할 수 있다
    }
  }
};

const broadcast = (channel, payload) => {
  for (const state of documents.values()) if (!state.contents.isDestroyed()) state.contents.send(channel, payload);
};

// ── AI 통로: MCP 서버의 부탁을 문서 화면에 넘긴다 ─────────────────────

const aiRequests = createAiRequests();

/** 문서 화면에 AI 부탁을 보내고 답을 기다린다 */
const askTab = (...args) => aiRequests.ask(...args);

const rejectAiRequests = (state, message, code) => {
  aiRequests.rejectForState(state, message, code);
  for (const ready of state.waiters.splice(0)) ready(Object.assign(new Error(message), { code: code || "NO_TAB" }));
};

ipcMain.on("ai:response", (event, payload) => aiRequests.answer(event.sender, payload));

/** 문서 화면이 문서를 다 읽을 때까지 기다린다 */
const whenReady = (state, timeout = 30_000, context = {}) => waitForAiDocument(state, { ...context, timeout });

const tabOf = (id, expectedLoadId) => {
  const state = documents.get(Number(id));
  if (!state || !state.hasDoc) throw Object.assign(new Error(`tab:${id} 문서가 없어요. get_open_documents로 다시 확인해 주세요.`), { code: "NO_TAB" });
  if (expectedLoadId !== undefined && (!Number.isSafeInteger(expectedLoadId) || state.loadId !== expectedLoadId)) throw Object.assign(new Error("탭의 문서가 바뀌었어요. get_open_documents로 다시 확인해 주세요."), { code: "STALE_DOCUMENT" });
  return state;
};

const readyTab = async (id, expectedLoadId, context) => {
  const state = tabOf(id, expectedLoadId), loadId = state.loadId;
  await whenReady(state, 30_000, context);
  return tabOf(id, loadId);
};

const showTab = (state) => {
  activateTab(state.host, state.id);
  if (state.win.isMinimized()) state.win.restore();
};

/** AI가 폴더를 더 보게 해 달라고 할 때 (request_folder_access): 사용자가 허락해야만 더한다 */
const folderAccess = createFolderAccess({
  getFolders: () => settings.get("aiFolders") || [],
  setFolders: (folders) => {
    settings.set("aiFolders", folders);
    broadcast("ai:settings", { aiFolders: folders });
  },
  ask: async ({ folder, reason, signal }) => {
    if (!hosts.size) createWindow({});
    const win = focusedHost()?.win;
    if (win && !win.isDestroyed()) {
      if (win.isMinimized()) win.restore();
      win.show();
      win.focus();
    }
    const { response } = await dialog.showMessageBox(win && !win.isDestroyed() ? win : undefined, {
      type: "question",
      title: "AI가 볼 문서 폴더",
      message: "AI가 이 폴더를 보려고 해요",
      detail:
        `${folder}\n\n${reason ? `AI가 밝힌 까닭: ${reason}\n\n` : ""}` +
        // 드라이브 전체·사용자 폴더 전체처럼 넓은 곳은 따로 알린다
        (isWideFolder(folder, app.getPath("home")) ? "⚠ 드라이브(또는 사용자 폴더) 전체예요. 문서가 있는 폴더만 고르는 편이 안전해요.\n\n" : "") +
        "허락하면 AI가 이 폴더(안의 폴더까지)의 HWPX·Word·HWP 문서를 읽고 고칠 수 있어요. 메뉴 AI → 'AI가 볼 문서 폴더…'에서 언제든 바꿀 수 있어요.",
      buttons: ["허락", "거절"],
      defaultId: 1,
      cancelId: 1,
      noLink: true,
      // AI 앱이 부탁을 거두면 창을 닫는다 (거절과 같다)
      signal,
    });
    return response === 0;
  },
});

const aiHandlers = {
  ping: async () => ({ version: app.getVersion(), pid: process.pid }),
  requestFolder: (params, context) => folderAccess.request(params, context),
  cancelFolderRequest: async ({ folder, requestId }) => {
    folderAccess.cancel(folder, requestId);
    return {};
  },
  list: async () => openDocumentList(),
  // AI가 스킬을 읽었다: 화면에는 onAiActivity가 알린다
  skill: async () => ({}),
  open: async ({ path: filePath, reveal = false, expectedCanonicalPath }, context) => {
    if (typeof filePath !== "string" || !isOpenablePath(filePath)) throw Object.assign(new Error(`문서(${[...DOC_EXTENSIONS, HWP.ext].join("·")}) 파일 경로가 필요해요.`), { code: "BAD_PATH" });
    const resolved = path.resolve(filePath);
    let state = [...documents.values()].find((item) => holds(item, resolved));
    if (!state) {
      const doc = await readOpenableFile(resolved, { expectedCanonicalPath });
      // 읽는 동안 다른 곳(다시 열기, 사용자)에서 같은 파일을 열었으면 그 탭을 쓴다
      state = [...documents.values()].find((item) => holds(item, resolved));
      if (!state) {
        if (!hosts.size) createWindow({});
        state = openDoc({ ...doc, reveal }, focusedState());
      }
    }
    showTab(state);
    await whenReady(state, 30_000, context);
    return { tab: state.id, loadId: state.loadId, title: displayName(state), importedFrom: state.importedFrom || null };
  },
  focus: async ({ tab }) => {
    const state = tabOf(tab);
    showTab(state);
    return { tab: state.id };
  },
  read: async ({ tab, command, args, expectedLoadId }, context) => {
    const state = await readyTab(tab, expectedLoadId, context), loadId = state.loadId;
    const result = await askTab(state, "read", { command, args }, context);
    return { ...result, loadId };
  },
  apply: async ({ tab, command, args, expectedLoadId }, context) => {
    const state = await readyTab(tab, expectedLoadId, context);
    showTab(state);
    const loadId = state.loadId;
    const result = await askTab(state, "apply", { command, args }, context);
    return { ...result, loadId, title: displayName(state) };
  },
  save: async ({ tab, path: target, expectedLoadId }, context) => {
    const state = await readyTab(tab, expectedLoadId, context);
    return askTab(state, "save", { path: target || null }, context);
  },
  undo: async ({ tab, steps, expectedLoadId }, context) => {
    const state = await readyTab(tab, expectedLoadId, context);
    showTab(state);
    return askTab(state, "undo", { steps }, context);
  },
};

/** AI가 일하는 동안 탭에 표시한다 */
const onAiActivity = (method, params) => {
  const state = params.tab ? documents.get(Number(params.tab)) : focusedState();
  if (!state || state.contents.isDestroyed()) return;
  state.contents.send("ai:activity", { method, command: params.command || null, title: method === "skill" ? String(params.title || "").slice(0, 80) : null });
  // 탭 줄에도 잠시 표시한다
  state.aiBusy = true;
  sendTabs(state.host);
  clearTimeout(state.aiBusyTimer);
  state.aiBusyTimer = setTimeout(() => {
    state.aiBusy = false;
    if (!state.closed) sendTabs(state.host);
  }, 4000);
};

// ── 메뉴 동작 ─────────────────────────────────────────────────────────

// 첫 부탁(prompt)만 다른 같은 연결: 메뉴의 "Codex 열기"와 스킬의 "Codex로 시작"
const codexWith = (prompt) => createCodexConnection({
  app, dialog, shell, config: chatgptConfig, codex: codexConfig, entry: aiEntry,
  getWindow: () => focusedState()?.win,
  getFolder: () => { const state = focusedState(); return codexConfig.startFolder({ activeFile: state?.filePath || state?.sourcePath, folders: settings.get("aiFolders") || [] }); },
  getFolders: () => settings.get("aiFolders") || [], pickFolders: pickAiFolders,
  saveFolders: (folders) => settings.set("aiFolders", folders),
  changed: () => { refreshMenu(); broadcast("ai:settings", { aiFolders: settings.get("aiFolders") || [], aiConnected: anyAiConnected() }); }, notify: notifyFocused, showError,
  prompt, appName: "wedocs",
});
const codexConnection = codexWith(CLAUDE_CODE_PROMPT);

// 설정과 사용자 데이터 폴더는 앱이 준비된 뒤에 정해지므로 처음 쓸 때 만든다
let skillsInstance = null;
const skillsMain = () => (skillsInstance ||= createSkillsMain({
  dialog, shell, settings, userDataDir: app.getPath("userData"),
  getWindow: () => focusedState()?.win,
  changed: (skills) => broadcast("skills:changed", skills),
  showError,
  openAi: { claude: (prompt) => startClaudeCode(prompt), codex: (prompt) => codexWith(prompt).open() },
}));

const menuActions = {
  connectCodex: () => codexConnection.connect(),
  openCodex: () => codexConnection.open(),
  disconnectCodex: () => codexConnection.disconnect(),
  send: sendToFocused,
  setMarginGuides: (shown) => {
    settings.set("showMarginGuides", !!shown);
    broadcast("view:settings", { showMarginGuides: !!shown });
    refreshMenu();
  },
  connectClaude,
  connectChatGPT,
  connectClaudeCode: () => connectClaudeCode(),
  chooseAiFolders,
  disconnectClaudeCode,
  openClaudeCode,
  disconnectClaude: () => disconnect(claudeConfig, "Claude Desktop", "Claude Desktop을 다시 켜면 반영돼요."),
  disconnectChatGPT: () => codexConnection.disconnect("ChatGPT Desktop"),
  newDocument: (format) => newDocument(undefined, format),
  newWindow: () => createWindow({ newDocument: true, name: "새 문서" }),
  openDialog,
  openPaths: (paths) => openPaths(paths),
  clearRecent: () => {
    settings.clearRecent();
    refreshMenu();
  },
  showInFolder: () => {
    const state = focusedState();
    if (state?.filePath || state?.sourcePath) shell.showItemInFolder(state.filePath || state.sourcePath);
  },
  closeTab: () => requestCloseTab(focusedState()),
  closeWindow: () => focusedHost()?.win.close(),
  nextTab: (step) => {
    const host = focusedHost();
    if (!host || host.tabs.length < 2) return;
    const index = host.tabs.findIndex((tab) => tab.id === host.activeId);
    activateTab(host, host.tabs[(index + step + host.tabs.length) % host.tabs.length].id);
  },
  toggleDevTools: () => focusedState()?.contents.toggleDevTools(),
  reload: () => focusedState()?.contents.reload(),
  showLicense: () => showTextFile("사용 라이선스", "LICENSE"),
  showNotices: () => showTextFile("제3자 라이선스 고지", "THIRD-PARTY-NOTICES.txt"),
  about: () =>
    dialog.showMessageBox(focusedHost()?.win, {
      type: "info",
      title: "wedocs 정보",
      message: `wedocs ${app.getVersion()}`,
      detail:
        "HWPX·Word(DOCX) 문서 편집기 — AI(Claude·ChatGPT)가 고치는 모습을 보며 함께 쓰는 문서\n\n" +
        "HWPX는 국가표준 KS X 6101(OWPML) 개방형 문서 형식입니다.\n" +
        "본 제품은 한글과컴퓨터의 한글 문서 파일(.hwp) 공개 문서를 참고하여 개발하였습니다.\n" +
        "한글 문서 엔진: rhwp (MIT)\n" +
        "'한글', '한컴', 'HWP', 'HWPX'는 주식회사 한글과컴퓨터의 등록 상표입니다. wedocs는 한글과컴퓨터와 제휴·후원·승인 관계가 없는 독립 제품입니다.\n" +
        "Microsoft Word는 Microsoft Corporation의 상표입니다. wedocs는 Microsoft와 제휴·후원·승인 관계가 없습니다.\n\n© WENIV",
      buttons: ["확인"],
    }),
};

// ── 화면과 주고받기 ───────────────────────────────────────────────────

ipcMain.handle("doc:initial", async (event) => {
  const state = stateOf(event);
  // 화면이 다시 떠도 doc:ready 때 놓은 바이트 때문에 시작 화면으로 돌아가지 않게 한다.
  if (state?.hasDoc && !state.bytes) {
    const restored = state.dirty && state.hasBackup ? await state.backupQueue.then(() => reloadFromBackup(state)) : false;
    if (!restored && (state.filePath || state.sourcePath)) await reloadFromDisk(state);
  }
  return state ? payloadOf(state) : null;
});

// 문서 화면의 오른쪽 클릭 메뉴: 잘라내기·복사·붙여넣기를 앱 메뉴(role: cut 등)처럼 그 화면에 보낸다
ipcMain.handle("edit:clipboard", (event, action) => {
  if (!stateOf(event) || !["cut", "copy", "paste"].includes(action)) return false;
  event.sender[action]();
  return true;
});

ipcMain.on("doc:menu-state", (event, value, loadId) => {
  const state = stateOf(event);
  if (!state || state.loadId !== loadId || !value || typeof value !== "object") return;
  state.menuState = { rhwp: value.rhwp === true, showControlCodes: value.showControlCodes === true, showParagraphMarks: value.showParagraphMarks === true };
  if (state.host.activeId === state.id) refreshMenu();
});

/** 문서 화면이 문서를 다 읽었다 (AI가 기다리는 경우) */
ipcMain.on("doc:ready", (event, { hasDoc, loadId } = {}) => {
  const state = stateOf(event);
  if (!state || (loadId !== undefined && loadId !== state.loadId)) return;
  state.ready = true;
  state.hasDoc = !!hasDoc || state.hasDoc;
  state.bytes = null; // 화면이 받았으니 메모리에서 놓는다
  state.recoveryNotice = null;
  state.reveal = false;
  const waiters = state.waiters.splice(0);
  for (const resolve of waiters) resolve();
  sendTabs(state.host);
});

ipcMain.on("doc:dirty", (event, dirty) => {
  const state = stateOf(event);
  if (!state || state.dirty === !!dirty) return;
  state.dirty = !!dirty;
  updateTitle(state);
});

/** 자동 보관본: { bytes, format } 이면 남기고, { clear } 면 지운다 */
ipcMain.on("doc:backup", (event, payload) => {
  const state = stateOf(event);
  if (!state || state.closed) return;
  if (!payload || payload.clear || !payload.bytes) {
    queueBackup(state, null);
    return;
  }
  const bytes = payload.bytes instanceof Uint8Array ? payload.bytes : new Uint8Array(payload.bytes);
  queueBackup(state, { bytes, losses: payload.losses, format: DOC_TYPES[payload.format] ? payload.format : formatOf(state) });
});

ipcMain.on("doc:set-name", (event, name) => {
  const state = stateOf(event);
  if (!state || typeof name !== "string") return;
  state.name = name.slice(0, 200);
  state.hasDoc = true;
  updateTitle(state);
});

ipcMain.handle("doc:open-paths", async (event, paths) => !!(await openPaths(paths, stateOf(event))));
ipcMain.handle("doc:open-dialog", () => openDialog());
ipcMain.handle("doc:new", (event, format) => {
  const state = stateOf(event);
  if (state && isBlank(state)) {
    state.newDocument = true;
    state.hasDoc = true;
    state.format = DOC_TYPES[format] ? format : DEFAULT_FORMAT;
    state.name = "새 문서";
    updateTitle(state);
    return true;
  }
  newDocument(state?.host, format);
  return false;
});

/**
 * 저장. saveAs면 저장 창을 띄운다. target이 있으면(AI의 다른 이름으로 저장) 창 없이 그 경로에.
 * @returns {null | { error } | { filePath, name, size }}
 */
ipcMain.handle("doc:save", async (event, { bytes, saveAs = false, target = null, format: requested = null, suggestedName = "", aiRequestId } = {}) => {
  const state = stateOf(event);
  if (!state) return { error: "문서를 찾지 못했어요." };
  const signal = aiRequestId === undefined ? undefined : aiRequests.signalFor(event.sender, aiRequestId, "save");
  const cancelled = () => aiRequestId !== undefined && (!signal || signal.aborted);
  if (cancelled()) return { error: "AI 부탁을 취소했어요.", code: "CANCELLED" };
  const loadId = state.loadId, originalPath = state.filePath, expectedRevision = state.fileRevision;
  let chosenPath = false;
  // 저장은 문서 형식 그대로 (HWPX 문서를 .docx 이름으로 쓰지 않는다)
  const format = DOC_TYPES[requested] ? requested : formatOf(state);
  const ext = DOC_TYPES[format].ext;
  let filePath = target || state.filePath;
  if (filePath && formatOfPath(filePath) !== format) return { error: `${DOC_TYPES[format].label}는 .${ext} 파일로만 저장할 수 있어요.` };
  // HWP를 바꿔 연 탭은 filePath가 없어 여기로 온다: 원본 옆에 같은 이름의 .hwpx를 권한다
  if (!filePath || (saveAs && !target)) {
    const baseName = suggestedName || displayName(state).replace(DOC_EXTENSION, "");
    const result = await dialog.showSaveDialog(state.win, {
      title: state.importedFrom && !state.filePath ? `${DOC_TYPES[format].label}로 저장 (원본 HWP는 그대로 둬요)` : "다른 이름으로 저장",
      defaultPath: path.join(folderOf(state) || (settings.get("aiFolders") || [])[0] || app.getPath("documents"), `${baseName}.${ext}`),
      filters: saveFilters(format),
    });
    if (cancelled()) return { error: "AI 부탁을 취소했어요.", code: "CANCELLED" };
    if (result.canceled || !result.filePath) return null;
    filePath = formatOfPath(result.filePath) === format ? result.filePath : `${result.filePath}.${ext}`;
    chosenPath = true;
  }
  try {
    if (cancelled()) return { error: "AI 부탁을 취소했어요.", code: "CANCELLED" };
    if (state.closed || state.loadId !== loadId) return { error: "저장하는 동안 다른 문서를 열었어요. 현재 문서를 다시 저장해 주세요." };
    const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    // 다른 이름으로 저장에서 지금 열린 파일과 같은 경로를 골라도 외부 수정 검사는 한다 (덮어쓰기 확인 창은 운영체제 몫)
    const sameFile = (!chosenPath || !!expectedRevision) && samePath(filePath, originalPath);
    const expectedCanonicalPath = sameFile && typeof expectedRevision?.canonicalPath === "string"
      ? expectedRevision.canonicalPath : canonicalPath(filePath);
    const revision = await writeFileSafely(filePath, data, {
      signal, expectedCanonicalPath,
      ...(sameFile ? { expectedRevision } : {}),
      // MCP의 save_as는 이미 있는 파일에 쓰지 않는다. 저장 창에서 선택한 경로만 덮어쓰기를 허용한다.
      exclusive: !chosenPath && !!target && !samePath(filePath, originalPath),
    });
    // 실제 공개 뒤 연결 경로가 바뀌었으면 성공한 저장의 실제 위치를 유지한다.
    if (expectedCanonicalPath && !samePath(canonicalPath(filePath), expectedCanonicalPath)) filePath = expectedCanonicalPath;
    const result = { filePath, name: path.basename(filePath), size: data.length, committed: true, ...(cancelled() ? { cancelled: true, code: "CANCELLED" } : {}) };
    if (state.closed || state.loadId !== loadId) return result;
    state.filePath = filePath;
    state.fileRevision = { ...revision, canonicalPath: expectedCanonicalPath };
    state.sourcePath = null;
    state.importedFrom = null;
    if (!cancelled()) state.losses = 0;
    state.name = null;
    state.hasDoc = true;
    rememberRecent(filePath);
    updateTitle(state);
    return result;
  } catch (error) {
    if (cancelled()) return { error: "AI 부탁을 취소했어요.", code: "CANCELLED" };
    if (!["FILE_CHANGED", "FILE_REMOVED", "FILE_REVISION_UNKNOWN", "FILE_BUSY", "EEXIST"].includes(error.code)) console.error("[wedocs] 저장 실패", error);
    return { error: describeSaveError(error) };
  }
});

ipcMain.handle("doc:pick-image", async (event) => {
  const state = stateOf(event);
  const result = await dialog.showOpenDialog(state?.win, { title: "그림 넣기", properties: ["openFile"], filters: IMAGE_FILTERS });
  if (result.canceled || !result.filePaths.length) return null;
  const bytes = await fs.promises.readFile(result.filePaths[0]);
  return { name: path.basename(result.filePaths[0]), bytes: new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength) };
});

ipcMain.handle("doc:print", async (event) => {
  const state = stateOf(event);
  if (!state) return { error: "문서를 찾지 못했어요." };
  try {
    return await new Promise((resolve) => {
      state.contents.print({ printBackground: true, margins: { marginType: "none" } }, (success, reason) => resolve(success ? { success } : /cancel/i.test(reason || "") ? { success: false, canceled: true } : { error: `인쇄하지 못했어요 (${reason}).` }));
    });
  } catch (error) {
    return { error: `인쇄하지 못했어요. ${error.message}` };
  }
});

ipcMain.handle("doc:export-pdf", async (event, { suggestedName = "" } = {}) => {
  const state = stateOf(event);
  if (!state) return { error: "문서를 찾지 못했어요." };
  const baseName = suggestedName || displayName(state).replace(DOC_EXTENSION, "");
  const target =
    DEV && process.env.WEDOCS_PDF_TO
      ? process.env.WEDOCS_PDF_TO
      : (
          await dialog.showSaveDialog(state.win, {
            title: "PDF로 내보내기",
            defaultPath: path.join(folderOf(state) || app.getPath("documents"), `${baseName}.pdf`),
            filters: [{ name: "PDF", extensions: ["pdf"] }],
          })
        ).filePath;
  if (!target) return null;
  try {
    const pdf = await state.contents.printToPDF({ printBackground: true, preferCSSPageSize: true, margins: { top: 0, bottom: 0, left: 0, right: 0 }, generateDocumentOutline: false, displayHeaderFooter: false });
    await writeFileSafely(target, pdf);
    return { filePath: target };
  } catch (error) {
    return { error: describeSaveError(error) };
  }
});

ipcMain.on("settings:zoom", (_event, zoom) => {
  if (Number.isFinite(zoom)) settings.set("zoom", Math.max(30, Math.min(400, Math.round(zoom))));
});

ipcMain.on("app:menu", (_event, action) => {
  if (["connectClaude", "connectClaudeCode", "openClaudeCode", "connectChatGPT", "connectCodex", "openCodex", "chooseAiFolders"].includes(action)) menuActions[action]();
});

ipcMain.handle("skills:list", () => skillsMain().list());
ipcMain.handle("skills:state", (_event, id, state) => skillsMain().setState(String(id), state));
ipcMain.handle("skills:import", (_event, kind) => skillsMain().importFrom(kind));
ipcMain.handle("skills:remove", (_event, id) => skillsMain().remove(String(id)));
ipcMain.handle("skills:edit", (_event, id) => skillsMain().edit(String(id)));
ipcMain.handle("skills:start", (_event, id, client) => skillsMain().start(String(id), String(client)));
ipcMain.on("skills:open-folder", () => skillsMain().openFolder());

ipcMain.on("shell:open-link", (_event, url) => openLink(url));
ipcMain.on("shell:show-in-folder", (_event, filePath) => {
  if (typeof filePath === "string" && fs.existsSync(filePath)) shell.showItemInFolder(filePath);
});

ipcMain.on("window:close", (event, confirmed) => {
  const state = stateOf(event);
  if (!state) return;
  if (confirmed) {
    state.dirty = false;
    destroyTab(state);
  } else cancelClosing(state.host);
});

ipcMain.on("tabs:ready", (event) => sendTabs(hostOfSender(event)));
ipcMain.on("tabs:activate", (event, id) => {
  const host = hostOfSender(event);
  if (host) activateTab(host, id);
});
ipcMain.on("tabs:close", (_event, id) => requestCloseTab(documents.get(id)));
ipcMain.on("tabs:new", (event) => {
  const host = hostOfSender(event);
  if (host) addTab(host, { newDocument: true, name: "새 문서" });
});
ipcMain.on("tabs:move", (event, id, index) => {
  const host = hostOfSender(event);
  if (!host) return;
  const from = host.tabs.findIndex((tab) => tab.id === id);
  if (from < 0) return;
  const [tab] = host.tabs.splice(from, 1);
  host.tabs.splice(Math.max(0, Math.min(host.tabs.length, index)), 0, tab);
  sendTabs(host);
});

// ── 앱 ────────────────────────────────────────────────────────────────

/** 사용 안내(desktop/guide.md)를 사용자 데이터 폴더에 HWPX로 만든다 (이미 있으면 그대로) */
const makeGuide = async () => {
  const file = path.join(app.getPath("userData"), "samples", "wedocs 사용 안내.hwpx");
  if (fs.existsSync(file)) return file;
  const engine = (name) => import(pathToFileURL(path.join(__dirname, "../hwpx", name)).href);
  const [{ createBlankDocument }, { fillBlankDocument }] = await Promise.all([engine("blank.js"), engine("ops.js")]);
  const doc = createBlankDocument({ title: "wedocs 사용 안내", appVersion: app.getVersion() });
  fillBlankDocument(doc, fs.readFileSync(path.join(__dirname, "../guide.md"), "utf8"));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, doc.toBytes());
  return file;
};

/** 앱 화면 파일을 wenote-kodocs://app/ 주소로 내준다. app-fonts/는 desktop/fonts */
const serveApp = async (request) => {
  const url = new URL(request.url);
  const relative = decodeURIComponent(url.pathname).replace(/^\/+/, "");
  const fonts = relative.startsWith("app-fonts/");
  const base = fonts ? FONT_DIR : DIST;
  const file = path.normalize(path.join(base, fonts ? relative.slice("app-fonts/".length) : relative));
  if (url.host !== "app" || !file.startsWith(base + path.sep)) return new Response("Not found", { status: 404 });
  const bytes = await fs.promises.readFile(file).catch(() => null);
  if (!bytes) return new Response("Not found", { status: 404 });
  const type = MIME_TYPES[path.extname(file).toLowerCase()] || "application/octet-stream";
  return new Response(bytes, { status: 200, headers: { "Content-Type": type, "Cache-Control": "no-store" } });
};

const gotLock = DEV && process.env.WEDOCS_SMOKE ? true : app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on("second-instance", (_event, argv, cwd) => {
    const files = filesFromArgv(argv, cwd);
    const fromAi = argv.includes("--from-ai");
    if (files.length) openPaths(files);
    else if (!hosts.size) createWindow({});
    const host = focusedHost();
    if (host && !fromAi) {
      if (host.win.isMinimized()) host.win.restore();
      host.win.focus();
    }
  });

  app.on("open-file", (event, filePath) => {
    event.preventDefault();
    if (app.isReady()) openPaths([filePath]);
    else pendingOpen.push(filePath);
  });

  app.whenReady().then(async () => {
    settings = createSettings(app.getPath("userData"));
    migrateFormerAi();
    refreshAiEntries();
    nativeTheme.themeSource = "light";
    protocol.handle(APP_SCHEME, serveApp);
    await prepareRuntimeCache({ userData: app.getPath("userData"), session: session.defaultSession, key: runtimeCacheKey(DIST, app.getVersion()), origin: APP_ORIGIN }).catch(() => {
      console.warn("[wedocs] 실행 캐시를 정리하지 못했어요. 로컬 자원으로 계속 엽니다.");
    });
    session.defaultSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    refreshMenu();
    bridge = startBridge({ userDataDir: app.getPath("userData"), version: app.getVersion(), handlers: aiHandlers, onActivity: onAiActivity });
    // Claude Code에 연결돼 있는지 (claude를 실행해 본다). 예전 이름의 연결이 있으면 먼저 옮긴다
    if (!(DEV && process.env.WEDOCS_SMOKE)) migrateFormerClaudeCode().finally(refreshClaudeCodeState);

    const files = [...pendingOpen, ...filesFromArgv(process.argv, process.cwd())];
    createWindow({});
    if (files.length) await openPaths(files, focusedState());
    else if (!settings.get("guideShown") && !process.argv.includes("--from-ai") && !(DEV && process.env.WEDOCS_SMOKE)) {
      // 처음 켤 때 사용 안내 문서(HWPX)를 만들어 연다
      settings.set("guideShown", true);
      const guide = await makeGuide().catch(() => null);
      if (guide) await openPaths([guide], focusedState());
    } else {
      const reopen = (settings.get("openFiles") || []).filter((file) => fs.existsSync(file));
      if (reopen.length) await openPaths(reopen, focusedState());
    }
    // 먼저 요청한 문서를 연다. 보관본 질문이 뒤에 숨어도 빈 탭에서 기다리지 않게 한다.
    if (!(DEV && process.env.WEDOCS_SMOKE)) void offerBackups().catch(() => {});
    else globalThis.__kodocsOfferBackups = offerBackups;

    app.on("activate", () => {
      if (!hosts.size) createWindow({});
    });
  });

  app.on("before-quit", () => {
    quitting = true;
  });

  app.on("will-quit", () => {
    clearTimeout(sessionTimer);
    for (const id of discardedBackups) clearBackupSync(backupDir(app.getPath("userData")), id);
    bridge?.stop();
  });

  app.on("window-all-closed", () => {
    if (!isMac || quitting) app.quit();
  });
}
