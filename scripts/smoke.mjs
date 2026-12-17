// 빌드한 화면과 실제 Electron 프로세스로 앱을 점검한다 (npm run smoke, 설치판은 npm run smoke -- --packaged).
// 문서 열기 → 타자 → AI 연결(MCP)로 고치기 → 저장 → 다시 읽기 (scripts/smoke.cjs)
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const root = fileURLToPath(new URL("../", import.meta.url));
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "wedocs-smoke-"));
const packaged = process.argv.includes("--packaged");
const packageDir = path.resolve(process.argv.find((arg) => arg.startsWith("--package-dir="))?.slice(14) || path.join(root, "release/win-unpacked"));
const env = {
  ...process.env,
  WEDOCS_SMOKE_ROOT: temp,
  WEDOCS_SMOKE_APP: packaged ? path.join(packageDir, "resources/app.asar") : root,
};
delete env.ELECTRON_RUN_AS_NODE;
delete env.WEDOCS_DEV_URL;
const child = spawn(require("electron"), [path.join(root, "scripts/smoke.cjs")], { env, stdio: "inherit", windowsHide: true });
const watchdog = setTimeout(() => {
  console.error("Electron smoke exceeded 5 minutes.");
  child.kill();
}, 300_000);
const result = await new Promise((resolve) => {
  child.on("error", (error) => {
    console.error(error);
    resolve(1);
  });
  child.on("exit", (code) => resolve(code ?? 1));
});
clearTimeout(watchdog);
await new Promise((resolve) => setTimeout(resolve, 500));
fs.rmSync(temp, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
process.exitCode = result;
