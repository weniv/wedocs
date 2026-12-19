import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
const { writeFileSafely } = createRequire(import.meta.url)("../desktop/main/files.cjs");
const { readFileWithRevision, readFileRevision, replaceModeOf, revisionOf } = createRequire(import.meta.url)("../desktop/common/fileStorage.cjs");

test("파일 저장: 같은 경로의 동시 저장도 각 임시 파일을 사용하며 완전한 내용만 남긴다", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kodocs-save-")), file = path.join(root, "문서.hwpx");
  try {
    const snapshots = Array.from({ length: 8 }, (_, index) => Buffer.alloc(128 * 1024, index + 1));
    const results = await Promise.allSettled(snapshots.map((bytes) => writeFileSafely(file, bytes)));
    for (const result of results) assert.equal(result.status, "fulfilled", result.reason?.message);
    const saved = fs.readFileSync(file);
    assert.deepEqual(saved, snapshots.at(-1), "호출한 순서의 마지막 완전한 snapshot을 남긴다");
    assert.deepEqual(fs.readdirSync(root), ["문서.hwpx"]);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("파일 저장: 파일 이름이 길어도 임시 파일·잠금 이름의 길이 때문에 실패하지 않는다", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kodocs-long-name-")), file = path.join(root, `${"a".repeat(235)}.hwpx`);
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const original = Buffer.from("원본"), edited = Buffer.from("수정");
  fs.writeFileSync(file, original);
  await writeFileSafely(file, edited, { expectedRevision: revisionOf(original) });
  assert.deepEqual(fs.readFileSync(file), edited);
  assert.deepEqual(fs.readdirSync(root), [path.basename(file)]);
});

test("파일 저장: 열린 원본의 외부 변경·삭제와 출처를 모르는 보관본은 덮어쓰지 않는다", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kodocs-revision-")), file = path.join(root, "문서.hwpx");
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const bytes = Buffer.from("같은 길이 원본"), update = Buffer.from("같은 길이 수정");
  assert.equal(bytes.length, update.length);
  fs.writeFileSync(file, bytes);
  const snapshot = await readFileWithRevision(file), stat = fs.statSync(file);
  assert.deepEqual(snapshot.bytes, bytes);
  assert.deepEqual(await readFileRevision(file), snapshot.revision, "스트림 해시는 읽은 snapshot과 같다");
  fs.writeFileSync(file, update);
  fs.utimesSync(file, stat.atime, stat.mtime);
  await assert.rejects(writeFileSafely(file, Buffer.from("앱에서 편집"), { expectedRevision: snapshot.revision }), { code: "FILE_CHANGED" });
  assert.deepEqual(fs.readFileSync(file), update, "크기·수정 시각이 같아도 내용이 다르면 보호한다");
  await assert.rejects(writeFileSafely(file, bytes, { expectedRevision: null }), { code: "FILE_REVISION_UNKNOWN" });
  fs.rmSync(file);
  await assert.rejects(writeFileSafely(file, bytes, { expectedRevision: snapshot.revision }), { code: "FILE_REMOVED" });
  assert.deepEqual(fs.readdirSync(root), [], "없어진 파일을 다시 만들거나 임시 파일을 남기지 않는다");
});

test("파일 저장: 임시 파일을 쓰는 도중 바뀐 원본도 저장 직전에 감지한다", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kodocs-revision-race-")), file = path.join(root, "문서.hwpx");
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(file, "원본");
  const { revision } = await readFileWithRevision(file), original = fs.promises.writeFile;
  fs.promises.writeFile = async (...args) => { await original(...args); fs.writeFileSync(file, "외부 변경"); };
  try {
    await assert.rejects(writeFileSafely(file, Buffer.from("앱 변경"), { expectedRevision: revision }), { code: "FILE_CHANGED" });
    assert.equal(fs.readFileSync(file, "utf8"), "외부 변경");
    assert.deepEqual(fs.readdirSync(root), ["문서.hwpx"]);
  } finally { fs.promises.writeFile = original; }
});

test("파일 저장: 같은 원본에서 시작한 저장 중 하나만 성공하고 새 revision으로 이어 저장한다", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kodocs-revision-queue-")), file = path.join(root, "문서.hwpx");
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(file, "원본");
  const { revision } = await readFileWithRevision(file);
  const results = await Promise.allSettled(["첫 저장", "늦은 저장"].map((text) => writeFileSafely(file, Buffer.from(text), { expectedRevision: revision })));
  assert.equal(results[0].status, "fulfilled");
  assert.equal(results[1].reason.code, "FILE_CHANGED");
  assert.equal(fs.readFileSync(file, "utf8"), "첫 저장");
  const next = await writeFileSafely(file, Buffer.from("이어 저장"), { expectedRevision: results[0].value });
  assert.deepEqual(next, revisionOf(Buffer.from("이어 저장")));
  // 저장 창에서 명시적으로 선택한 목적지에는 예상 revision 없이 쓸 수 있다.
  await writeFileSafely(file, Buffer.from("직접 선택"));
  assert.equal(fs.readFileSync(file, "utf8"), "직접 선택");
});

test("파일 저장: 내용 검사를 위해 연 파일이 외부 rename으로 교체되면 거절한다", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kodocs-revision-replace-")), file = path.join(root, "문서.hwpx");
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(file, "원본");
  const { revision } = await readFileWithRevision(file), originalOpen = fs.promises.open;
  fs.promises.open = async (target, ...args) => {
    const handle = await originalOpen(target, ...args);
    if (target !== file || args[0] !== "r") return handle;
    const opened = await handle.stat({ bigint: true });
    let replaced = false;
    return {
      // 파일 시스템이 열린 handle의 메타데이터를 계속 같은 것으로 보고해도 경로를 검사한다.
      stat: async () => opened,
      read: async (...readArgs) => {
        if (replaced) return { bytesRead: 0, buffer: readArgs[0] };
        const result = await handle.read(...readArgs);
        if (!replaced) {
          replaced = true;
          // Windows는 열린 handle 위 rename을 막는다. handle이 이전 inode를 읽는
          // POSIX 동작을 재현하기 위해 이미 읽은 바이트·stat을 유지하고 닫는다.
          await handle.close();
          const outside = path.join(root, "외부.tmp");
          fs.writeFileSync(outside, "외부 저장");
          fs.renameSync(outside, file);
        }
        return result;
      },
      close: () => replaced ? Promise.resolve() : handle.close(),
    };
  };
  try {
    await assert.rejects(writeFileSafely(file, Buffer.from("앱 저장"), { expectedRevision: revision }), { code: "FILE_CHANGED" });
    assert.equal(fs.readFileSync(file, "utf8"), "외부 저장");
    assert.deepEqual(fs.readdirSync(root), ["문서.hwpx"]);
  } finally { fs.promises.open = originalOpen; }
});

test("파일 저장: 새 목적지를 동시에 만들면 하나만 성공하며 기존 내용을 덮어쓰지 않는다", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kodocs-exclusive-")), file = path.join(root, "새 문서.hwpx");
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const snapshots = Array.from({ length: 8 }, (_, i) => Buffer.alloc(1024, i + 1));
  const results = await Promise.allSettled(snapshots.map((bytes) => writeFileSafely(file, bytes, { exclusive: true })));
  assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
  assert.equal(results.filter((result) => result.reason?.code === "EEXIST").length, 7);
  assert.deepEqual(fs.readFileSync(file), snapshots[0]);
  assert.deepEqual(fs.readdirSync(root), ["새 문서.hwpx"]);
});

for (const code of ["ENOTSUP", "EISDIR"]) test(`파일 저장: 링크를 지원하지 않는 파일 시스템(${code})에서도 새 파일을 완성하고 덮어쓰지 않는다`, async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kodocs-exclusive-fallback-")), file = path.join(root, "새 문서.hwpx");
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const link = fs.promises.link;
  fs.promises.link = async () => { throw Object.assign(new Error("링크 미지원"), { code }); };
  try {
    const bytes = Buffer.from("완성한 문서");
    await writeFileSafely(file, bytes, { exclusive: true });
    await assert.rejects(writeFileSafely(file, Buffer.from("다른 연결"), { exclusive: true }), { code: "EEXIST" });
    assert.deepEqual(fs.readFileSync(file), bytes);
    assert.deepEqual(fs.readdirSync(root), ["새 문서.hwpx"]);
  } finally { fs.promises.link = link; }
});

test("파일 저장: 링크 미지원 경로의 부분 쓰기가 실패하면 자신이 만든 새 파일을 정리한다", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kodocs-exclusive-failure-")), file = path.join(root, "새 문서.hwpx");
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const link = fs.promises.link, open = fs.promises.open;
  fs.promises.link = async () => { throw Object.assign(new Error("링크 미지원"), { code: "ENOTSUP" }); };
  fs.promises.open = async (target, ...args) => {
    const handle = await open(target, ...args);
    if (target !== file || args[0] !== "wx") return handle;
    const write = handle.writeFile.bind(handle);
    handle.writeFile = async (bytes) => {
      await write(bytes.subarray(0, 1));
      throw Object.assign(new Error("공간 부족"), { code: "ENOSPC" });
    };
    return handle;
  };
  try {
    await assert.rejects(writeFileSafely(file, Buffer.alloc(10), { exclusive: true }), { code: "ENOSPC" });
    assert.deepEqual(fs.readdirSync(root), []);
  } finally { fs.promises.link = link; fs.promises.open = open; }
});

test("파일 저장: 디스크 쓰기가 중간에 실패해도 원본을 지키고 임시 파일을 지운다", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kodocs-save-failure-")), file = path.join(root, "문서.hwpx");
  const original = fs.promises.writeFile;
  fs.writeFileSync(file, "원래 문서");
  fs.promises.writeFile = async (target, data, options) => {
    await original(target, data.subarray(0, 8), options);
    throw Object.assign(new Error("디스크 공간 부족"), { code: "ENOSPC" });
  };
  try {
    await assert.rejects(writeFileSafely(file, Buffer.alloc(100, 1)), { code: "ENOSPC" });
    assert.equal(fs.readFileSync(file, "utf8"), "원래 문서");
    assert.deepEqual(fs.readdirSync(root), ["문서.hwpx"]);
  } finally {
    fs.promises.writeFile = original;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// rclone(WinFsp) 드라이브는 있는 파일 위로의 rename을 성공이라 알리고 몇 초 뒤 옛 내용으로 되돌린다.
// 그런 곳에서는 원본을 비킨 뒤 빈 자리로 rename한다(swap). 시험은 로컬 폴더에서 swap 길을 강제로 지난다.
const withReplaceMode = async (mode, run) => {
  const before = process.env.WEDOCS_REPLACE_MODE;
  process.env.WEDOCS_REPLACE_MODE = mode;
  try { return await run(); } finally {
    if (before === undefined) delete process.env.WEDOCS_REPLACE_MODE; else process.env.WEDOCS_REPLACE_MODE = before;
  }
};

test("파일 저장: 원본을 비키는 방식(swap)도 revision을 이어 저장하고 다른 파일을 남기지 않는다", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kodocs-swap-")), file = path.join(root, "문서.hwpx");
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(file, "원본");
  await withReplaceMode("swap", async () => {
    let { revision } = await readFileWithRevision(file);
    for (const text of ["첫 저장", "둘째 저장", "셋째 저장"]) {
      revision = await writeFileSafely(file, Buffer.from(text), { expectedRevision: revision });
      assert.equal(fs.readFileSync(file, "utf8"), text);
      assert.deepEqual(fs.readdirSync(root), ["문서.hwpx"], "비킨 원본·임시 파일을 남기지 않는다");
    }
    // 외부 변경 보호는 그대로다
    fs.writeFileSync(file, "외부 변경");
    await assert.rejects(writeFileSafely(file, Buffer.from("앱 변경"), { expectedRevision: revision }), { code: "FILE_CHANGED" });
    assert.equal(fs.readFileSync(file, "utf8"), "외부 변경");
  });
});

test("파일 저장: swap에서 새 파일을 제자리에 놓지 못하면 비킨 원본을 되돌린다", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kodocs-swap-fail-")), file = path.join(root, "문서.hwpx");
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(file, "원본");
  const { revision } = await readFileWithRevision(file), original = fs.promises.rename;
  fs.promises.rename = async (from, to) => {
    if (String(from).endsWith(".tmp")) throw Object.assign(new Error("디스크 오류 흉내"), { code: "EIO" });
    return original(from, to);
  };
  try {
    await withReplaceMode("swap", async () => {
      await assert.rejects(writeFileSafely(file, Buffer.from("앱 변경"), { expectedRevision: revision }), { code: "EIO" });
    });
  } finally { fs.promises.rename = original; }
  assert.equal(fs.readFileSync(file, "utf8"), "원본");
  assert.deepEqual(fs.readdirSync(root), ["문서.hwpx"]);
});

test("파일 저장: 로컬 NTFS 디스크는 지금처럼 원본 위로 바로 rename한다", { skip: process.platform !== "win32" }, async () => {
  const before = process.env.WEDOCS_REPLACE_MODE;
  delete process.env.WEDOCS_REPLACE_MODE;
  try {
    assert.equal(await replaceModeOf(path.join(os.tmpdir(), "문서.hwpx")), "rename");
    assert.equal(await replaceModeOf(String.raw`\\server\share\문서.hwpx`), "swap", "UNC 경로는 안전한 쪽");
  } finally { if (before !== undefined) process.env.WEDOCS_REPLACE_MODE = before; }
});

test("파일 저장: 읽기 전용 파일은 재시도 없이 바로 읽기 전용이라고 알리고 원본을 지키며, 오류 문구가 해요체로 나온다", async (t) => {
  const { describeSaveError, describeFileCode } = createRequire(import.meta.url)("../desktop/main/files.cjs");
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kodocs-readonly-")), file = path.join(root, "문서.hwpx");
  t.after(() => { fs.chmodSync(file, 0o666); fs.rmSync(root, { recursive: true, force: true }); });
  fs.writeFileSync(file, "원본");
  fs.chmodSync(file, 0o444);
  // 읽기 전용 미리 막기는 Windows 전용이다(macOS·Linux는 폴더에 쓸 수 있으면 원본 자리 교체가 되는 1.7.3 동작 그대로).
  if (process.platform === "win32") {
    const started = Date.now();
    const error = await writeFileSafely(file, Buffer.from("수정")).then(() => null, (e) => e);
    assert.equal(error?.code, "READ_ONLY");
    assert.ok(Date.now() - started < 1000, "2초 재시도 없이 바로 실패한다");
    assert.match(describeSaveError(error), /^읽기 전용 파일이에요/);
    assert.equal(fs.readFileSync(file, "utf8"), "원본");
    assert.deepEqual(fs.readdirSync(root), ["문서.hwpx"], "임시 파일이 남지 않는다");
  }
  assert.match(describeSaveError({ code: "READ_ONLY" }), /^읽기 전용 파일이에요/);
  for (const code of ["ENOENT", "EIO", "ENETUNREACH", "UNKNOWN", "ENAMETOOLONG", "EROFS"]) assert.match(describeSaveError({ code, message: "EIO: raw" }), /요\.$/, code);
  assert.equal(describeFileCode("EXYZ"), undefined);
});

test("파일 열기: 확장자만 docx·hwpx인 zip과 깨진 zip은 열지 못했다고 알리고, 진짜 문서는 연다", async (t) => {
  const { zipSync } = await import("fflate");
  const { createBlankDocument } = await import("../desktop/docx/blank.js");
  const { sampleDocument } = await import("./helpers.mjs");
  const { readOpenableFile } = createRequire(import.meta.url)("../desktop/main/files.cjs");
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kodocs-open-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const write = (name, bytes) => { const file = path.join(root, name); fs.writeFileSync(file, bytes); return file; };
  const other = zipSync({ "readme.txt": new TextEncoder().encode("hi") });
  await assert.rejects(readOpenableFile(write("가짜.docx", other)), { code: "NOT_DOC", message: /Word 문서 파일이 아니에요/ });
  await assert.rejects(readOpenableFile(write("가짜.hwpx", other)), { code: "NOT_DOC" });
  await assert.rejects(readOpenableFile(write("깨짐.docx", Buffer.concat([Buffer.from("PK"), Buffer.alloc(200, 7)]))), { code: "NOT_DOC" });
  assert.ok((await readOpenableFile(write("진짜.docx", createBlankDocument({ title: "시험" }).toBytes()))).bytes.length);
  assert.ok((await readOpenableFile(write("진짜.hwpx", sampleDocument().toBytes()))).bytes.length);
});

test("다른 이름으로 저장: 지금 열린 파일과 같은 경로를 골라도 외부 수정 검사(expectedRevision)를 넘긴다", () => {
  const main = fs.readFileSync(new URL("../desktop/main/main.cjs", import.meta.url), "utf8");
  const save = main.slice(main.indexOf('ipcMain.handle("doc:save"'));
  assert.match(save, /const sameFile = \(!chosenPath \|\| !!expectedRevision\) && samePath\(filePath, originalPath\)/);
  assert.match(save, /\.\.\.\(sameFile \? \{ expectedRevision \} : \{\}\)/);
  assert.doesNotMatch(save.slice(0, 3000), /\.\.\.\(!chosenPath && samePath\(filePath, originalPath\) \? \{ expectedRevision \}/);
});
