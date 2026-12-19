// 원본의 마지막으로 읽은 내용과 저장할 snapshot을 구분한다.
// 모든 검사는 같은 경로의 저장 큐 안에서, 임시 파일을 다 쓴 뒤 수행한다.
const fs = require("node:fs");
const path = require("node:path");
const { createHash, randomUUID } = require("node:crypto");
const { execFile } = require("node:child_process");
const { acquireFileWriteLock, fileKey } = require("./fileWriteLock.cjs");
const { canonicalPath } = require("./pathAccess.cjs");

const changed = () => Object.assign(new Error("다른 프로그램에서 이 파일을 고쳤어요. 다른 이름으로 저장하면 두 내용을 모두 남길 수 있어요."), { code: "FILE_CHANGED" });
const revisionOf = (bytes) => ({ size: typeof bytes === "string" ? Buffer.byteLength(bytes) : bytes.byteLength, sha256: createHash("sha256").update(bytes).digest("hex") });
const sameRevision = (a, b) => !!a && !!b && a.size === b.size && a.sha256 === b.sha256;
const isFileStorageError = (error) => ["FILE_CHANGED", "FILE_REMOVED", "FILE_REVISION_UNKNOWN", "FILE_BUSY"].includes(error?.code);
const unchangedDuringRead = (before, after, size) => before.size === BigInt(size) && before.size === after.size && before.mtimeNs === after.mtimeNs && before.ctimeNs === after.ctimeNs;
const assertCanonicalPath = (filePath, expected) => {
  if (expected === undefined) return;
  const current = canonicalPath(filePath);
  const fold = (value) => process.platform === "win32" ? value?.toLowerCase() : value;
  if (!expected || !current || fold(expected) !== fold(current)) throw changed();
};
const assertSameFile = async (filePath, opened) => {
  const current = await fs.promises.stat(filePath, { bigint: true });
  // 다른 편집기의 atomic rename은 열린 handle의 바이트를 바꾸지 않는다.
  // 그 handle만 검사하면 경로에 새로 들어온 파일을 덮어쓸 수 있다.
  // Windows의 경로 stat은 dev=0일 수 있다. 64비트 파일 번호는 반올림 없이 비교한다.
  if ((current.dev !== 0n && opened.dev !== 0n && current.dev !== opened.dev) || current.ino !== opened.ino || !unchangedDuringRead(opened, current, opened.size)) throw changed();
};

const readFileWithRevision = async (filePath, { expectedCanonicalPath } = {}) => {
  const handle = await fs.promises.open(filePath, "r");
  try {
    const before = await handle.stat({ bigint: true });
    // MCP의 권한 검사 뒤 정션이 바뀌었으면 다른 위치의 바이트를 읽지 않는다.
    // 실제 경로와 열린 handle을 함께 묶어 검사하는 동안의 경로 교체도 거절한다.
    assertCanonicalPath(filePath, expectedCanonicalPath);
    if (expectedCanonicalPath !== undefined) await assertSameFile(filePath, before);
    const bytes = await handle.readFile();
    const after = await handle.stat({ bigint: true });
    // 파일을 읽는 도중 바뀐 내용을 정상 snapshot으로 취급하지 않는다.
    if (!unchangedDuringRead(before, after, bytes.byteLength)) throw changed();
    assertCanonicalPath(filePath, expectedCanonicalPath);
    await assertSameFile(filePath, after);
    return { bytes, revision: revisionOf(bytes) };
  } finally { await handle.close(); }
};

const readFileRevision = async (filePath) => {
  const handle = await fs.promises.open(filePath, "r");
  try {
    const before = await handle.stat({ bigint: true });
    const hash = createHash("sha256"), chunk = Buffer.allocUnsafe(1024 * 1024);
    let size = 0;
    for (;;) {
      const { bytesRead } = await handle.read(chunk, 0, chunk.length, size);
      if (!bytesRead) break;
      hash.update(chunk.subarray(0, bytesRead));
      size += bytesRead;
    }
    const after = await handle.stat({ bigint: true });
    if (!unchangedDuringRead(before, after, size)) throw changed();
    await assertSameFile(filePath, after);
    return { size, sha256: hash.digest("hex") };
  } finally { await handle.close(); }
};

const assertFileUnchanged = async (filePath, expected) => {
  if (!expected?.sha256) throw Object.assign(new Error("원본 파일의 이전 상태를 확인할 수 없어요. 다른 이름으로 저장해 주세요."), { code: "FILE_REVISION_UNKNOWN" });
  let current;
  try { current = await readFileRevision(filePath); }
  catch (error) {
    if (error.code !== "ENOENT") throw error;
    throw Object.assign(new Error("열었던 파일이 없어졌어요. 다른 이름으로 저장해 주세요."), { code: "FILE_REMOVED" });
  }
  if (!sameRevision(expected, current)) throw changed();
};

const createFileExclusively = async (temp, filePath, bytes, signal) => {
  try { await fs.promises.link(temp, filePath); return; }
  catch (error) {
    // 구글 드라이브(G:)는 링크를 EISDIR로 거절한다 (2026-12-17).
    if (!["ENOTSUP", "EOPNOTSUPP", "EPERM", "EXDEV", "EISDIR", "ENOSYS", "EINVAL"].includes(error.code)) throw error;
  }
  // 링크를 지원하지 않는 이동식/네트워크 파일 시스템도 wx로 기존 파일을 지킨다.
  signal?.throwIfAborted();
  const handle = await fs.promises.open(filePath, "wx");
  let created;
  try {
    created = await handle.stat({ bigint: true });
    signal?.throwIfAborted();
    await handle.writeFile(bytes);
    signal?.throwIfAborted();
    await handle.sync();
    signal?.throwIfAborted();
  } catch (error) {
    await handle.close().catch(() => {});
    const current = await fs.promises.stat(filePath, { bigint: true }).catch(() => null);
    if (created?.ino && current?.ino === created.ino) await fs.promises.rm(filePath, { force: true }).catch(() => {});
    throw error;
  }
  await handle.close();
};

// Windows는 다른 프로세스가 대상 파일을 잠깐 읽는 중이면 바꿔치기를 EPERM·EBUSY로 거절한다.
// 읽기가 끝나면 풀리므로 짧게 다시 시도하고, 한글처럼 계속 잡고 있으면 약 2초 뒤 원래 오류를 낸다.
const renameWithRetry = async (from, to) => {
  for (let attempt = 0; ; attempt++) {
    try { return await fs.promises.rename(from, to); }
    catch (error) {
      if (process.platform !== "win32" || !["EPERM", "EACCES", "EBUSY"].includes(error.code) || attempt >= 20) throw error;
      await new Promise((resolve) => setTimeout(resolve, Math.min(10 * 2 ** attempt, 100)));
    }
  }
};

// rclone(WinFsp)으로 붙인 드라이브(위니브 드라이브 W: 등)는 있는 파일 위로의 rename을 Windows에는
// 성공이라 알리고 속으로는 캐시에서 실패한다("File.Rename failed in Cache: Access is denied").
// 그러면 몇 초 뒤 write-back이 옛 내용을 서버에 올려 저장이 되돌아가고, 다음 저장은 내용이 달라져
// FILE_CHANGED로 막힌다(2026-11-23, W:의 계약서에서 겪음). 그래서 NTFS·ReFS 로컬 디스크가 아닌 곳에서는
// 원본을 옆 이름으로 비킨 뒤 빈 자리로 rename한다(빈 자리로의 rename은 rclone도 제대로 한다).
// 새 내용은 이미 임시 파일에 다 써 두었으므로, 두 번째 rename이 실패하면 비킨 원본을 되돌려 놓는다.
const LOCAL_ATOMIC_FORMATS = new Set(["NTFS", "REFS"]);
const replaceModes = new Map();
const replaceModeOf = (target) => {
  const forced = process.env.WEDOCS_REPLACE_MODE;
  if (forced === "swap" || forced === "rename") return Promise.resolve(forced);
  if (process.platform !== "win32") return Promise.resolve("rename");
  const root = path.parse(path.resolve(target)).root;
  // UNC 경로(\\server\share\)는 드라이브 정보를 묻지 않고 안전한 쪽을 쓴다
  if (!/^[a-z]:\\$/i.test(root)) return Promise.resolve("swap");
  const key = root.toUpperCase();
  if (!replaceModes.has(key)) {
    replaceModes.set(key, new Promise((resolve) => {
      const script = `$d=[IO.DriveInfo]::new('${key}'); [string]$d.DriveType + '|' + $d.DriveFormat`;
      execFile("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], { timeout: 5000, windowsHide: true }, (error, stdout) => {
        const [type, format] = String(stdout || "").trim().split("|");
        resolve(!error && type === "Fixed" && LOCAL_ATOMIC_FORMATS.has(String(format).toUpperCase()) ? "rename" : "swap");
      });
    }));
  }
  return replaceModes.get(key);
};

const swapReplacing = async (from, to) => {
  const aside = path.join(path.dirname(to), `.${fileKey(to)}.${process.pid}.${randomUUID()}.old`);
  let moved = false;
  try { await renameWithRetry(to, aside); moved = true; }
  catch (error) { if (error.code !== "ENOENT") throw error; }
  try { await renameWithRetry(from, to); }
  catch (error) {
    if (moved) await renameWithRetry(aside, to).catch(() => {});
    throw error;
  }
  if (moved) await fs.promises.rm(aside, { force: true }).catch(() => {});
};

const renameReplacing = async (from, to) => ((await replaceModeOf(to)) === "swap" ? swapReplacing(from, to) : renameWithRetry(from, to));

const writeAtomic = async (filePath, bytes, options) => {
  const expectedCanonicalPath = options.expectedCanonicalPath;
  const target = typeof expectedCanonicalPath === "string" ? expectedCanonicalPath : filePath;
  const temp = path.join(path.dirname(target), `.${fileKey(target)}.${process.pid}.${randomUUID()}.tmp`);
  let written = false;
  let release = null;
  try {
    options.signal?.throwIfAborted();
    assertCanonicalPath(filePath, expectedCanonicalPath);
    // 읽기 전용 파일은 바꿔치기가 EPERM으로 거절돼 2초를 재시도한 뒤 엉뚱한 안내가 나갔다. 먼저 알아본다.
    // Windows의 읽기 전용 속성만 본다. macOS·리눅스는 폴더 쓰기 권한이 있으면 0o444 파일도 교체되므로 전처럼 저장한다.
    if (!options.exclusive && process.platform === "win32") {
      const current = await fs.promises.stat(target).catch(() => null);
      if (current?.isFile() && !(current.mode & 0o200)) throw Object.assign(new Error("읽기 전용 파일이에요."), { code: "READ_ONLY" });
    }
    await fs.promises.writeFile(temp, bytes, { flag: "wx", flush: true });
    written = true;
    if (Object.hasOwn(options, "expectedRevision")) {
      release = await acquireFileWriteLock(target, { signal: options.signal });
      await assertFileUnchanged(target, options.expectedRevision);
    }
    options.signal?.throwIfAborted();
    assertCanonicalPath(filePath, expectedCanonicalPath);
    if (options.exclusive) {
      // 존재 검사 후 rename하면 다른 MCP 연결이 만든 파일을 덮어쓸 수 있다.
      // 같은 폴더의 완성된 파일을 연결하므로 EEXIST 검사와 새 파일 공개가 한 번에 된다.
      await createFileExclusively(temp, target, bytes, options.signal);
      await fs.promises.rm(temp, { force: true }).catch(() => {});
    } else await renameReplacing(temp, target);
    return revisionOf(bytes);
  } catch (error) {
    if (written || error.code !== "EEXIST") await fs.promises.rm(temp, { force: true }).catch(() => {});
    throw error;
  } finally { await release?.(); }
};

const pendingWrites = new Map();
const writeFileSafely = (filePath, bytes, options = {}) => {
  const resolved = path.resolve(filePath);
  const key = process.platform === "win32" ? resolved.toLowerCase() : resolved;
  const result = (pendingWrites.get(key) || Promise.resolve()).catch(() => {}).then(() => writeAtomic(resolved, bytes, options));
  pendingWrites.set(key, result);
  return result.finally(() => { if (pendingWrites.get(key) === result) pendingWrites.delete(key); });
};

module.exports = { assertFileUnchanged, isFileStorageError, readFileRevision, readFileWithRevision, replaceModeOf, revisionOf, sameRevision, writeFileSafely };
