// renderer 요청의 수명: 탭 종료·시간 초과·MCP 연결 종료를 같은 경로로 정리한다.
const requestError = (message, code) => Object.assign(new Error(message), { code });

/** 준비 중인 문서도 취소·탭 종료·다른 문서 교체 시 바로 대기에서 뺀다. */
const waitForAiDocument = (state, { signal, timeout = 30_000 } = {}) => new Promise((resolve, reject) => {
  const loadId = state?.loadId;
  const invalid = () => signal?.aborted ? requestError("AI 부탁을 취소했어요.", "CANCELLED")
    : !state || state.closed || state.contents.isDestroyed() ? requestError("탭이 닫혔어요.", "NO_TAB")
    : state.loadId !== loadId ? requestError("문서가 바뀌었어요. get_open_documents로 다시 확인해 주세요.", "STALE_DOCUMENT") : null;
  const error = invalid();
  if (error) { reject(error); return; }
  if (state.ready) { resolve(state); return; }
  let finished = false;
  const finish = (error) => {
    if (finished) return;
    finished = true;
    clearTimeout(timer);
    signal?.removeEventListener("abort", abort);
    const index = state.waiters.indexOf(ready);
    if (index >= 0) state.waiters.splice(index, 1);
    if (error) reject(error); else resolve(state);
  };
  const ready = (error) => finish(error || invalid());
  const abort = () => finish(requestError("AI 부탁을 취소했어요.", "CANCELLED"));
  const timer = setTimeout(() => finish(requestError("문서를 여는 데 너무 오래 걸려요.", "TIMEOUT")), timeout);
  state.waiters.push(ready);
  signal?.addEventListener("abort", abort, { once: true });
});

const createAiRequests = ({ timeoutMs = 90_000 } = {}) => {
  let serial = 0;
  const pending = new Map();
  const ask = (state, method, params, { signal, timeout = timeoutMs } = {}) => new Promise((resolve, reject) => {
    if (!state || state.closed || state.contents.isDestroyed()) {
      reject(requestError("그 탭이 없어요.", "NO_TAB"));
      return;
    }
    if (signal?.aborted) { reject(requestError("AI 부탁을 취소했어요.", "CANCELLED")); return; }
    const id = ++serial;
    const controller = new AbortController();
    const finish = (error, value, cancel = false) => {
      if (!pending.has(id)) return;
      pending.delete(id);
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      if (cancel) controller.abort();
      if (cancel && !state.closed && !state.contents.isDestroyed()) {
        try { state.contents.send("ai:cancel", { id }); } catch { /* 이미 닫히는 탭 */ }
      }
      if (error) reject(error); else resolve(value);
    };
    const abort = () => finish(requestError("AI 부탁을 취소했어요.", "CANCELLED"), undefined, true);
    const timer = setTimeout(() => finish(requestError("문서 화면이 답하지 않아요.", "TIMEOUT"), undefined, true), timeout);
    pending.set(id, { state, loadId: state.loadId, method, signal: controller.signal, finish });
    signal?.addEventListener("abort", abort, { once: true });
    try { state.contents.send("ai:request", { id, method, params }); }
    catch (error) { finish(error); }
  });
  return {
    ask,
    /** renderer가 보낸 저장 IPC가 아직 살아 있는 같은 탭의 MCP 저장 요청인지 확인한다. */
    signalFor(sender, id, method) {
      const entry = pending.get(id);
      return entry && entry.state.contents === sender && entry.state.loadId === entry.loadId && entry.method === method ? entry.signal : null;
    },
    answer(sender, { id, result, error } = {}) {
      const entry = pending.get(id);
      // 다른 문서 화면이 같은 번호로 답해도 요청을 완료하지 않는다.
      if (!entry || entry.state.contents !== sender) return false;
      if (entry.state.loadId !== entry.loadId) { entry.finish(requestError("문서가 바뀌었어요. 다시 확인해 주세요.", "STALE_DOCUMENT"), undefined, true); return false; }
      entry.finish(error ? requestError(error.message || "처리하지 못했어요.", error.code || "APP") : null, result, error?.code === "CANCELLED");
      return true;
    },
    rejectForState(state, message, code = "NO_TAB") {
      for (const entry of [...pending.values()]) if (entry.state === state) entry.finish(requestError(message, code), undefined, true);
    },
    get size() { return pending.size; },
  };
};
module.exports = { createAiRequests, waitForAiDocument };
