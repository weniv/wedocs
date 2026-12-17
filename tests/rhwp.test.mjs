import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { studioOrigin, isUsableParentOrigin } from "../desktop/rhwp-sdk/origin.js";
import { createRhwpAdapter } from "../desktop/renderer/rhwp/adapter.js";
import { validateHwpxForSave, lossCount } from "../desktop/renderer/rhwp/save.js";
import { sampleDocument, TINY_PNG } from "./helpers.mjs";
import { HwpxDocument } from "../desktop/hwpx/package.js";
import { runCommand } from "../desktop/hwpx/commands.js";
import { elements, findAll } from "../desktop/common/xml.js";
import { EditorTransport } from "../desktop/rhwp-sdk/transport.js";
import { documentWithBinaryChecksumError } from "./helpers/hwpx-loss.mjs";
import { documentWithHighlightedField } from "./helpers/hwpx-field.mjs";
import { FIELD_METADATA_CASES, documentWithFieldMetadata, fieldMetadata } from "./helpers/hwpx-field-metadata.mjs";
import { listFields } from "../desktop/hwpx/ops.js";
import { verifyRhwpCore } from "../scripts/rhwp-core-manifest.mjs";

const noLoss = { schemaVersion: 1, outputFormat: "hwpx", count: 0, losses: [] };
const fakeStudio = (initial = sampleDocument().toBytes()) => {
  let bytes = initial, epoch = 1, seq = 0, dirty = false;
  const stateListeners = new Set();
  const calls = { exports: 0, loads: 0, validations: 0 };
  const studio = {
    calls, element: {},
    async kodocs(op, args) {
      if (op === "state") return { documentEpoch: epoch, changeSeq: seq, dirty, pageCount: 1, canUndo: false, canRedo: false };
      if (op === "export") { calls.exports += 1; return { bytes: bytes.slice(), contentLoss: studio.contentLoss || noLoss }; }
      if (op === "validate") { calls.validations += 1; HwpxDocument.load(args.data); return { pageCount: 1 }; }
      if (op === "markChanged") dirty = true;
      if (op === "view") return { top: 120, left: 0 };
    },
    async loadFile(next, _, options) { assert.equal(options.skipUnsavedGuard, true); bytes = next.slice(); epoch += 1; seq = 0; dirty = false; calls.loads += 1; },
    async notifySaved() { dirty = false; },
    async focusTarget() {}, commands: { async execute() { return { ok: true }; } }, destroy() {},
    onStateChanged(listener) { stateListeners.add(listener); return () => stateListeners.delete(listener); },
    type(next) { bytes = next; seq += 1; dirty = true; for (const listener of stateListeners) listener(); },
  };
  return studio;
};

test("rhwp SDK: 중첩 문서 바이트는 원본 버퍼를 보존한 채 MessagePort로 옮긴다", async () => {
  const bytes = new Uint8Array([1, 2, 3, 4, 5, 6]), original = bytes.slice();
  const transport = new EditorTransport({ contentWindow: {} }, "http://localhost:5186/rhwp-studio/index.html", { window: { removeEventListener() {} }, requestTimeoutMs: 1000 });
  transport._send = (message, transfer) => {
    assert.equal(transfer.length, 1);
    const received = structuredClone(message, { transfer });
    transport._handlePortMessage({ type: "rhwp-response", version: 1, sessionId: message.sessionId, id: message.id, result: received.params.args.data });
  };
  try {
    const result = await transport.request("kodocs", { operation: "validate", args: { data: bytes.subarray(1, 5) } });
    assert.deepEqual(result, new Uint8Array([2, 3, 4, 5]));
    assert.deepEqual(bytes, original, "저장·실행 취소에 쓰는 원본 바이트를 detach하지 않는다");
  } finally { transport.destroy(); }
});

test("rhwp 출처: HTTP(S)와 앱 출처 하나만 허용한다", () => {
  for (const origin of ["https://docs.example", "http://localhost:5187", "wenote-kodocs://app"]) {
    assert.equal(isUsableParentOrigin(origin), true);
    assert.equal(studioOrigin(new URL(origin + "/rhwp-studio/index.html")), origin);
  }
  for (const origin of ["null", "", "file:///tmp", "data:text/html,x", "wenote-kodocs://other", "wenote-kodocs://app:80", "wenote-kodocs://user@app", "https://docs.example/path"]) assert.equal(isUsableParentOrigin(origin), false, origin);
  for (const url of ["file:///a", "data:text/html,x", "wenote-kodocs://other/a"]) assert.throws(() => studioOrigin(new URL(url)));
});

test("rhwp 어댑터: 결과 글 유지, 변경 번호 캐시, AI 왕복·실행 취소·다시 실행", async () => {
  const source = sampleDocument("제목\n\n| 항목 | 내용 |\n| --- | --- |\n| 장소 | 미정 |"), bytes = source.toBytes(), studio = fakeStudio(bytes);
  const editor = await createRhwpAdapter(studio);
  try {
    assert.deepEqual(await editor.runAi("read_document", {}), runCommand(HwpxDocument.load(bytes), "read_document", {}));
    await editor.runAi("document_info", {});
    assert.equal(studio.calls.exports, 1, "그대로인 문서는 다시 내보내지 않는다");
    const args = { find: "미정", replace: "본관 3층", all: true };
    const expected = runCommand(HwpxDocument.load(bytes), "replace_text", args);
    assert.deepEqual(await editor.runAi("replace_text", args), expected);
    assert.match(await editor.text(), /본관 3층/);
    assert.equal(editor.dirty, true);
    assert.equal(await editor.undo(), 1);
    assert.equal(await editor.text(), source.text());
    assert.equal(editor.dirty, false);
    assert.equal(await editor.redo(), 1);
    assert.match(await editor.text(), /본관 3층/);
    const snapshot = await editor.prepareSave();
    assert.ok(snapshot.bytes.length > 1000);
    await editor.markSaved(snapshot.version);
    assert.equal(editor.dirty, false);
    assert.equal(await editor.undo(), 1);
    assert.equal(editor.dirty, true, "저장 뒤 되돌리면 다시 저장해야 한다");
    const changed = sampleDocument("새로 친 글").toBytes();
    studio.type(changed);
    assert.match((await editor.runAi("read_document", {})).text, /새로 친 글/);
  } finally { editor.destroy(); }
});

test("rhwp 어댑터: AI 실행 취소 뒤 새로 쓰면 앞선 다시 실행은 사라진다", async () => {
  const studio = fakeStudio(sampleDocument("원문").toBytes()), editor = await createRhwpAdapter(studio);
  try {
    await editor.runAi("replace_text", { find: "원문", replace: "AI 수정" });
    assert.equal(await editor.undo(), 1);
    studio.type(sampleDocument("직접 쓴 글").toBytes());
    assert.equal(await editor.redo(), 0);
    assert.match(await editor.text(), /직접 쓴 글/);
  } finally { editor.destroy(); }
});

test("rhwp 어댑터: 내부 메뉴의 undo·redo 요청도 같은 AI 기록을 쓰고 가용 상태를 돌려준다", async () => {
  const studio = fakeStudio(sampleDocument("원문").toBytes()), listeners = new Set(), failures = [];
  const kodocs = studio.kodocs.bind(studio);
  let flags;
  studio.onHostCommand = (listener) => { listeners.add(listener); return () => listeners.delete(listener); };
  studio.kodocs = async (operation, args) => {
    if (operation === "hostHistory") { flags = args; return true; }
    return kodocs(operation, args);
  };
  const editor = await createRhwpAdapter(studio, { onError: (error) => failures.push(error.message) });
  const dispatch = (command) => { for (const listener of listeners) listener({ command }); };
  try {
    assert.deepEqual(flags, { enabled: true, canUndo: false, canRedo: false });
    await editor.runAi("replace_text", { find: "원문", replace: "AI 수정" });
    assert.deepEqual(flags, { enabled: true, canUndo: true, canRedo: false });
    dispatch("edit:undo");
    assert.equal(await editor.text(), "원문");
    assert.deepEqual(flags, { enabled: true, canUndo: false, canRedo: true });
    dispatch("edit:redo");
    assert.equal(await editor.text(), "AI 수정");
    assert.deepEqual(flags, { enabled: true, canUndo: true, canRedo: false });
    for (const listener of listeners) listener(null);
    assert.deepEqual(failures, []);
  } finally { editor.destroy(); }
  assert.equal(listeners.size, 0);
});

test("rhwp 자동 보관: ZIP을 다시 풀지 않고 원시 snapshot을 보관하며 다음 읽기는 정상적으로 해석한다", async () => {
  const source = sampleDocument("보관할 문서"), bytes = source.toBytes(), studio = fakeStudio(bytes);
  const editor = await createRhwpAdapter(studio);
  const load = HwpxDocument.load;
  let parsed = 0;
  HwpxDocument.load = (...args) => { parsed += 1; return load(...args); };
  try {
    assert.deepEqual(await editor.backupBytes(), bytes);
    assert.equal(parsed, 0);
    assert.equal(studio.calls.exports, 1);
    assert.equal(await editor.text(), source.text());
    assert.equal(parsed, 1);
    assert.equal(studio.calls.exports, 1, "같은 버전의 다음 읽기는 보관한 snapshot을 쓴다");
  } finally { HwpxDocument.load = load; editor.destroy(); }
});

test("rhwp 자동 보관: 앞선 변환 손실도 복구 후 저장 검사까지 남긴다", async () => {
  const studio = fakeStudio(sampleDocument().toBytes());
  studio.contentLoss = { ...noLoss, count: 1, losses: [{}] };
  const editor = await createRhwpAdapter(studio, { importedLosses: 2 });
  let recovered;
  try {
    const bytes = await editor.backupBytes();
    assert.equal(editor.backupLosses, 3);
    let asked;
    recovered = await createRhwpAdapter(fakeStudio(bytes), { importedLosses: editor.backupLosses, confirmLoss: async (count) => { asked = count; return false; } });
    assert.equal(await recovered.prepareSave(), null);
    assert.equal(asked, 3);
  } finally { recovered?.destroy(); editor.destroy(); }
});

test("rhwp 어댑터: 실패한 명령은 캐시·studio를 바꾸지 않는다", async () => {
  const studio = fakeStudio(), editor = await createRhwpAdapter(studio);
  try {
    const before = await editor.text();
    await assert.rejects(editor.runAi("set_paragraph_text", { block: 99999, text: "실패" }));
    assert.equal(await editor.text(), before);
    assert.equal(studio.calls.loads, 0);
  } finally { editor.destroy(); }
});

test("HWPX 편집 사본: 큰 그림을 공유하면서 실패한 서식·본문 변경은 원본 캐시에 섞이지 않는다", () => {
  const source = sampleDocument();
  source.addBinary(TINY_PNG, "png");
  const originalBytes = source.toBytes({ touch: false }), original = HwpxDocument.load(originalBytes);
  const copy = original.cloneForEdit();
  assert.equal(copy.files.get("BinData/image1.png"), original.files.get("BinData/image1.png"), "읽기 전용 그림을 재복사하지 않는다");
  assert.throws(() => runCommand(copy, "set_table_cells", { table: 1, cells: [
    { row: 2, col: 2, text: "부분 수정", format: { size: 18, bold: true } },
    { row: 999, col: 2, text: "실패" },
  ] }));
  assert.deepEqual(original.toBytes({ touch: false }), originalBytes);
  runCommand(copy, "replace_text", { find: "심화 과정", replace: "사본 내용" });
  assert.match(copy.text(), /사본 내용/);
  assert.doesNotMatch(original.text(), /사본 내용/);
  assert.equal(HwpxDocument.load(copy.toBytes()).files.get("BinData/image1.png").length, TINY_PNG.length);
});

test("rhwp 어댑터: 변경 알림은 다음 주기 전에 dirty·읽기 캐시를 갱신한다", async () => {
  const studio = fakeStudio(), editor = await createRhwpAdapter(studio);
  try {
    await editor.text();
    studio.type(sampleDocument("바로 고친 글").toBytes());
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(editor.dirty, true);
    assert.match(await editor.text(), /바로 고친 글/);
  } finally { editor.destroy(); }
});

test("rhwp 어댑터: AI 교체 직전에 들어온 직접 입력은 덮어쓰지 않는다", async () => {
  const studio = fakeStudio(sampleDocument("원문").toBytes());
  const original = studio.kodocs.bind(studio);
  let changed = false;
  studio.kodocs = async (op, args) => {
    const result = await original(op, args);
    // 최종 버전 조회와 실제 교체 사이에 도착한 입력 이벤트.
    if (op === "view" && !changed) {
      changed = true;
      studio.type(sampleDocument("원문 직접 입력").toBytes());
    }
    return result;
  };
  const editor = await createRhwpAdapter(studio);
  try {
    await assert.rejects(editor.runAi("replace_text", { find: "원문", replace: "AI 수정" }), /문서가 바뀌/);
    assert.match(await editor.text(), /원문 직접 입력/);
    assert.equal(studio.calls.loads, 0);
    assert.equal(editor.dirty, true);
    assert.equal(!!studio.element.inert, false, "거절 뒤 입력을 다시 받는다");
  } finally { editor.destroy(); }
});

test("rhwp 어댑터: 실패 복구를 마칠 때까지 문서 입력을 잠근다", async () => {
  const studio = fakeStudio(sampleDocument("원문").toBytes());
  const original = studio.loadFile.bind(studio);
  let attempts = 0;
  studio.loadFile = async (...args) => {
    attempts += 1;
    assert.equal(studio.element.inert, true, "실패한 교체와 원문 복구 사이에도 입력 금지");
    await original(...args);
    if (attempts === 1) throw new Error("화면 교체 실패");
  };
  const editor = await createRhwpAdapter(studio);
  try {
    await assert.rejects(editor.runAi("replace_text", { find: "원문", replace: "AI 수정" }), /화면 교체 실패/);
    assert.equal(await editor.text(), "원문");
    assert.equal(editor.dirty, false);
    assert.equal(!!studio.element.inert, false);
    assert.equal(await editor.undo(), 0, "실패한 수정은 실행 취소에 남기지 않는다");
  } finally { editor.destroy(); }
});

test("rhwp 어댑터: 메뉴 명령은 AI 교체가 끝난 뒤 실행한다", async () => {
  const studio = fakeStudio(sampleDocument("원문").toBytes());
  const original = studio.kodocs.bind(studio);
  let startValidation, finishValidation;
  const validating = new Promise((resolve) => { startValidation = resolve; });
  const gate = new Promise((resolve) => { finishValidation = resolve; });
  studio.kodocs = async (op, args) => {
    if (op === "validate") { startValidation(); await gate; }
    return original(op, args);
  };
  const calls = [];
  studio.commands.execute = async (id) => { calls.push(id); return { ok: true }; };
  const editor = await createRhwpAdapter(studio);
  try {
    const ai = editor.runAi("replace_text", { find: "원문", replace: "AI 수정" });
    await validating;
    const menu = editor.command("format:bold");
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(calls, [], "AI가 만든 바이트로 메뉴 변경을 덮어쓰면 안 된다");
    finishValidation();
    await Promise.all([ai, menu]);
    assert.deepEqual(calls, ["format:bold"]);
  } finally { finishValidation(); editor.destroy(); }
});

test("rhwp 어댑터: 다른 문서를 열면 이전 AI 실행 취소 기록을 버린다", async () => {
  const studio = fakeStudio(sampleDocument("앞 문서").toBytes()), editor = await createRhwpAdapter(studio);
  try {
    await editor.runAi("replace_text", { find: "앞 문서", replace: "앞 문서 수정" });
    await studio.loadFile(sampleDocument("새 문서").toBytes(), "새 문서.hwpx", { skipUnsavedGuard: true });
    assert.equal(await editor.undo(), 0);
    assert.equal(await editor.text(), "새 문서");
  } finally { editor.destroy(); }
});

test("rhwp 어댑터: 검사 중 취소하면 AI를 반영하지 않고 교체 중 취소하면 원문을 복구한다", async () => {
  for (const stage of ["validate", "load"]) {
    const studio = fakeStudio(sampleDocument("원문").toBytes()), controller = new AbortController();
    if (stage === "validate") {
      const original = studio.kodocs.bind(studio);
      studio.kodocs = async (op, args) => { const result = await original(op, args); if (op === "validate") controller.abort(); return result; };
    } else {
      const original = studio.loadFile.bind(studio);
      studio.loadFile = async (...args) => { await original(...args); controller.abort(); };
    }
    const editor = await createRhwpAdapter(studio);
    try {
      await assert.rejects(editor.runAi("replace_text", { find: "원문", replace: "취소한 내용" }, { signal: controller.signal }), { name: "AbortError" });
      assert.equal(await editor.text(), "원문");
      assert.equal(editor.dirty, false);
      assert.equal(await editor.undo(), 0);
      assert.equal(!!studio.element.inert, false);
    } finally { editor.destroy(); }
  }
});

test("rhwp 어댑터: AI 문단으로 이동할 때 실제 본문 글자 수를 쓴다", async () => {
  const studio = fakeStudio(sampleDocument("원문").toBytes()), targets = [];
  studio.focusTarget = async (target) => { targets.push(target); };
  const editor = await createRhwpAdapter(studio);
  try {
    await editor.runAi("set_paragraph_text", { block: 1, text: "고친 문단 😀" });
    assert.deepEqual(targets, [{ kind: "body_paragraph", section: 0, paragraph: 0, charOffset: 0, length: Array.from("고친 문단 😀").length }]);
  } finally { editor.destroy(); }
});

test("rhwp 어댑터: 나란한 표 두 개 뒤 문단도 MCP 블록 번호로 찾아간다", async () => {
  const doc = sampleDocument("머리\n\n| 가 | 나 |\n| --- | --- |\n| 다 | 라 |\n\n| 마 | 바 |\n| --- | --- |\n| 사 | 아 |\n\n꼬리");
  const root = doc.sections[0].xml.root;
  const [first, second] = elements(root, "hp:p").filter((p) => findAll(p, "hp:tbl").length);
  first.children.push(...elements(second, "hp:run").filter((run) => findAll(run, "hp:tbl").length));
  root.children.splice(root.children.indexOf(second), 1);
  const studio = fakeStudio(doc.toBytes()), targets = [];
  studio.focusTarget = async (target) => { targets.push(target); };
  const editor = await createRhwpAdapter(studio);
  try {
    await editor.runAi("set_paragraph_text", { block: 4, text: "고친 꼬리" });
    assert.deepEqual(targets, [{ kind: "body_paragraph", section: 0, paragraph: 2, charOffset: 0, length: 5 }]);
  } finally { editor.destroy(); }
});

test("rhwp 어댑터: 한글 조합 중에는 중간 글을 AI 편집·저장으로 확정하지 않는다", async () => {
  const studio = fakeStudio(sampleDocument("원문").toBytes()), original = studio.kodocs.bind(studio);
  studio.kodocs = async (op, args) => {
    const result = await original(op, args);
    return op === "state" ? { ...result, composing: true } : result;
  };
  const editor = await createRhwpAdapter(studio);
  try {
    await assert.rejects(editor.runAi("replace_text", { find: "원문", replace: "AI" }), /글자 입력/);
    await assert.rejects(editor.prepareSave(), /글자 입력/);
    await assert.rejects(editor.undo(), /글자 입력/);
    assert.equal(studio.calls.exports, 0);
    assert.equal(studio.calls.loads, 0);
  } finally { editor.destroy(); }
});

test("rhwp 저장: 마지막 상태 조회 후 입력이 와도 엔진에서 버전을 다시 확인한다", async () => {
  const studio = fakeStudio(sampleDocument("원문").toBytes()), original = studio.kodocs.bind(studio);
  studio.kodocs = async (op, args) => {
    if (op === "markSaved") {
      studio.type(sampleDocument("저장 직후 직접 입력").toBytes());
      const current = await original("state");
      if (`${current.documentEpoch}:${current.changeSeq}` !== args.expectedVersion) return { saved: false };
      await studio.notifySaved();
      return { saved: true };
    }
    const result = await original(op, args);
    return op === "state" ? { ...result, historySessions: true } : result;
  };
  const editor = await createRhwpAdapter(studio);
  try {
    const snapshot = await editor.prepareSave();
    assert.equal(await editor.markSaved(snapshot.version), false);
    assert.equal(editor.dirty, true);
    assert.equal(await editor.text(), "저장 직후 직접 입력");
  } finally { editor.destroy(); }
});

test("rhwp 저장: AI가 다시 연 뒤에도 앞선 손실 보고를 확인한다", async () => {
  const studio = fakeStudio(sampleDocument("원문").toBytes());
  studio.contentLoss = { ...noLoss, count: 1, losses: [{}] };
  let asked = 0;
  const editor = await createRhwpAdapter(studio, { confirmLoss: async (count) => { asked = count; return false; } });
  try {
    await editor.runAi("replace_text", { find: "원문", replace: "바꿈" });
    studio.contentLoss = noLoss;
    assert.equal(await editor.prepareSave(), null);
    assert.equal(asked, 1);
  } finally { editor.destroy(); }
});

test("rhwp 저장: 두 엔진 검사·손실 확인·확인 중 변경을 모두 지킨다", async () => {
  const bytes = sampleDocument().toBytes();
  let called = false;
  await assert.rejects(validateHwpxForSave(new Uint8Array(12), async () => { called = true; }));
  assert.equal(called, false);
  await assert.rejects(validateHwpxForSave(bytes, async () => { throw new Error("rhwp 거절"); }), /rhwp 거절/);
  assert.throws(() => lossCount({ count: 0 }), /보고서/);
  const studio = fakeStudio(bytes), original = studio.kodocs.bind(studio);
  studio.kodocs = async (op, args) => {
    const result = await original(op, args);
    if (op === "export") result.contentLoss = { ...noLoss, count: 1, losses: [{}] };
    return result;
  };
  let approved = false;
  const editor = await createRhwpAdapter(studio, { confirmLoss: async (count) => { assert.equal(count, 1); return approved; } });
  try {
    assert.equal(await editor.prepareSave(), null, "확인 없이는 저장 바이트를 주지 않는다");
    approved = true;
    assert.ok((await editor.prepareSave()).bytes);
  } finally { editor.destroy(); }
  const changed = fakeStudio(bytes);
  const racing = await createRhwpAdapter(changed, { importedLosses: 1, confirmLoss: async () => { changed.type(sampleDocument("확인 중 바뀜").toBytes()); return true; } });
  try { await assert.rejects(racing.prepareSave(), /확인하는 사이/); }
  finally { racing.destroy(); }
});

test("rhwp 저장: 실제 WASM과 우리 엔진으로 다시 연다", async () => {
  const rhwp = await import("@rhwp/core");
  rhwp.initSync({ module: fs.readFileSync(createRequire(import.meta.url).resolve("@rhwp/core/rhwp_bg.wasm")) });
  await validateHwpxForSave(sampleDocument().toBytes(), async (bytes) => {
    const doc = new rhwp.HwpDocument(bytes);
    try { return { pageCount: doc.pageCount() }; } finally { doc.free(); }
  });
});

test("rhwp 손실 보고: CRC가 틀린 그림을 실제 코어가 빈 데이터로 내보낼 때 보고서가 함께 나온다", async () => {
  const source = documentWithBinaryChecksumError(), before = HwpxDocument.load(source);
  assert.ok([...before.binData.values()].every((item) => before.files.get(item.path).length > 0));
  const rhwp = await import("@rhwp/core");
  rhwp.initSync({ module: fs.readFileSync(createRequire(import.meta.url).resolve("@rhwp/core/rhwp_bg.wasm")) });
  const doc = new rhwp.HwpDocument(source);
  try {
    const output = doc.exportHwpxWithReport();
    try {
      const report = JSON.parse(output.contentLoss()), exported = HwpxDocument.load(output.takeBytes());
      assert.equal(lossCount(report), 1);
      assert.equal(report.losses[0].code, "binaryContentEmptied");
      assert.ok([...exported.binData.values()].some((item) => exported.files.get(item.path).length === 0));
    } finally { output.free(); }
  } finally { doc.free(); }
});

test("rhwp 실제 코어: 형광펜과 겹치는 메모·누름틀의 범위를 저장·재열기 후에도 보존한다", async () => {
  const rhwp = await import("@rhwp/core");
  rhwp.initSync({ module: fs.readFileSync(createRequire(import.meta.url).resolve("@rhwp/core/rhwp_bg.wasm")) });
  for (const type of ["MEMO", "CLICK_HERE"]) for (const prefix of ["", "앞", "😀"]) for (const markBeforeField of [true, false]) {
    const source = documentWithHighlightedField({ type, prefix, markBeforeField });
    let current = source.toBytes();
    for (let round = 0; round < 2; round += 1) {
      const native = new rhwp.HwpDocument(current);
      try { current = native.exportHwpx(); } finally { native.free(); }
      const after = HwpxDocument.load(current), fields = listFields(after);
      assert.equal(after.text(), source.text());
      assert.equal(fields.length, 1);
      assert.equal(fields[0].type, type);
      assert.equal(fields[0].name, "범위 검사");
      assert.equal(fields[0].direction, "범위 안내");
      assert.equal(fields[0].text, "범위안쪽 ", `${type}, prefix=${prefix}, before=${markBeforeField}, round=${round}`);
    }
  }
});

test("rhwp 실제 코어: 필드 순서·metaTag는 AI 편집과 반복 저장 뒤에도 보존한다", async () => {
  const rhwp = await import("@rhwp/core");
  rhwp.initSync({ module: fs.readFileSync(createRequire(import.meta.url).resolve("@rhwp/core/rhwp_bg.wasm")) });
  for (const [index, value] of FIELD_METADATA_CASES.entries()) {
    const source = documentWithFieldMetadata(value), expected = fieldMetadata(source);
    const original = source.toBytes(), fingerprint = createHash("sha256").update(original).digest("hex");
    let current = original, expectedText = source.text();
    for (let round = 0; round < 3; round += 1) {
      const native = new rhwp.HwpDocument(current);
      try { current = native.exportHwpx(); } finally { native.free(); }
      const after = HwpxDocument.load(current);
      assert.deepEqual(fieldMetadata(after), expected, `metadata case ${index + 1}, round ${round}`);
      assert.equal(after.text(), expectedText, "metadata를 본문 글자로 옮기지 않는다");
      if (round === 0) {
        assert.equal(runCommand(after, "insert_content", { after: 0, markdown: "AI metadata edit" }).edited, true);
        current = after.toBytes();
        expectedText = after.text();
      }
    }
    assert.equal(createHash("sha256").update(original).digest("hex"), fingerprint);
  }
});

test("rhwp 빌드: 고정판·파일 지문·외부 주소·서비스 워커 없음", () => {
  const root = new URL("../desktop/rhwp-studio/", import.meta.url);
  const manifest = JSON.parse(fs.readFileSync(new URL("build.json", root), "utf8"));
  const version = JSON.parse(fs.readFileSync(new URL("../scripts/rhwp-version.json", import.meta.url), "utf8"));
  assert.equal(manifest.commit, version.commit);
  assert.equal(manifest.version, version.version);
  const coreDir = fs.realpathSync(new URL("../node_modules/@rhwp/core/", import.meta.url));
  const core = verifyRhwpCore(coreDir);
  assert.deepEqual(manifest.core, core.build);
  const wasm = Object.entries(manifest.hashes).filter(([name]) => /(?:^|\/)rhwp_bg(?:-[^/]+)?\.wasm$/.test(name));
  assert.equal(wasm.length, 1);
  assert.equal(wasm[0][1], core.build.hashes["rhwp_bg.wasm"]);
  const patches = new URL("../patches/rhwp-studio/", import.meta.url);
  assert.deepEqual(Object.keys(manifest.patches), fs.readdirSync(patches).filter((name) => name.endsWith(".patch")).sort());
  for (const [name, hash] of Object.entries(manifest.patches)) {
    const patch = fs.readFileSync(new URL(name, patches));
    assert.ok(!patch.includes(13), `${name}: Git checkout 뒤에도 같은 지문이 되도록 LF로 고정한다`);
    assert.equal(createHash("sha256").update(patch).digest("hex"), hash, name);
  }
  for (const [name, hash] of Object.entries(manifest.sdkHashes)) assert.equal(createHash("sha256").update(fs.readFileSync(new URL(`../desktop/rhwp-sdk/${name}`, import.meta.url))).digest("hex"), hash, name);
  const external = new Set();
  for (const [file, hash] of Object.entries(manifest.hashes)) {
    assert.doesNotMatch(file, /^samples\/|\.hwpx?$/i, "예제 문서는 배포하지 않는다");
    const data = fs.readFileSync(new URL(file, root));
    assert.equal(createHash("sha256").update(data).digest("hex"), hash, file);
    if (/\.(?:js|css|html|json|svg|txt|md)$/.test(file)) assert.ok(!data.includes(13), `${file}: 줄 끝은 LF로 고정한다`);
    assert.doesNotMatch(file, /(?:^|\/)(?:sw|registerSW|workbox[^/]*)\.js$/);
    if (!/\.(?:js|css|html)$/.test(file)) continue;
    for (const match of data.toString("utf8").matchAll(/https?:\/\/[^\s<>"'\\)]+/g)) {
      // XML 이름공간·HTML 규격 주소는 요청 주소가 아니다.
      if (!/^(?:http:\/\/www\.w3\.org\/|http:\/\/schemas\.microsoft\.com\/)/.test(match[0])) external.add(match[0]);
    }
  }
  assert.deepEqual([...external], []);
  const sdk = fs.readFileSync(new URL("../desktop/rhwp-sdk/index.js", import.meta.url), "utf8");
  assert.doesNotMatch(sdk, /edwardkim\.github\.io/);
});

test("rhwp 어댑터: 사람이 다른 칸(누름틀 채우기 창 등)에서 치는 중이면 AI가 고친 문단으로 초점을 옮기지 않는다 (재검토 A)", async () => {
  const studio = fakeStudio(sampleDocument("원문").toBytes()), targets = [];
  const input = { focus() {} }, owner = { body: {}, activeElement: input };
  studio.element = { ownerDocument: owner, closest: () => null };
  studio.focusTarget = async (target) => { targets.push(target); };
  const editor = await createRhwpAdapter(studio);
  try {
    await editor.runAi("set_paragraph_text", { block: 1, text: "고친 문단" });
    assert.deepEqual(targets, [], "창의 칸에 초점이 있으면 부르지 않는다");
    owner.activeElement = studio.element;
    await editor.runAi("set_paragraph_text", { block: 1, text: "다시 고친 문단" });
    assert.equal(targets.length, 1, "문서에 초점이 있으면 고친 문단으로 간다");
  } finally { editor.destroy(); }
});
