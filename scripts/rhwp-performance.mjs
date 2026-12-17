// 로컬 문서의 시간·메모리를 잰다. 원본은 읽기만 하고, 글·그림·파일 이름은 출력하지 않는다.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";

const root = fileURLToPath(new URL("../", import.meta.url));
const source = path.resolve(process.argv.find((arg) => arg.startsWith("--file="))?.slice(7) || path.join(root, "claude/요구사항/261009/3.hwpx"));
const edits = Number(process.argv.find((arg) => arg.startsWith("--edits="))?.slice(8) || 0);
if (!Number.isSafeInteger(edits) || edits < 0 || edits > 20) throw new Error("--edits는 0~20 사이 정수로 주세요.");
const recover = process.argv.includes("--recover");
if (recover && !edits) throw new Error("--recover에는 --edits=1 이상을 함께 주세요.");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "kodocs-rhwp-perf-"));
const copy = path.join(temp, "performance.hwpx");
const fingerprint = async (file) => {
  const hash = createHash("sha256");
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
};
try {
  const originalHash = await fingerprint(source);
  fs.copyFileSync(source, copy);
  const env = { ...process.env, WENOTE_RHWP_PERF_ROOT: temp, WENOTE_RHWP_PERF_APP: root, WENOTE_RHWP_PERF_EDITS: String(edits), WENOTE_RHWP_PERF_RECOVER: recover ? "1" : "0" };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.WEDOCS_DEV_URL;
  const child = spawn(createRequire(import.meta.url)("electron"), [path.join(root, "scripts/rhwp-performance.cjs")], { env, windowsHide: true, stdio: ["ignore", "pipe", "ignore"] });
  let output = "";
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (text) => { output += text; });
  const watchdog = setTimeout(() => child.kill(), Math.max(300000, (edits + 2) * 90000));
  try { process.exitCode = await new Promise((resolve) => { child.on("error", () => resolve(1)); child.on("exit", (code) => resolve(code ?? 1)); }); }
  finally { clearTimeout(watchdog); }
  const metrics = JSON.parse(output);
  metrics.originalUnchanged = originalHash === await fingerprint(source);
  if (!metrics.originalUnchanged) process.exitCode = 1;
  fs.mkdirSync(path.join(root, "scratch"), { recursive: true });
  const report = process.argv.find((arg) => arg.startsWith("--report="))?.slice(9) || path.join(root, "scratch/rhwp-performance.json");
  fs.writeFileSync(report, JSON.stringify(metrics, null, 2) + "\n");
  console.log(JSON.stringify(metrics, null, 2));
} finally {
  if (path.dirname(path.resolve(temp)) !== path.resolve(os.tmpdir())) throw new Error("임시 측정 폴더를 확인하지 못했어요.");
  fs.rmSync(temp, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
}
