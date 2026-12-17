// 개발용 점검: 한컴오피스 한글로 HWPX를 열어 본다 (Windows, 한글이 설치된 컴퓨터에서만).
//   node scripts/hancom-check.mjs a.hwpx [b.hwpx …] [--pdf]
// --pdf를 주면 파일 옆에 한글이 찍은 PDF(이름.hancom.pdf)를 남긴다 (화면과 견주기용).
import { execFile } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const script = path.join(path.dirname(fileURLToPath(import.meta.url)), "hancom-check.ps1");

/** @returns {Promise<{ ok: boolean, pages?: number, text?: string, error?: string }>} */
export const hancomCheck = (file, { pdf = "" } = {}) =>
  new Promise((resolve) => {
    const args = ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", script, "-Path", path.resolve(file), ...(pdf ? ["-Pdf", path.resolve(pdf)] : [])];
    execFile("powershell.exe", args, { timeout: 90_000, windowsHide: true, encoding: "utf8" }, (error, stdout) => {
      const line = String(stdout || "").trim().split(/\r?\n/).pop() || "";
      try {
        resolve(JSON.parse(line));
      } catch {
        resolve({ ok: false, error: error?.killed ? "timeout (한글이 물어보는 창을 띄웠을 수 있어요)" : error?.message || line || "no output" });
      }
    });
  });

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const files = process.argv.slice(2).filter((arg) => !arg.startsWith("--"));
  const withPdf = process.argv.includes("--pdf");
  for (const file of files) {
    const result = await hancomCheck(file, { pdf: withPdf ? file.replace(/\.hwpx$/i, "") + ".hancom.pdf" : "" });
    console.log(`${path.basename(file)}: ${result.ok ? `열림, ${result.pages}쪽` : `실패 — ${result.error}`}${result.text ? ` | ${result.text.slice(0, 80).replace(/\s+/g, " ")}` : ""}`);
    if (!result.ok) process.exitCode = 1;
  }
}
