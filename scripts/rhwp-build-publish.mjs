// 같은 디스크의 staging으로 교체한다. 중간에 실패하면 이전 산출물을 복원한다.
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";

// Node 22.2x의 Windows fs.cpSync는 한글 경로에서 프로세스가 죽거나(0xC0000409) 아무것도 복사하지 않는다.
// 폴더를 직접 따라가며 복사한다. filter는 fs.cpSync와 같이 원본 경로를 받는다.
export const copyTree = (from, to, filter = () => true) => {
  if (!filter(from)) return;
  if (!fs.statSync(from).isDirectory()) { fs.mkdirSync(path.dirname(to), { recursive: true }); fs.copyFileSync(from, to); return; }
  fs.mkdirSync(to, { recursive: true });
  for (const name of fs.readdirSync(from)) copyTree(path.join(from, name), path.join(to, name), filter);
};

// Windows는 방금 쓴 폴더를 백신·색인이 잠깐 잡고 있어 rename이 EPERM·EBUSY로 실패한다. 잠시 기다려 다시 한다.
export const renameWithRetry = (from, to, { tries = 20, waitMs = 250 } = {}) => {
  for (let attempt = 1; ; attempt += 1) {
    try { fs.renameSync(from, to); return; }
    catch (error) {
      if (attempt >= tries || !["EPERM", "EBUSY", "EACCES"].includes(error.code)) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, waitMs);
    }
  }
};

export const createBuildStage = (target) => {
  const absolute = path.resolve(target);
  fs.mkdirSync(path.dirname(absolute), { recursive: true });
  return fs.mkdtempSync(path.join(path.dirname(absolute), `.${path.basename(absolute)}-stage-`));
};

export const publishBuild = (outputs) => {
  const items = outputs.map(({ stage, target }) => ({
    stage: path.resolve(stage), target: path.resolve(target),
    backup: path.join(path.dirname(path.resolve(target)), `.${path.basename(target)}-backup-${randomUUID()}`),
    movedOld: false, installed: false,
  }));
  for (const item of items) {
    if (!fs.existsSync(item.stage) || item.stage === item.target || item.stage.startsWith(item.target + path.sep)) {
      throw new Error("빌드 staging 경로가 올바르지 않아요.");
    }
  }
  if (new Set(items.map(({ target }) => target)).size !== items.length) throw new Error("빌드 대상 경로가 겹쳐요.");
  try {
    for (const item of items) {
      fs.mkdirSync(path.dirname(item.target), { recursive: true });
      if (fs.existsSync(item.target)) {
        renameWithRetry(item.target, item.backup);
        item.movedOld = true;
      }
      renameWithRetry(item.stage, item.target);
      item.installed = true;
    }
  } catch (error) {
    const failures = [];
    for (const item of [...items].reverse()) {
      try {
        if (item.installed) renameWithRetry(item.target, item.stage);
        if (item.movedOld) renameWithRetry(item.backup, item.target);
      } catch (rollback) {
        failures.push(new Error(`이전 빌드를 복원하지 못했어요. 보관 경로: ${item.backup}`, { cause: rollback }));
      }
    }
    // 복원에 실패한 backup은 자동으로 지우지 않는다.
    if (failures.length) throw new AggregateError([error, ...failures], "빌드 교체에 실패했어요. 이전 빌드 backup을 보존했어요.");
    throw error;
  }
  for (const item of items.filter(({ movedOld }) => movedOld)) {
    try { fs.rmSync(item.backup, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }); }
    catch { console.warn(`빌드는 완료됐어요. 이전 산출물은 남겨 두었어요: ${item.backup}`); }
  }
};
