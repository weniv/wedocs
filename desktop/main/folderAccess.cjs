// AI가 'AI가 볼 문서 폴더'를 하나 더 보게 해 달라고 할 때 (MCP 도구 request_folder_access → AI 통로 requestFolder).
// 앱 창에 확인 대화상자를 띄우고, 사용자가 [허락]을 눌러야만 settings.json의 aiFolders에 더한다. 거절하거나 창을 닫으면 더하지 않는다.
// AI 앱이 부탁을 거두면(MCP 취소) cancel(folder)로 기다리는 대화상자를 닫는다.
const fs = require("node:fs");
const path = require("node:path");
const { canonicalPath, isInsideRealFolder } = require("../common/pathAccess.cjs");

/**
 * 드라이브 전체·사용자 폴더 전체·사용자 폴더를 품은 위 폴더(C:\Users 등)처럼 넓은 곳인가 (대소문자는 Windows처럼 가리지 않는다)
 * @param {string} folder
 * @param {string} home 사용자 폴더
 */
const isWideFolder = (folder, home, platform = process.platform) => {
  const p = platform === "win32" ? path.win32 : path.posix;
  const fold = (value) => {
    const resolved = p.resolve(value).replace(/[\\/]+$/, "") || p.sep;
    return platform === "darwin" || platform === "linux" ? resolved : resolved.toLowerCase();
  };
  const target = fold(folder);
  const root = fold(p.parse(p.resolve(folder)).root);
  const homeFolded = fold(home);
  return target === root || target === homeFolded || homeFolded.startsWith(`${target}${p.sep}`);
};

/**
 * @param {{
 *   getFolders: () => string[],
 *   setFolders: (folders: string[]) => void,
 *   ask: (request: { folder: string, reason: string, signal: AbortSignal }) => Promise<boolean>,  사용자에게 묻는다 (허락하면 true). signal이 끊기면 창을 닫는다
 *   stat?: (target: string) => fs.Stats,
 * }} options
 */
const createFolderAccess = ({ getFolders, setFolders, ask, stat = fs.statSync }) => {
  // 대화상자는 한 번에 하나씩 (AI가 연달아 부탁해도 겹쳐 뜨지 않게)
  let queue = Promise.resolve();
  // 같은 폴더를 여러 연결이 물어도 요청별로 취소한다.
  const pending = new Map();
  let requestSerial = 0;

  const fail = (message, code = "BAD_PATH") => Object.assign(new Error(message), { code });
  const covering = (folder) => (getFolders() || []).find((item) => typeof item === "string" && item && isInsideRealFolder(item, folder));

  const handle = async ({ folder, reason } = {}, signal) => {
    if (typeof folder !== "string" || !folder.trim() || !path.isAbsolute(folder.trim())) throw fail("폴더의 절대 경로가 필요해요.");
    const resolved = canonicalPath(folder.trim()) || path.resolve(folder.trim());
    let info = null;
    try {
      info = stat(resolved);
    } catch {
      // 아래에서 알린다
    }
    if (!info) throw fail(`폴더가 없어요: ${resolved}`);
    if (!info.isDirectory()) throw fail(`폴더가 아니에요: ${resolved}`);
    const already = covering(resolved);
    if (already) return { status: "already", folder: path.resolve(already) };
    if (signal.aborted) return { status: "cancelled", folder: resolved };
    const allowed = await ask({ folder: resolved, reason: String(reason || "").replace(/\s+/g, " ").trim().slice(0, 300), signal });
    if (signal.aborted) return { status: "cancelled", folder: resolved };
    if (!allowed) return { status: "denied", folder: resolved };
    // 묻는 동안 사용자가 폴더를 바꿨을 수 있으니 지금 목록에 더한다. 새 폴더 안에 든 폴더는 겹치니 뺀다
    const current = (getFolders() || []).filter((item) => typeof item === "string" && item);
    if (covering(resolved)) return { status: "already", folder: resolved };
    const folders = [...current.filter((item) => !isInsideRealFolder(resolved, item)), resolved];
    setFolders(folders);
    return { status: "added", folder: resolved, folders };
  };

  const keyOf = (folder) => (typeof folder === "string" ? path.resolve(folder.trim()).toLowerCase() : "");

  return {
    /** @returns {Promise<{ status: "added" | "already" | "denied" | "cancelled", folder: string, folders?: string[] }>} */
    request(params = {}, { signal } = {}) {
      const controller = new AbortController();
      const abort = () => controller.abort();
      if (signal?.aborted) abort();
      else signal?.addEventListener("abort", abort, { once: true });
      const folderKey = keyOf(params.folder);
      const key = typeof params.requestId === "string" ? params.requestId : `local:${++requestSerial}`;
      pending.set(key, { controller, folderKey });
      const run = queue.then(() => handle(params, controller.signal));
      queue = run.catch(() => {});
      return run.finally(() => {
        signal?.removeEventListener("abort", abort);
        if (pending.get(key)?.controller === controller) pending.delete(key);
      });
    },
    /** AI 앱이 거둔 부탁: 아직 묻지 않았으면 묻지 않고, 묻는 중이면 창을 닫는다 (더하지 않는다) */
    cancel(folder, requestId) {
      const folderKey = keyOf(folder);
      for (const [id, entry] of pending) {
        if (entry.folderKey === folderKey && (requestId === undefined || id === requestId)) entry.controller.abort();
      }
    },
  };
};

module.exports = { createFolderAccess, isWideFolder };
