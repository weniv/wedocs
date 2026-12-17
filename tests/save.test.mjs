import test from "node:test";
import assert from "node:assert/strict";
import { saveCurrentDocument } from "../desktop/renderer/save.js";

const saved = { filePath: "문서.hwpx", name: "문서.hwpx" };
const editorFixture = () => ({
  dirty: true, version: 1, format: "hwpx", text: "저장할 내용",
  prepareSave() { return { bytes: new TextEncoder().encode(this.text), version: this.version }; },
  markSaved(version) { if (version !== this.version) return false; this.dirty = false; return true; },
  markChanged() { this.dirty = true; this.version += 1; },
  type(text) { this.text = text; this.version += 1; this.dirty = true; },
});

test("저장 중 추가 입력은 저장 안 한 상태로 남기고 닫기를 막는다", async () => {
  const editor = editorFixture();
  let written;
  const result = await saveCurrentDocument({ getEditor: () => editor, write: async ({ bytes }) => {
    written = new TextDecoder().decode(bytes);
    editor.type("저장 창이 떠 있는 동안 추가 입력");
    return saved;
  } });
  assert.equal(written, "저장할 내용");
  assert.equal(editor.dirty, true);
  assert.equal(editor.text, "저장 창이 떠 있는 동안 추가 입력");
  assert.equal(result.pendingChanges, true);
  const second = await saveCurrentDocument({ getEditor: () => editor, write: async () => saved });
  assert.equal(second.pendingChanges, false);
  assert.equal(editor.dirty, false);
});

test("저장 중 문서가 바뀌면 새 문서의 저장 상태·이름을 바꾸지 않는다", async () => {
  const old = editorFixture(), next = editorFixture();
  let current = old, notifications = 0;
  const result = await saveCurrentDocument({ getEditor: () => current, write: async () => { current = next; return saved; }, onSaved: () => { notifications += 1; } });
  assert.equal(result.pendingChanges, true);
  assert.equal(old.dirty, true);
  assert.equal(next.dirty, true);
  assert.equal(notifications, 0);
});

test("저장 실패·취소는 문서를 저장한 상태로 표시하지 않는다", async () => {
  const editor = editorFixture();
  for (const outcome of [null, { error: "쓰기 실패" }]) {
    const result = await saveCurrentDocument({ getEditor: () => editor, write: async () => outcome });
    assert.deepEqual(result, outcome);
    assert.equal(editor.dirty, true);
  }
});

test("파일 쓰기 후 엔진 응답 실패는 파일 저장과 남은 변경을 함께 알린다", async () => {
  const editor = editorFixture();
  editor.markSaved = async () => { throw new Error("엔진 응답 없음"); };
  let notified = false;
  const result = await saveCurrentDocument({ getEditor: () => editor, write: async () => saved, onSaved: () => { notified = true; } });
  assert.equal(result.filePath, saved.filePath);
  assert.equal(result.pendingChanges, true);
  assert.equal(result.warning, "엔진 응답 없음");
  assert.equal(notified, true);
});

test("MCP 저장: export 도중 취소하면 바이트를 쓰거나 저장 상태를 바꾸지 않는다", async () => {
  const editor = editorFixture(), controller = new AbortController();
  let release, writes = 0, notifications = 0;
  const gate = new Promise((resolve) => { release = resolve; });
  editor.prepareSave = async ({ signal }) => { assert.equal(signal, controller.signal); await gate; return { bytes: new Uint8Array([1]), version: 1 }; };
  const saving = saveCurrentDocument({ getEditor: () => editor, signal: controller.signal, write: async () => { writes += 1; return saved; }, onSaved: () => { notifications += 1; } });
  const rejected = assert.rejects(saving, { name: "AbortError" });
  controller.abort(); release(); await rejected;
  assert.equal(writes, 0);
  assert.equal(editor.dirty, true);
  assert.equal(notifications, 0);
});

test("MCP 저장: 디스크 commit 뒤 취소해도 취소한 요청이 편집 상태를 지우지 않는다", async () => {
  const editor = editorFixture(), controller = new AbortController();
  let notifications = 0, committed = false, committedPath;
  await assert.rejects(saveCurrentDocument({ getEditor: () => editor, signal: controller.signal, write: async () => { committed = true; controller.abort(); return saved; }, onCommitted: (result) => { committedPath = result.filePath; }, onSaved: () => { notifications += 1; } }), { name: "AbortError" });
  assert.equal(committed, true, "실제로 쓴 파일은 취소만으로 되돌리지 않는다");
  assert.equal(committedPath, saved.filePath, "실제 저장 경로는 취소 후에도 문서 메타데이터와 일치시킨다");
  assert.equal(editor.dirty, true);
  assert.equal(notifications, 0);
});

test("MCP 저장: 이미 취소한 대기 요청은 export도 시작하지 않는다", async () => {
  const editor = editorFixture(), controller = new AbortController();
  controller.abort();
  editor.prepareSave = () => { assert.fail("취소한 요청이 export를 시작했다"); };
  await assert.rejects(saveCurrentDocument({ getEditor: () => editor, signal: controller.signal, write: () => { assert.fail("취소한 요청이 파일을 썼다"); } }), { name: "AbortError" });
  assert.equal(editor.dirty, true);
});

test("MCP 저장: 저장 상태 확인 중 취소하면 저장 완료 알림·이름 변경을 보내지 않는다", async () => {
  const editor = editorFixture(), controller = new AbortController();
  let notifications = 0;
  editor.markSaved = async (_version, _name, { signal }) => { assert.equal(signal, controller.signal); controller.abort(); return false; };
  await assert.rejects(saveCurrentDocument({ getEditor: () => editor, signal: controller.signal, write: async () => saved, onSaved: () => { notifications += 1; } }), { name: "AbortError" });
  assert.equal(editor.dirty, true); assert.equal(notifications, 0);
});

test("저장 commit 중 문서가 바뀌면 새 문서에 예전 저장 경로를 붙이지 않는다", async () => {
  const original = editorFixture(), next = editorFixture();
  let editor = original, committedNotifications = 0;
  const result = await saveCurrentDocument({ getEditor: () => editor, write: async () => { editor = next; return saved; }, onCommitted: () => { committedNotifications += 1; } });
  assert.equal(result.pendingChanges, true); assert.equal(committedNotifications, 0);
  assert.equal(next.dirty, true);
});
