// 같은 Electron 세션에서 MCP 연결·편집·취소·종료를 장시간 반복한다. 기본 최소 20분·100회.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url), root = fileURLToPath(new URL("../", import.meta.url));
const option = (name, fallback) => process.argv.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;
const options = { minCycles: Number(option("cycles", 100)), minutes: Number(option("minutes", 20)), maxMinutes: Number(option("max-minutes", 40)), historyEvery: Number(option("history-every", 25)), modern: process.argv.includes("--modern") };
if (!Number.isSafeInteger(options.minCycles) || options.minCycles < 1 || !Number.isFinite(options.minutes) || options.minutes < 0
  || !Number.isFinite(options.maxMinutes) || options.maxMinutes <= options.minutes || !Number.isSafeInteger(options.historyEvery) || options.historyEvery < 1) throw new Error("검사 횟수·시간 옵션을 확인해 주세요.");
const packageDir = option("package-dir", "");
const appDir = path.resolve(option("app", packageDir ? path.join(packageDir, "resources/app.asar") : root));
const mcpRuntime = packageDir ? path.resolve(packageDir, "wedocs.exe") : require("electron");
if (!fs.existsSync(mcpRuntime)) throw new Error("MCP 실행 파일을 확인해 주세요.");
const temporary = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "wenote-mcp-soak-")));
const report = path.resolve(option("report", "scratch/mcp-soak-check.json"));
fs.mkdirSync(path.dirname(report), { recursive: true });
const env = { ...process.env, WENOTE_MCP_SOAK_ROOT: temporary, WENOTE_MCP_SOAK_APP: appDir, WENOTE_MCP_SOAK_REPORT: report, WENOTE_MCP_SOAK_OPTIONS: JSON.stringify(options), WENOTE_MCP_SOAK_MCP_RUNTIME: mcpRuntime, WENOTE_MCP_SOAK_PACKAGED_RUNTIME: packageDir ? "1" : "0" };
delete env.ELECTRON_RUN_AS_NODE; delete env.WEDOCS_DEV_URL;
const child = spawn(require("electron"), [path.join(root, "scripts/mcp-soak-check.cjs")], { env, windowsHide: true, stdio: "inherit" });
const watchdog = setTimeout(() => { console.error("MCP soak watchdog exceeded."); child.kill(); }, (options.maxMinutes + 2) * 60_000);
try { process.exitCode = await new Promise((resolve) => { child.once("error", (error) => { console.error(error); resolve(1); }); child.once("exit", (code) => resolve(code ?? 1)); }); }
finally { clearTimeout(watchdog); await new Promise((resolve) => setTimeout(resolve, 300)); fs.rmSync(temporary, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
