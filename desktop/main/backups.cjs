// 자동 보관본: 저장하지 않은 고친 내용을 사용자 데이터 폴더의 backups/에 잠깐 남긴다.
// 문서 화면이 고친 뒤 조금 있다가(그리고 30초마다) 바이트를 보내면 여기에 쓰고, 저장하거나 닫으면 지운다.
// 앱이 갑자기 꺼지거나(전원·강제 종료) 탭이 멈추면 남은 보관본으로 되살린다. 원래 파일은 건드리지 않는다.
//   backups/<id>.hwpx (또는 .docx)  문서
//   backups/<id>.json               { filePath, sourcePath, name, format, savedAt }
const fs = require("node:fs");
const path = require("node:path");
const { writeFileSafely } = require("../common/fileStorage.cjs");

const backupDir = (userDataDir) => path.join(userDataDir, "backups");
const ID = /^[a-z0-9-]{8,64}$/i;
const FORMATS = ["hwpx", "docx"];

const writeAtomic = writeFileSafely;

/**
 * 보관본을 쓴다 (같은 id면 바꿔 쓴다)
 * @param {string} dir backups 폴더
 * @param {string} id 탭마다 하나
 * @param {{ bytes: Uint8Array, format: string, filePath?: string|null, sourcePath?: string|null, name?: string }} backup
 */
const writeBackup = async (dir, id, { bytes, format, filePath = null, revision = null, sourcePath = null, name = "", losses = 0 }) => {
  if (!ID.test(id) || !FORMATS.includes(format) || !(bytes instanceof Uint8Array) || !bytes.length) return false;
  await fs.promises.mkdir(dir, { recursive: true });
  // 다른 형식으로 남았던 보관본은 지운다 (새 문서를 다른 형식으로 저장한 경우)
  for (const other of FORMATS) if (other !== format) await fs.promises.rm(path.join(dir, `${id}.${other}`), { force: true });
  await writeAtomic(path.join(dir, `${id}.${format}`), bytes);
  await writeAtomic(path.join(dir, `${id}.json`), JSON.stringify({ filePath, revision, sourcePath, losses: Number.isSafeInteger(losses) && losses >= 0 ? losses : 0, name: String(name || "").slice(0, 200), format, savedAt: new Date().toISOString() }, null, 2));
  return true;
};

/** 보관본을 지운다 */
const clearBackup = async (dir, id) => {
  if (!ID.test(String(id || ""))) return;
  await Promise.all([...FORMATS, "json"].map((ext) => fs.promises.rm(path.join(dir, `${id}.${ext}`), { force: true }).catch(() => {})));
};

/** 보관본을 바로 지운다 (앱을 끝낼 때: 비동기 지우기를 기다리지 않고 꺼지므로) */
const clearBackupSync = (dir, id) => {
  if (!ID.test(String(id || ""))) return;
  for (const ext of [...FORMATS, "json"]) {
    try {
      fs.rmSync(path.join(dir, `${id}.${ext}`), { force: true });
    } catch {
      // 다음에 켤 때 되살릴지 묻는다
    }
  }
};

/** 남은 보관본들 (새것부터). 짝이 맞지 않거나 깨진 것은 건너뛴다 */
const listBackups = (dir) => {
  let names = [];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return [];
  }
  const found = [];
  for (const name of names) {
    const match = name.match(/^(.+)\.json$/);
    if (!match || !ID.test(match[1])) continue;
    try {
      const meta = JSON.parse(fs.readFileSync(path.join(dir, name), "utf8"));
      const file = path.join(dir, `${match[1]}.${meta.format}`);
      if (!FORMATS.includes(meta.format) || !fs.statSync(file).size) continue;
      found.push({ id: match[1], file, ...meta });
    } catch {
      // 쓰다 만 보관본
    }
  }
  return found.sort((a, b) => String(b.savedAt).localeCompare(String(a.savedAt)));
};

/**
 * 짝 없이 남은 것을 지운다: json 없는 문서(<id>.hwpx·.docx), 쓰다 만 *.tmp. 지금 탭이 쓰는 이름(activeIds)은 건드리지 않는다.
 * 켤 때(보관본을 묻기 전에) 부른다. 쓰다 만 지 얼마 안 된 것(1분 안)은 남긴다.
 * @returns {string[]} 지운 파일 이름
 */
const cleanOrphans = (dir, activeIds = new Set(), now = Date.now()) => {
  let names = [];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return [];
  }
  const removed = [];
  const old = (name) => {
    try {
      return now - fs.statSync(path.join(dir, name)).mtimeMs > 60_000;
    } catch {
      return false;
    }
  };
  for (const name of names) {
    const doc = name.match(/^(.+)\.(hwpx|docx)$/);
    const meta = name.match(/^(.+)\.json$/);
    const orphan =
      (doc && ID.test(doc[1]) && !activeIds.has(doc[1]) && !names.includes(`${doc[1]}.json`)) ||
      (meta && ID.test(meta[1]) && !activeIds.has(meta[1]) && !FORMATS.some((ext) => names.includes(`${meta[1]}.${ext}`)));
    const temp = /\.tmp$/.test(name);
    if ((orphan || temp) && old(name)) {
      try {
        fs.rmSync(path.join(dir, name), { force: true });
        removed.push(name);
      } catch {
        // 다음에 다시 지운다
      }
    }
  }
  return removed;
};

/** 보관본을 보일 이름 */
const backupTitle = (backup) => (backup.filePath || backup.sourcePath ? path.basename(backup.filePath || backup.sourcePath) : backup.name || "새 문서");

module.exports = { backupDir, backupTitle, cleanOrphans, clearBackup, clearBackupSync, listBackups, writeBackup };
