import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
const { createAiRequests } = createRequire(import.meta.url)("../desktop/main/aiRequests.cjs");
const tab = () => ({ contents: { sent: [], isDestroyed: () => false, send(channel, payload) { this.sent.push({ channel, payload }); } } });

test("AI 요청: 다른 탭의 응답은 거절하고 원래 탭의 응답만 받는다", async () => {
  const requests = createAiRequests(), a = tab(), b = tab();
  const result = requests.ask(a, "read", {});
  const id = a.contents.sent[0].payload.id;
  assert.equal(requests.answer(b.contents, { id, result: "다른 문서" }), false);
  assert.equal(requests.size, 1);
  assert.equal(requests.answer(a.contents, { id, result: "원래 문서" }), true);
  assert.equal(await result, "원래 문서");
  assert.equal(requests.size, 0);
});

test("AI 요청: 취소·시간 초과는 화면에도 전달하고 늦은 응답을 무시한다", async () => {
  for (const reason of ["abort", "timeout"]) {
    const requests = createAiRequests(), a = tab(), controller = new AbortController();
    const result = requests.ask(a, "apply", {}, { signal: controller.signal, timeout: reason === "timeout" ? 10 : 1000 });
    const rejected = assert.rejects(result, { code: reason === "abort" ? "CANCELLED" : "TIMEOUT" });
    if (reason === "abort") controller.abort();
    await rejected;
    assert.deepEqual(a.contents.sent.map((message) => message.channel), ["ai:request", "ai:cancel"]);
    assert.equal(requests.answer(a.contents, { id: a.contents.sent[0].payload.id, result: "늦은 결과" }), false);
    assert.equal(requests.size, 0);
  }
});

test("AI 요청: 닫힌 탭·전달 실패·이미 취소한 요청은 대기 기록을 남기지 않는다", async () => {
  const requests = createAiRequests(), a = tab(), controller = new AbortController();
  controller.abort();
  await assert.rejects(requests.ask(a, "apply", {}, { signal: controller.signal }), { code: "CANCELLED" });
  assert.equal(a.contents.sent.length, 0);
  await assert.rejects(requests.ask({ ...a, closed: true }, "read", {}), { code: "NO_TAB" });
  a.contents.send = () => { throw new Error("전달 실패"); };
  await assert.rejects(requests.ask(a, "apply", {}), /전달 실패/);
  assert.equal(requests.size, 0);
});

test("AI 요청: 한 탭이 닫혀도 다른 탭의 요청을 유지한다", async () => {
  const requests = createAiRequests(), a = tab(), b = tab();
  const first = requests.ask(a, "apply", {}), second = requests.ask(b, "read", {});
  const rejected = assert.rejects(first, { code: "NO_TAB" });
  requests.rejectForState(a, "문서를 닫았어요.");
  await rejected;
  assert.equal(requests.size, 1);
  requests.answer(b.contents, { id: b.contents.sent[0].payload.id, result: "유지한 문서" });
  assert.equal(await second, "유지한 문서");
});
