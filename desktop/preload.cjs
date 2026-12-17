// 문서 화면(renderer)에 열어 주는 통로. 화면은 Node·파일 시스템에 직접 닿지 않고 window.kodocs만 쓴다.
const { contextBridge, ipcRenderer, webUtils } = require("electron");

const EVENTS = ["doc:load", "menu:command", "app:close-request", "app:recent", "ai:request", "ai:cancel", "ai:activity", "ai:settings", "skills:changed", "view:settings", "app:notice"];

contextBridge.exposeInMainWorld("kodocs", {
  platform: process.platform,
  /** 이 탭이 열 문서: { tabId, filePath, name, bytes, format, newDocument, reveal, recentFiles, zoom, aiFolders, aiConnected } */
  getInitialDocument: () => ipcRenderer.invoke("doc:initial"),
  /** 문서를 다 읽었다 (AI가 기다릴 수 있다) */
  ready: (hasDoc, loadId) => ipcRenderer.send("doc:ready", { hasDoc: !!hasDoc, loadId }),
  setDirty: (dirty) => ipcRenderer.send("doc:dirty", !!dirty),
  setMenuState: (state, loadId) => ipcRenderer.send("doc:menu-state", state, loadId),
  /** 자동 보관본: { bytes, format } 을 남기거나, null이면 지운다 (저장했거나 고친 내용이 없을 때) */
  backup: (payload) => ipcRenderer.send("doc:backup", payload || { clear: true }),
  setName: (name) => ipcRenderer.send("doc:set-name", name),
  openPaths: (paths) => ipcRenderer.invoke("doc:open-paths", paths),
  openDialog: () => ipcRenderer.invoke("doc:open-dialog"),
  /** 새 문서 (format: "hwpx" | "docx"). 이 탭이 시작 화면이면 true (이 탭에 만든다), 아니면 새 탭을 연다 */
  newDocument: (format) => ipcRenderer.invoke("doc:new", format),
  /** 저장: { bytes, saveAs, target, format, suggestedName } → null(취소) | { error } | { filePath, name, size } */
  save: (request) => ipcRenderer.invoke("doc:save", request),
  pickImage: () => ipcRenderer.invoke("doc:pick-image"),
  /** 오른쪽 클릭 메뉴의 잘라내기·복사·붙여넣기 ("cut" | "copy" | "paste"): 앱 메뉴의 편집 항목처럼 진짜 글쇠로 보낸다 */
  clipboard: (action) => ipcRenderer.invoke("edit:clipboard", action),
  print: () => ipcRenderer.invoke("doc:print"),
  exportPdf: (request) => ipcRenderer.invoke("doc:export-pdf", request || {}),
  setZoom: (zoom) => ipcRenderer.send("settings:zoom", zoom),
  /** 메뉴 동작 부르기 (AI 연결 등) */
  menu: (action) => ipcRenderer.send("app:menu", action),
  /** 스킬 (PC 설치형에만 있다. 웹판에는 이 통로가 없고 화면은 스킬 칸을 숨긴다) */
  skills: {
    list: () => ipcRenderer.invoke("skills:list"),
    setState: (id, state) => ipcRenderer.invoke("skills:state", id, state),
    /** kind: "file" | "folder". 취소하면 null */
    importFrom: (kind) => ipcRenderer.invoke("skills:import", kind),
    remove: (id) => ipcRenderer.invoke("skills:remove", id),
    edit: (id) => ipcRenderer.invoke("skills:edit", id),
    /** client: "claude" | "codex" */
    start: (id, client) => ipcRenderer.invoke("skills:start", id, client),
    openFolder: () => ipcRenderer.send("skills:open-folder"),
  },
  /** AI 부탁에 답한다 */
  answerAi: (id, payload) => ipcRenderer.send("ai:response", { id, ...payload }),
  openLink: (url) => ipcRenderer.send("shell:open-link", url),
  showInFolder: (filePath) => ipcRenderer.send("shell:show-in-folder", filePath),
  answerClose: (confirmed) => ipcRenderer.send("window:close", !!confirmed),
  pathForFile: (file) => {
    try {
      return webUtils.getPathForFile(file) || "";
    } catch {
      return "";
    }
  },
  on: (channel, listener) => {
    if (!EVENTS.includes(channel)) throw new Error(`알 수 없는 이벤트: ${channel}`);
    const wrapped = (_event, payload) => listener(payload);
    ipcRenderer.on(channel, wrapped);
    return () => ipcRenderer.removeListener(channel, wrapped);
  },
});
