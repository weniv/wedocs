// 웹 버전의 window.kodocs. 문서 화면(desktop/renderer)은 데스크톱과 같은 코드를 쓰고, 이 통로만 바꾼다.
//
// 데스크톱(desktop/preload.cjs → main.cjs)이 하던 일을 이렇게 나눈다:
//   - 탭·창 제목·닫을 때 묻기·파일 열기·최근 문서 → 탭 틀(web/client/host, 이 화면을 iframe으로 띄운 맨 위 창)
//   - 저장·그림 고르기·인쇄 → 이 화면 (브라우저 파일 접근 API, 인쇄 창)
// 문서(HWPX·DOCX)를 읽고 고치고 묶는 일은 데스크톱처럼 화면(desktop/formats.js)이 하므로 서버로 보내는 것이 없다.
// AI 연결(MCP)은 PC 설치형에만 있다. 화면의 AI 단추·패널은 그대로 두고, 연결을 누르면 탭 틀이 내려받는 곳을 알린다.
import { getSetting, recentFiles, setSetting } from "../shared/store.js";
import { printWindow } from "../../../desktop/renderer/print/pages.js";
import {
  canSaveHandles,
  describeWriteError,
  download,
  ensureWritable,
  extensionOf,
  formatOfName,
  IMAGE_EXTENSIONS,
  MAX_IMAGE_BYTES,
  pickFiles,
  pickSaveHandle,
  readBytes,
  writeHandle,
} from "../shared/files.js";
import { isMac, shortcutOf, TAB_KEYS } from "../shared/keys.js";

const host = (() => {
  try {
    return window.parent !== window ? window.parent.kodocsHost || null : null;
  } catch {
    return null;
  }
})();
if (!host) {
  // 문서 화면만 따로 열었으면 탭 틀로 간다
  window.location.replace("./");
  throw new Error("wedocs: 탭 틀에서 열어야 해요.");
}

const EVENTS = ["doc:load", "menu:command", "app:close-request", "app:recent", "ai:request", "ai:cancel", "ai:activity", "ai:settings", "view:settings", "app:notice"];
const listeners = new Map(EVENTS.map((channel) => [channel, new Set()]));
const emit = (channel, payload) => {
  for (const listener of listeners.get(channel)) {
    try {
      listener(payload);
    } catch (error) {
      console.error(error);
    }
  }
};

// ── 이 탭의 문서 ────────────────────────────────────────────────────
const doc = {
  /** 저장할 파일 (파일 접근 API로 열었거나 저장한 파일). 없으면 저장할 때 고른다 */
  handle: null,
  revision: null,
  name: null,
  loadId: 0,
};
const displayName = () => doc.name || "새 탭";

const describeTime = (time) => {
  const date = new Date(time);
  const now = new Date();
  const hm = date.toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit" });
  if (date.toDateString() === now.toDateString()) return `오늘 ${hm}에 열었어요`;
  return `${date.toLocaleDateString("ko-KR", { month: "long", day: "numeric" })} ${hm}에 열었어요`;
};

/** 시작 화면의 최근 문서 (StartScreen은 { path, name, folder }도 받는다) */
const recentList = async () =>
  (await recentFiles()).map((entry) => ({ path: `recent:${entry.id}`, name: entry.name, folder: describeTime(entry.opened) }));

/**
 * 탭 틀이 준 문서(spec)로 화면에 보낼 내용을 만든다 (desktop main.cjs payloadOf)
 * spec: { kind: "file", format, name, bytes, handle, importedFrom?, losses? } | { kind: "new", format, name } | {} (시작 화면)
 * importedFrom: 옛 HWP를 HWPX로 바꿔 연 문서 ("hwp"). handle이 없어서 저장하면 새 HWPX 이름을 고른다
 */
const payloadOf = async (spec = {}) => {
  doc.loadId += 1;
  doc.handle = spec.handle || null;
  doc.revision = spec.revision || null;
  doc.name = spec.name || null;
  return {
    tabId: 0,
    loadId: doc.loadId,
    // 상태 줄에 보일 이름 (웹에는 파일 경로가 없다)
    filePath: spec.kind === "file" && spec.handle ? spec.name : null,
    name: displayName(),
    bytes: spec.kind === "file" ? spec.bytes : null,
    format: spec.format || formatOfName(spec.name) || "hwpx",
    newDocument: spec.kind === "new",
    importedFrom: spec.importedFrom || null,
    losses: spec.losses || 0,
    restoredAt: spec.restoredAt || null,
    reveal: false,
    recentFiles: spec.kind ? [] : await recentList(),
    zoom: getSetting("zoom"),
    showMarginGuides: getSetting("showMarginGuides") !== false,
    aiFolders: [],
    aiConnected: false,
  };
};

// ── 끌어다 놓은 파일 ────────────────────────────────────────────────
// 화면은 끌어놓은 파일을 pathForFile로 "경로"로 바꿔 openPaths에 넘긴다. 웹에는 경로가 없어
// 파일을 표에 적어 두고 그 표의 이름을 돌려준다. 끌어놓을 때 파일 접근 핸들도 받아 두면 그 파일에 다시 저장할 수 있다.
const fileTokens = new Map();
let tokenCounter = 0;
let droppedHandles = new Map();
const fileKey = (file) => `${file.name}\u0000${file.size}\u0000${file.lastModified}`;

window.addEventListener(
  "drop",
  (event) => {
    droppedHandles = new Map();
    for (const item of event.dataTransfer?.items || []) {
      if (item.kind !== "file" || typeof item.getAsFileSystemHandle !== "function") continue;
      const file = item.getAsFile();
      if (!file) continue;
      const handle = item.getAsFileSystemHandle().then((value) => (value?.kind === "file" ? value : null), () => null);
      droppedHandles.set(fileKey(file), handle);
    }
  },
  true
);

const tokenFor = (file) => {
  tokenCounter += 1;
  fileTokens.set(String(tokenCounter), { file, handle: droppedHandles.get(fileKey(file)) || null });
  return `webfile:${tokenCounter}/${file.name}`;
};

/** 경로(표 이름)들을 { file, handle } 또는 { recentId }로 */
const resolvePaths = async (paths) => {
  const out = [];
  for (const item of paths || []) {
    if (typeof item !== "string") continue;
    if (item.startsWith("recent:")) {
      out.push({ recentId: item.slice("recent:".length) });
      continue;
    }
    const match = /^webfile:(\d+)\//.exec(item);
    const entry = match && fileTokens.get(match[1]);
    if (!entry) continue;
    fileTokens.delete(match[1]);
    out.push({ file: entry.file, handle: entry.handle ? await entry.handle : null });
  }
  return out;
};

// ── 저장 ────────────────────────────────────────────────────────────

const stripDoc = (name) => String(name || "").replace(/\.(hwpx|docx|hwp)$/i, "");

/**
 * 저장 (desktop main.cjs doc:save). 연 파일이 있으면 그 파일에, 없거나 saveAs면 저장할 곳을 고른다.
 * 파일 접근 API가 없는 브라우저는 내려받는다.
 * @returns {Promise<null | { error } | { filePath, name, size }>}
 */
const save = async ({ bytes, saveAs = false, format = "hwpx", suggestedName = "" }) => {
  const baseName = suggestedName || stripDoc(displayName()) || "문서";
  const ext = extensionOf(format);
  let target = saveAs ? null : doc.handle;
  let viaDownload = false;
  try {
    if (target) {
      if (!(await ensureWritable(target))) return { error: "이 파일에 다시 저장하려면 쓰기를 허락해 주세요. 다른 이름으로 저장할 수도 있어요." };
    } else if (canSaveHandles()) {
      try {
        target = await pickSaveHandle(`${baseName}${ext}`, format);
        if (!target) return null;
      } catch (error) {
        // 고르기 창을 띄우지 못했으면(누른 직후가 아닐 때 등) 내려받는다
        console.warn("[wedocs] 저장 창을 띄우지 못해 내려받아요.", error);
        viaDownload = true;
      }
    } else viaDownload = true;
  } catch (error) {
    return { error: describeWriteError(error) };
  }

  const fileName = target ? target.name : `${baseName}${ext}`;
  const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  try {
    if (target) doc.revision = await writeHandle(target, data, target === doc.handle ? doc.revision : null);
    else download(data, fileName);
  } catch (error) {
    return { error: describeWriteError(error) };
  }
  doc.handle = target || null;
  if (!doc.handle) doc.revision = null;
  doc.name = fileName;
  host.saved(window, { name: fileName, handle: doc.handle });
  return { filePath: viaDownload ? `내려받기 폴더/${fileName}` : fileName, name: fileName, size: data.length };
};

// ── 인쇄·PDF ────────────────────────────────────────────────────────
// 화면(App.jsx)이 종이 모양으로 바꾼 뒤 부른다. 이 문서 화면(iframe)만 인쇄한다.
// PDF는 브라우저 인쇄 창의 "PDF로 저장"으로 만든다 (Electron printToPDF가 없다).
const printHere = (title) => printWindow(window, title);

// ── 글쇠 (메뉴 단축키) ──────────────────────────────────────────────
window.addEventListener(
  "keydown",
  (event) => {
    if (event.defaultPrevented || event.isComposing || document.querySelector(".print-preview[open]")) return;
    const shortcut = shortcutOf(event);
    if (!shortcut) return;
    event.preventDefault();
    // 화면(App.jsx)·편집기가 같은 글쇠를 또 받지 않게 한다
    event.stopImmediatePropagation();
    if (shortcut.command) emit("menu:command", shortcut.command);
    else host.action(window, shortcut.action);
  },
  true
);

// ── 통로 ────────────────────────────────────────────────────────────
let initial = null;

window.kodocs = {
  platform: isMac ? "darwin" : "win32",
  web: true,
  shortcuts: TAB_KEYS,
  getInitialDocument: () => {
    if (!initial) initial = payloadOf(host.attach(window, bridgeForHost));
    return initial;
  },
  ready: (hasDoc, loadId) => {
    if (loadId === undefined || loadId === doc.loadId) host.ready(window, !!hasDoc);
  },
  setDirty: (dirty) => host.setDirty(window, !!dirty),
  setMenuState: (state) => host.setMenuState(window, state),
  setName: (name) => {
    if (typeof name !== "string") return;
    doc.handle = null;
    doc.name = name.slice(0, 200);
    host.setName(window, doc.name);
  },
  /** 자동 보관본 (데스크톱 preload.cjs backup과 같다): { bytes, format }을 남기거나, null이면 지운다 */
  backup: (payload) => host.backup?.(window, payload ? { ...payload, revision: doc.revision } : { clear: true }),
  openPaths: async (paths) => host.openEntries(window, await resolvePaths(paths)),
  openDialog: () => host.openDialog(window),
  /** 새 문서. 이 탭이 시작 화면이면 true (이 탭에 만든다), 아니면 새 탭을 연다 */
  newDocument: (format) => {
    const here = host.newDocument(window, format);
    if (here) doc.name = "새 문서";
    return Promise.resolve(here);
  },
  save,
  pickImage: async () => {
    const entries = await pickFiles({ kind: "image", multiple: false, id: "wedocs-image" });
    const file = entries?.[0]?.file;
    if (!file) return null;
    const ext = (/\.[^.]+$/.exec(file.name)?.[0] || "").toLowerCase();
    if (!IMAGE_EXTENSIONS.includes(ext) && !/^image\/(png|jpeg|gif|bmp)$/.test(file.type)) {
      host.toast("PNG·JPEG·GIF·BMP 그림만 넣을 수 있어요.");
      return null;
    }
    if (file.size > MAX_IMAGE_BYTES) {
      host.toast("50MB보다 큰 그림은 넣을 수 없어요.");
      return null;
    }
    return { name: file.name, bytes: await readBytes(file) };
  },
  print: async () => printHere(stripDoc(displayName())),
  exportPdf: async ({ suggestedName = "" } = {}) => {
    host.toast("인쇄 창의 '대상'에서 'PDF로 저장'을 고르면 PDF로 내보내요.", 6000);
    const result = await printHere(suggestedName || stripDoc(displayName()));
    // 어디에 저장했는지 알 수 없으니 화면에 "내보냈어요"를 띄우지 않는다
    return result.error ? result : null;
  },
  setZoom: (zoom) => {
    if (Number.isFinite(zoom)) setSetting("zoom", Math.max(30, Math.min(400, Math.round(zoom))));
  },
  /** 메뉴 동작 (AI 연결 등). 웹에서는 PC 설치형 안내 */
  menu: (action) => host.menu(window, action),
  // AI 부탁이 오지 않으므로 답할 일도 없다
  answerAi: () => {},
  openLink: (url) => {
    try {
      const parsed = new URL(url);
      if (["http:", "https:", "mailto:"].includes(parsed.protocol)) window.open(parsed.href, "_blank", "noopener,noreferrer");
    } catch {
      // 잘못된 주소는 무시한다
    }
  },
  // 웹에서는 파일 위치를 열 수 없다
  showInFolder: () => {},
  answerClose: (confirmed) => host.answerClose(window, !!confirmed),
  pathForFile: (file) => (file ? tokenFor(file) : ""),
  on: (channel, listener) => {
    if (!listeners.has(channel)) throw new Error(`알 수 없는 이벤트: ${channel}`);
    listeners.get(channel).add(listener);
    return () => listeners.get(channel).delete(listener);
  },
};

/** 탭 틀이 이 화면에 알리는 것 (desktop main.cjs가 webContents.send로 보내던 것) */
const bridgeForHost = {
  load: async (spec) => emit("doc:load", await payloadOf(spec)),
  command: (command) => emit("menu:command", String(command)),
  viewSettings: (settings) => emit("view:settings", settings),
  closeRequest: () => emit("app:close-request", "save"),
  recentChanged: async () => emit("app:recent", await recentList()),
  /** 탭 틀의 "이미 연 파일인가" 확인 */
  handle: () => doc.handle,
  name: () => displayName(),
};
