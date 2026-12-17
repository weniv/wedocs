import test from "node:test";
import assert from "node:assert/strict";
import { createRhwpAdapter } from "../desktop/renderer/rhwp/adapter.js";
import { HwpxDocument } from "../desktop/hwpx/package.js";
import { sampleDocument } from "./helpers.mjs";

// A native session owns both directions of its own manual history. Restoring a
// host session must not turn an obsolete native future into the new AI branch.
const nativeStudio = () => {
  let current = { bytes: sampleDocument("원문").toBytes(), undo: [], redo: [], dirty: false };
  let epoch = 1, sequence = 0, nextSession = 0;
  const sessions = new Map();
  const studio = {
    element: {},
    async kodocs(operation, args = {}) {
      if (operation === "state") return { documentEpoch: epoch, changeSeq: sequence, historySessions: true,
        dirty: current.dirty, canUndo: current.undo.length > 0, canRedo: current.redo.length > 0, composing: false, pageCount: 1 };
      if (operation === "export") return { bytes: current.bytes.slice(), contentLoss: { count: 0, losses: [], schemaVersion: 1, outputFormat: "hwpx" } };
      if (operation === "validate") { HwpxDocument.load(args.data); studio.afterValidate?.(); return { pageCount: 1 }; }
      if (operation === "view") return { top: 0, left: 0 };
      if (operation === "captureSession") {
        const id = ++nextSession; sessions.set(id, current);
        current = { ...current, undo: [], redo: [] };
        return { id };
      }
      if (operation === "restoreSession") { assert.ok(sessions.has(args.id)); current = sessions.get(args.id); epoch += 1; sequence = 0; return true; }
      if (operation === "discardSession") { sessions.delete(args.id); return true; }
      if (operation === "markChanged") current.dirty = true;
      return true;
    },
    async loadFile(bytes) { current = { bytes: bytes.slice(), undo: [], redo: [], dirty: false }; epoch += 1; sequence = 0; studio.afterLoad?.(); },
    async notifySaved() { current.dirty = false; },
    async focusTarget() {},
    commands: { async execute(command) {
      const from = command === "edit:undo" ? current.undo : current.redo;
      const to = command === "edit:undo" ? current.redo : current.undo;
      if (!from.length) return { ok: false };
      to.push(current.bytes); current.bytes = from.pop(); current.dirty = true; sequence += 1;
      return { ok: true };
    } },
    type(text) { current.undo.push(current.bytes); current.redo.length = 0; current.bytes = sampleDocument(text).toBytes(); current.dirty = true; sequence += 1; },
    destroy() {},
  };
  return studio;
};

test("native 실행 취소 뒤 AI로 새 갈래를 만들면 예전 수동 redo를 복원하지 않는다", async () => {
  const studio = nativeStudio(), editor = await createRhwpAdapter(studio);
  try {
    studio.type("원문 수동");
    assert.equal(await editor.undo(), 1);
    await editor.runAi("replace_text", { find: "원문", replace: "AI" });
    for (let i = 0; i < 3; i += 1) {
      assert.equal(await editor.undo(), 1);
      assert.equal(await editor.text(), "원문");
      assert.equal(await editor.redo(), 1);
      assert.equal(await editor.text(), "AI");
      assert.equal(await editor.redo(), 0);
    }
  } finally { editor.destroy(); }
});

test("AI 경계를 복원한 뒤 새로 되돌린 수동 편집은 AI보다 먼저 redo한다", async () => {
  const studio = nativeStudio(), editor = await createRhwpAdapter(studio);
  try {
    studio.type("접두 원문");
    studio.type("접두 원문 폐기");
    assert.equal(await editor.undo(), 1);
    await editor.runAi("replace_text", { find: "원문", replace: "AI" });
    assert.equal(await editor.undo(), 1);
    assert.equal(await editor.undo(), 1);
    assert.equal(await editor.text(), "원문");
    assert.equal(await editor.redo(), 1);
    assert.equal(await editor.text(), "접두 원문");
    assert.equal(await editor.redo(), 1);
    assert.equal(await editor.text(), "접두 AI");
    assert.equal(await editor.redo(), 0);
    studio.type("접두 AI 새 수동");
    assert.equal(await editor.undo(3), 3);
    assert.equal(await editor.text(), "원문");
    for (const expected of ["접두 원문", "접두 AI", "접두 AI 새 수동"]) {
      assert.equal(await editor.redo(), 1);
      assert.equal(await editor.text(), expected);
    }
    assert.equal(await editor.redo(), 0);
  } finally { editor.destroy(); }
});

for (const stage of ["validate", "load"]) test(`AI ${stage} 중 취소하면 기존 native redo와 경계 뒤 redo를 보존한다`, async () => {
  for (const fenced of [false, true]) {
    const studio = nativeStudio(), editor = await createRhwpAdapter(studio), controller = new AbortController();
    try {
      if (fenced) studio.type("접두 원문");
      studio.type(`${fenced ? "접두 " : ""}원문 수동`);
      assert.equal(await editor.undo(), 1);
      if (fenced) {
        await editor.runAi("replace_text", { find: "원문", replace: "앞선 AI" });
        assert.equal(await editor.undo(2), 2);
      }
      studio[stage === "validate" ? "afterValidate" : "afterLoad"] = () => controller.abort();
      await assert.rejects(editor.runAi("replace_text", { find: "원문", replace: "취소 AI" }, { signal: controller.signal }), { name: "AbortError" });
      assert.equal(await editor.text(), "원문");
      assert.equal(await editor.redo(), 1);
      assert.equal(await editor.text(), fenced ? "접두 원문" : "원문 수동");
      if (fenced) {
        assert.equal(await editor.redo(), 1);
        assert.equal(await editor.text(), "접두 앞선 AI");
      }
      assert.equal(await editor.redo(), 0);
    } finally { editor.destroy(); }
  }
});
