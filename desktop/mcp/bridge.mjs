// MCP 서버 → 켜져 있는 wedocs 앱으로 가는 통로.
//
// 앱은 켜질 때 사용자 데이터 폴더의 ai-session.json에 통로 이름(pipe)과 열쇠(token)를 적는다 (main/aiBridge.cjs).
// 여기서는 그 통로로 한 줄에 JSON 하나씩 주고받는다: { id, token, method, params } → { id, result } 또는 { id, error }.
// 앱이 열린 문서를 AI 대신 고치므로 사용자는 고치는 모습을 앱에서 바로 본다.
import fs from "node:fs";
import net from "node:net";
import path from "node:path";

export const sessionFile = (userDataDir) => path.join(userDataDir, "ai-session.json");

export const readSession = (userDataDir) => {
  try {
    const session = JSON.parse(fs.readFileSync(sessionFile(userDataDir), "utf8"));
    if (!session || typeof session.pipe !== "string" || !session.pipe || typeof session.token !== "string" || !session.token
      || !Number.isSafeInteger(session.pid) || session.pid <= 0) return null;
    // 앱이 갑자기 꺼져 파일만 남은 경우
    try {
      process.kill(session.pid, 0);
    } catch (error) {
      if (error.code === "ESRCH") return null;
    }
    return session;
  } catch {
    return null;
  }
};

export class BridgeError extends Error {
  constructor(message, code = "BRIDGE") {
    super(message);
    this.code = code;
  }
}

/**
 * 앱에 부탁 하나를 보내고 답을 기다린다.
 * @param {{ pipe: string, token: string }} session
 */
export const callApp = (session, method, params = {}, { timeout = 120_000, signal } = {}) =>
  new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(new BridgeError("AI 부탁을 취소했어요.", "CANCELLED")); return; }
    const socket = net.connect(session.pipe);
    const id = Math.random().toString(36).slice(2);
    let buffer = "";
    let settled = false;
    let requestSent = false;
    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      socket.destroy();
      if (error) {
        error.requestSent = requestSent;
        if (requestSent && ["apply", "save", "undo"].includes(method) && ["UNREACHABLE", "CLOSED", "TIMEOUT", "PROTOCOL"].includes(error.code)) {
          error.message += " 요청은 앱에 전달했지만 적용 결과를 확인하지 못했어요. get_open_documents와 read_document로 열린 문서를 확인한 뒤 다시 시도해 주세요.";
        }
        reject(error);
      }
      else resolve(value);
    };
    const timer = setTimeout(() => finish(new BridgeError("wedocs가 답하지 않아요.", "TIMEOUT")), timeout);
    const abort = () => finish(new BridgeError("AI 부탁을 취소했어요.", "CANCELLED"));
    signal?.addEventListener("abort", abort, { once: true });
    socket.setEncoding("utf8");
    socket.on("connect", () => { requestSent = true; socket.write(`${JSON.stringify({ id, token: session.token, method, params })}\n`); });
    socket.on("data", (chunk) => {
      if (settled) return;
      buffer += chunk;
      if (buffer.length > 64 * 1024 * 1024) { finish(new BridgeError("앱에서 받은 응답이 너무 커요.", "PROTOCOL")); return; }
      let newline = buffer.indexOf("\n");
      while (newline >= 0) {
        const line = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 1);
        newline = buffer.indexOf("\n");
        let message;
        try {
          message = JSON.parse(line);
        } catch {
          finish(new BridgeError("앱에서 받은 응답의 형식을 확인하지 못했어요.", "PROTOCOL")); return;
        }
        if (!message || typeof message !== "object" || Array.isArray(message) || typeof message.id !== "string") {
          finish(new BridgeError("앱에서 받은 응답의 형식을 확인하지 못했어요.", "PROTOCOL")); return;
        }
        if (message.id !== id) continue;
        if (Object.hasOwn(message, "result") === Object.hasOwn(message, "error")
          || (Object.hasOwn(message, "error") && (!message.error || typeof message.error !== "object" || Array.isArray(message.error)))) {
          finish(new BridgeError("앱에서 받은 응답의 형식을 확인하지 못했어요.", "PROTOCOL")); return;
        }
        if (message.error) finish(new BridgeError(typeof message.error.message === "string" ? message.error.message : "앱에서 처리하지 못했어요.", typeof message.error.code === "string" ? message.error.code : "APP"));
        else finish(null, message.result);
        return;
      }
    });
    socket.on("error", (error) => finish(new BridgeError(`wedocs에 닿지 못했어요 (${error.code || error.message}).`, "UNREACHABLE")));
    socket.on("close", () => finish(new BridgeError("wedocs와의 연결이 끊겼어요.", "CLOSED")));
  });

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * 앱에 닿는 통로. 앱이 꺼져 있으면 launch()로 켜고 통로가 생길 때까지 기다린다.
 * @param {{ userDataDir: string, launch?: () => void }} options
 */
export const createBridge = ({ userDataDir, launch }) => {
  const ping = async (session, signal) => {
    try {
      await callApp(session, "ping", {}, { timeout: 3000, signal });
      return true;
    } catch (error) {
      if (error.code === "CANCELLED") throw error;
      return false;
    }
  };

  /** 켜져 있는 앱의 세션 (없으면 null) */
  const current = async ({ signal } = {}) => {
    if (signal?.aborted) throw new BridgeError("AI 부탁을 취소했어요.", "CANCELLED");
    const session = readSession(userDataDir);
    if (session && (await ping(session, signal))) return session;
    return null;
  };

  /** 앱을 켜서라도 세션을 얻는다. 켤 수 없으면 null */
  const ensure = async ({ start = true, waitMs = 25_000, signal } = {}) => {
    const existing = await current({ signal });
    if (existing || !start || !launch) return existing;
    try {
      launch();
    } catch {
      return null;
    }
    const until = Date.now() + waitMs;
    while (Date.now() < until) {
      await sleep(400);
      const session = await current({ signal });
      if (session) return session;
    }
    return null;
  };

  return {
    current,
    ensure,
    /** options: ensure의 { start, waitMs }와 답을 기다릴 시간 timeout (ms) */
    call: async (method, params, options = {}) => {
      const session = await ensure(options);
      if (!session) throw new BridgeError("wedocs를 켜지 못했어요.", "UNREACHABLE");
      return callApp(session, method, params, options);
    },
  };
};
