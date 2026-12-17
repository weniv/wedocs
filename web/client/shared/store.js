// 이 브라우저에 남겨 두는 것: 최근 문서(IndexedDB, 파일 접근 핸들), 자동 보관본(IndexedDB), 설정(localStorage).
// 데스크톱의 사용자 데이터 폴더(settings.json) 대신이다. 서버에는 올리지 않는다. 브라우저·컴퓨터가 바뀌면 따로다.

const DB_NAME = "wenote-kodocs";
const DB_VERSION = 2;
const MAX_RECENT = 10;

let opening = null;
const openDb = () => {
  if (!opening) {
    opening = new Promise((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains("recent")) db.createObjectStore("recent", { keyPath: "id" });
        if (!db.objectStoreNames.contains("backups")) db.createObjectStore("backups", { keyPath: "id" });
      };
      request.onsuccess = () => {
        const db = request.result;
        // 새 판(다른 창)이 저장소 모양을 바꾸려 하면 이 창은 닫아 비켜 준다 (다음에 쓸 때 다시 연다)
        db.onversionchange = () => {
          db.close();
          opening = null;
        };
        resolve(db);
      };
      request.onerror = () => reject(request.error);
      // 옛 판 창이 저장소를 쥐고 있으면 기다리지 않고 실패로 돌린다 (최근 문서·보관본 없이도 화면은 뜬다)
      request.onblocked = () => reject(new Error("다른 창이 저장소를 쓰고 있어요."));
    });
    opening.catch(() => {
      opening = null;
    });
  }
  return opening;
};

const done = (request) =>
  new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });

const run = async (storeName, mode, work) => {
  const db = await openDb();
  const tx = db.transaction(storeName, mode);
  const result = await work(tx.objectStore(storeName));
  await new Promise((resolve, reject) => {
    tx.oncomplete = resolve;
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
  return result;
};

// ── 최근 문서 (파일 접근 API로 연 파일만: 다시 열 수 있는 것) ─────────

/** [{ id, name, handle, opened }] 최근 것부터 */
export const recentFiles = async () => {
  try {
    const list = await run("recent", "readonly", (store) => done(store.getAll()));
    return list.sort((x, y) => y.opened - x.opened);
  } catch {
    return [];
  }
};

export const getRecent = (id) => run("recent", "readonly", (store) => done(store.get(id)));

export const rememberRecent = async (handle) => {
  if (!handle) return;
  const list = await recentFiles();
  const same = [];
  for (const entry of list) {
    if (await entry.handle.isSameEntry(handle).catch(() => false)) same.push(entry);
  }
  const id = same[0]?.id || `r${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const rest = list.filter((entry) => !same.includes(entry));
  await run("recent", "readwrite", (store) => {
    for (const entry of same.slice(1)) store.delete(entry.id);
    store.put({ id, name: handle.name, handle, opened: Date.now() });
    for (const removed of rest.slice(MAX_RECENT - 1)) store.delete(removed.id);
  });
};

export const removeRecent = (id) => run("recent", "readwrite", (store) => store.delete(id)).catch(() => {});
export const clearRecent = () => run("recent", "readwrite", (store) => store.clear()).catch(() => {});

// ── 자동 보관본 (데스크톱 desktop/main/backups.cjs와 같은 일) ─────────
// 저장하지 않은 고친 내용을 이 브라우저에만 남긴다: { id, session, name, format, bytes, handle, savedAt }.
// 탭을 닫거나(저장 안 함) 저장하면 지우고, 창이 갑자기 닫히면 다음에 들어올 때 되살릴지 묻는다.

export const putBackup = (entry) => run("backups", "readwrite", (store) => store.put(entry));
export const deleteBackup = (id) => run("backups", "readwrite", (store) => store.delete(id)).catch(() => {});
export const listBackups = async () => {
  try {
    const list = await run("backups", "readonly", (store) => done(store.getAll()));
    return list.filter((entry) => entry?.bytes?.byteLength).sort((a, b) => b.savedAt - a.savedAt);
  } catch {
    return [];
  }
};

// ── 설정 (localStorage. 데스크톱 settings.json의 zoom·guideShown) ──

const SETTING_PREFIX = "wenote-kodocs-web:";
const SETTING_DEFAULTS = { zoom: 100, guideShown: false, showMarginGuides: true };

export const getSetting = (key) => {
  try {
    const raw = localStorage.getItem(SETTING_PREFIX + key);
    return raw == null ? SETTING_DEFAULTS[key] : JSON.parse(raw);
  } catch {
    return SETTING_DEFAULTS[key];
  }
};

export const setSetting = (key, value) => {
  try {
    localStorage.setItem(SETTING_PREFIX + key, JSON.stringify(value));
  } catch {
    // 저장 못 해도 이번 창에서는 그대로 쓴다
  }
};
