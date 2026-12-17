import test from "node:test";
import assert from "node:assert/strict";
import { startDocumentBackup } from "../desktop/renderer/backup.js";

const setup = (editor) => {
  let clock = 0, changes = 0, tick, cleared = false, current = editor;
  const writes = [];
  const dispose = startDocumentBackup({
    getEditor: () => current, getChanges: () => changes, now: () => clock,
    write: (snapshot) => { writes.push(snapshot); },
    timers: { setInterval: (callback) => { tick = callback; return 7; }, clearInterval: (id) => { assert.equal(id, 7); cleared = true; } },
  });
  return { writes, dispose, tick: () => tick(), at: (time) => { clock = time; }, change: () => { changes += 1; }, replace: (next) => { current = next; }, get cleared() { return cleared; } };
};

test("자동 보관: 입력·AI 작업이 잠잠할 때 원시 snapshot을 보관하고 느린 문서도 다음에 계속 보관한다", async () => {
  let env, exports = 0;
  const bytes = new Uint8Array([1, 2]);
  const editor = { dirty: true, busy: false, format: "hwpx", backupBytes: async () => { exports += 1; env.at(13000); return bytes; } };
  env = setup(editor);
  env.at(5000); editor.busy = true; await env.tick();
  assert.equal(exports, 0, "다른 엔진 작업 중에는 새 export를 큐에 넣지 않는다");
  editor.busy = false; env.change(); await env.tick();
  env.at(10000); await env.tick();
  assert.equal(exports, 1);
  assert.deepEqual(env.writes, [{ bytes, format: "hwpx" }]);
  // 3초 걸린 export 뒤 60초 간격으로 늘지만 보관을 완전히 중단하지 않는다.
  env.at(15000); env.change(); await env.tick();
  env.at(72999); await env.tick();
  assert.equal(exports, 1);
  editor.backupBytes = async () => { exports += 1; return bytes; };
  env.at(73000); await env.tick();
  assert.equal(exports, 2);
  env.dispose(); assert.equal(env.cleared, true);
});

test("자동 보관: 저장·문서 전환·종료가 export보다 먼저 끝나면 오래된 보관본을 다시 쓰지 않는다", async () => {
  for (const finish of ["save", "switch", "dispose"]) {
    let release;
    const editor = { dirty: true, format: "hwpx", backupBytes: () => new Promise((resolve) => { release = resolve; }) };
    const env = setup(editor);
    env.at(5000);
    const pending = env.tick();
    if (finish === "save") editor.dirty = false;
    if (finish === "switch") env.replace({ dirty: true, format: "docx" });
    if (finish === "dispose") env.dispose();
    release(new Uint8Array([1]));
    await pending;
    assert.equal(env.writes.length, 0, finish);
    if (finish !== "dispose") env.dispose();
  }
});

test("자동 보관: 실패한 export는 마지막 보관본을 지우지 않고 다음 간격에 재시도한다", async () => {
  let exports = 0;
  const editor = { dirty: true, format: "docx", toBytes: async () => { if (++exports === 1) throw new Error("일시 오류"); return new Uint8Array([2]); } };
  const env = setup(editor);
  env.at(5000); await env.tick();
  env.at(34000); await env.tick();
  assert.equal(exports, 1);
  env.at(35000); await env.tick();
  assert.equal(exports, 2);
  assert.equal(env.writes.length, 1);
  env.dispose();
});

test("자동 보관: 입력·AI 부탁이 계속되어도 1분 뒤 현재 작업 다음에 snapshot을 요청한다", async () => {
  let exports = 0;
  const editor = { dirty: true, busy: true, format: "hwpx", backupBytes: async () => { exports += 1; return new Uint8Array([1]); } };
  const env = setup(editor);
  for (let second = 1; second < 60; second += 1) {
    env.at(second * 1000); env.change(); await env.tick();
  }
  assert.equal(exports, 0);
  env.at(60000); env.change(); await env.tick();
  assert.equal(exports, 1, "대기 중인 엔진 작업 뒤로 직렬화하며 계속 미루지 않는다");
  assert.equal(env.writes.length, 1);
  env.dispose();
});
