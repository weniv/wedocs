import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { FORMATS } from "../desktop/formats.js";
import * as hwpx from "../desktop/hwpx/ops.js";
import * as docx from "../desktop/docx/ops.js";
import { findTextRanges } from "../desktop/common/textSearch.js";

const sha = value => createHash("sha256").update(value).digest("hex");
const { capOutput } = createRequire(import.meta.url)("../desktop/mcp/server.cjs");
const before = `HEAD😀${"가".repeat(29)}`, after = `${"나".repeat(29)}😀TAIL`, original = `${before}AbC${after}`, replacement = "새값👩‍💻e\u0301";
const make = (format, text) => { const doc = FORMATS[format].createBlank(); FORMATS[format].fillBlank(doc, text); return doc; };

for (const format of ["hwpx", "docx"]) {
  test(`${format}: 검색·치환의 30자 문맥만 안쪽으로 줄이고 원문 일치·수정 위치는 유지한다`, () => {
    const doc = make(format, original), api = format === "hwpx" ? hwpx : docx;
    assert.equal(original.isWellFormed(), true); assert.equal(doc.text(), original);
    const ranges = findTextRanges(original, "abc"); assert.deepEqual(ranges, [{ at: before.length, end: before.length + 3 }]);
    const [found] = api.findText(doc, "abc");
    assert.equal(found.match, "AbC"); assert.equal(found.before, "가".repeat(29)); assert.equal(found.after, "나".repeat(29));
    const read = FORMATS[format].runCommand(doc, "find_text", { query: "abc" }).text;
    assert.equal(read, `[1] …${"가".repeat(29)}【AbC】${"나".repeat(29)}…`); assert.equal(read.isWellFormed(), true);
    const changed = FORMATS[format].runCommand(doc, "replace_text", { find: "abc", replace: replacement }).text;
    assert.equal(changed, `1곳을 바꿨어요 (블록 1).\n바뀐 글:\n- 블록 1: …${"가".repeat(29)}${replacement}${"나".repeat(29)}…`);
    assert.equal(changed.isWellFormed(), true); assert.equal(doc.text(), `${before}${replacement}${after}`);
    assert.equal(FORMATS[format].load(doc.toBytes()).text(), `${before}${replacement}${after}`);
    const deleted = FORMATS[format].runCommand(doc, "replace_text", { find: replacement, replace: "" }).text;
    assert.equal(deleted.isWellFormed(), true); assert.equal(doc.text(), `${before}${after}`);
  });

  test(`${format}: 짧은 검색·치환 출력의 한글·emoji·결합문자와 문맥을 그대로 유지한다`, () => {
    const doc = make(format, "앞😀AbCe\u0301뒤");
    assert.equal(FORMATS[format].runCommand(doc, "find_text", { query: "abc" }).text, "[1] …앞😀【AbC】e\u0301뒤…");
    assert.equal(FORMATS[format].runCommand(doc, "replace_text", { find: "abc", replace: "수정😀" }).text, "1곳을 바꿨어요 (블록 1).\n바뀐 글:\n- 블록 1: 앞😀수정😀e\u0301뒤");
    assert.equal(doc.text(), "앞😀수정😀e\u0301뒤");
  });
}

test("MCP capOutput: 24k hard cut을 안쪽으로 줄이며 짧은 결과·줄 경계·전체 길이 안내를 유지한다", () => {
  const crossing = `${"가".repeat(23999)}😀TAIL`, capped = capOutput(crossing, "find_text");
  assert.equal(capped.isWellFormed(), true); assert.equal(capped.split("\n")[0], "가".repeat(23999));
  assert.match(capped, /전체 24,005자/); assert.match(capped, /query를 더 길게/);
  const complete = `${"가".repeat(23998)}😀TAIL`;
  assert.equal(capOutput(complete).split("\n")[0], complete.slice(0, 24000));
  const lines = `${"앞".repeat(13000)}😀\n${"뒤".repeat(12000)}`;
  assert.equal(capOutput(lines).split("\n")[0], `${"앞".repeat(13000)}😀`);
  const short = "짧은 한글😀e\u0301"; assert.equal(capOutput(short), short);
  const ascii = "x".repeat(25000); assert.equal(capOutput(ascii).split("\n")[0].length, 24000);
});

const stdio = async (t, modern, root) => {
  const server = fileURLToPath(new URL("../desktop/mcp/server.cjs", import.meta.url));
  const child = spawn(process.execPath, [server, "--no-live", "--user-data", root], { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
  const pending = new Map(), lines = readline.createInterface({ input: child.stdout }); let serial = 0, invalidStdout = false;
  child.stderr.resume();
  const exited = new Promise(resolve => child.once("close", code => { for (const value of pending.values()) { clearTimeout(value.timer); value.reject(new Error(`Unicode stdio exited ${code}`)); } pending.clear(); lines.close(); resolve(code); }));
  lines.on("line", line => {
    let message; try { message = JSON.parse(line); } catch { invalidStdout = true; return; }
    const value = pending.get(message.id); if (value) { clearTimeout(value.timer); pending.delete(message.id); value.resolve(message); }
  });
  t.after(async () => { child.stdin.end(); let timer; const code = await Promise.race([exited, new Promise(resolve => { timer = setTimeout(() => { child.kill(); resolve(-1); }, 5000); })]).finally(() => clearTimeout(timer)); assert.equal(code, 0); assert.equal(pending.size, 0); assert.equal(invalidStdout, false); });
  const call = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++serial, timer = setTimeout(() => { pending.delete(id); reject(new Error(`Unicode stdio timeout: ${method}`)); }, 10000);
    pending.set(id, { resolve, reject, timer });
    if (modern) params = { ...params, _meta: { "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientCapabilities": {}, "io.modelcontextprotocol/clientInfo": { name: "unicode-output-test", version: "1" } } };
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
  });
  assert.equal((await call(modern ? "server/discover" : "initialize", modern ? {} : { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "unicode-output-test", version: "1" } })).error, undefined);
  return async (name, args) => {
    const response = await call("tools/call", { name, arguments: args }); assert.equal(response.error, undefined);
    if (modern) assert.equal(response.result.resultType, "complete");
    assert.equal(!!response.result.isError, false); return response.result.content[0].text;
  };
};

for (const format of ["hwpx", "docx"]) for (const modern of [false, true]) test(`${format} ${modern ? "modern" : "legacy"} 실제 stdio: 검색·치환·24k 상한의 출력만 Unicode 경계를 지킨다`, { timeout: 20000 }, async t => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "wenote-unicode-output-")));
  t.after(() => { assert.equal(path.dirname(root), fs.realpathSync(os.tmpdir())); fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); });
  fs.writeFileSync(path.join(root, "settings.json"), JSON.stringify({ aiFolders: [root] }));
  const file = path.join(root, `context.${format}`), bytes = make(format, original).toBytes(), sourceHash = sha(bytes);
  fs.writeFileSync(file, bytes);
  const queryPrefix = "[1] …【", query = `${"가".repeat(23999 - queryPrefix.length)}😀${"나".repeat(1000)}`;
  const giant = path.join(root, `cap.${format}`), giantBytes = make(format, query).toBytes(), giantHash = sha(giantBytes);
  fs.writeFileSync(giant, giantBytes); assert.equal(query.isWellFormed(), true);
  const tool = await stdio(t, modern, root);
  const found = await tool("find_text", { path: file, query: "abc" });
  const edited = await tool("replace_text", { path: file, find: "abc", replace: replacement });
  const capped = await tool("find_text", { path: giant, query });
  assert.equal(sha(fs.readFileSync(file)), sourceHash); assert.equal(sha(fs.readFileSync(giant)), giantHash);
  const copy = path.join(root, `context (AI 수정).${format}`);
  assert.equal(FORMATS[format].load(fs.readFileSync(copy)).text(), `${before}${replacement}${after}`);
  const problems = Object.entries({ find_text: found, replace_text: edited, cap: capped }).filter(([, text]) => !text.isWellFormed()).map(([operation, text]) => ({ operation, chars: text.length }));
  assert.deepEqual(problems, [], "정상 원문에서 출력 경계만 깨지면 안 된다");
  assert.equal(found, `[1] …${"가".repeat(29)}【AbC】${"나".repeat(29)}…`);
  assert.ok(edited.includes(`…${"가".repeat(29)}${replacement}${"나".repeat(29)}…`));
  assert.equal(capped.split("\n")[0], `${queryPrefix}${"가".repeat(23999 - queryPrefix.length)}`);
  assert.match(capped, /결과가 길어 앞부분만/);
});
