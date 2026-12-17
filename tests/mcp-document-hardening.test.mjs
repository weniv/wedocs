import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { parseXml, serializeXml, findAll } from "../desktop/common/xml.js";
import { sampleDocument } from "./helpers.mjs";
import { HwpxDocument } from "../desktop/hwpx/package.js";
import { runCommand as runHwpx } from "../desktop/hwpx/commands.js";
import { listFields as hwpxFields } from "../desktop/hwpx/ops.js";
import { DocxDocument } from "../desktop/docx/package.js";
import { runCommand as runDocx } from "../desktop/docx/commands.js";
import { listFields as docxFields } from "../desktop/docx/ops.js";
import { createDocTools } from "../desktop/mcp/docTools.mjs";
import { begin, end, text, field, withHwpxFields, control, withDocxFields } from "./helpers/document-fields.mjs";

const { startBridge } = createRequire(import.meta.url)("../desktop/main/aiBridge.cjs");

const hwpxXml = (doc) => doc.sections.map((section) => serializeXml(section.xml)).join("\n");
const docxXml = (doc) => serializeXml({ root: doc.body });

test("HWPX fill_fields: 메모·자동 필드·하이퍼링크·편집 금지 필드는 목록에 남기고 쓰기는 거절한다", () => {
  for (const options of [{ type: "MEMO" }, { type: "DATE" }, { type: "HYPERLINK" }, { type: "PAGE_NUM" }, { type: "CLICK_HERE", editable: "0" }]) {
    const doc = withHwpxFields(field(1, options));
    const before = hwpxXml(doc);
    assert.equal(hwpxFields(doc).length, 1);
    const list = runHwpx(doc, "list_fields", {}).text;
    assert.match(list, /읽기 전용|입력 불가/);
    assert.throws(() => runHwpx(doc, "fill_fields", { values: { "#1": "덮어쓰면 안 됨" } }), /읽기 전용|입력.*불가|입력.*없어요/);
    assert.equal(hwpxXml(doc), before, options.type);
  }
});

test("HWPX fill_fields: 뒤 요청의 필드 범위가 비정상이면 앞 필드도 바꾸지 않는다", () => {
  const doc = withHwpxFields(field(1), `${begin(2)}${text("끝이 없는 필드")}`);
  const before = hwpxXml(doc);
  assert.throws(() => runHwpx(doc, "fill_fields", { values: { "#1": "첫 수정", "#2": "거절" } }), /끝|범위/);
  assert.equal(hwpxXml(doc), before);
});

test("HWPX fill_fields: 없는 필드·중복 이름·겹치는 요청은 일괄 수정 전에 거절한다", () => {
  for (const [doc, values] of [
    [withHwpxFields(field(1)), { "#1": "첫 수정", 없는이름: "없음" }],
    [withHwpxFields(field(1, { name: "중복" }), field(2, { name: "중복" })), { 중복: "어느 칸인지 불분명" }],
    [withHwpxFields(field(1)), { "#1": "첫 수정", 필드1: "같은 칸을 또 수정" }],
  ]) {
    const before = hwpxXml(doc);
    assert.throws(() => runHwpx(doc, "fill_fields", { values }), /찾지 못|여러|중복|같은/);
    assert.equal(hwpxXml(doc), before);
  }
});

test("HWPX fill_fields: 입력 범위 안의 메모·그림·중첩 필드를 지우지 않는다", () => {
  for (const inner of [field(2, { type: "MEMO" }), field(2), '<hp:pic id="77"/>']) {
    const doc = withHwpxFields(`${begin(1)}${text("앞")}${inner}${text("뒤")}${end(1)}`);
    const before = hwpxXml(doc);
    assert.throws(() => runHwpx(doc, "fill_fields", { values: { "#1": "전체를 대체" } }), /중첩|개체|포함/);
    assert.equal(hwpxXml(doc), before);
  }
});

test("HWPX list_fields: 묶음 도형 글상자의 필드도 빠짐없이 표시하고 입력 잠금은 하위 범위에 적용한다", () => {
  const boxed = `<hp:container><hp:rect><hp:drawText><hp:subList><hp:p id="77" paraPrIDRef="0" styleIDRef="0"><hp:run charPrIDRef="0">${field(2, { type: "MEMO" })}${field(3)}</hp:run></hp:p></hp:subList></hp:drawText></hp:rect></hp:container>`;
  const doc = withHwpxFields(`${field(1)}${boxed}`);
  assert.deepEqual(hwpxFields(doc).map((item) => item.type), ["CLICK_HERE", "MEMO", "CLICK_HERE"]);
  assert.match(runHwpx(doc, "list_fields", {}).text, /글상자1[\s\S]*MEMO[\s\S]*읽기 전용/);
  runHwpx(doc, "fill_fields", { values: { "#3": "글상자 입력" } });
  assert.deepEqual(hwpxFields(HwpxDocument.load(doc.toBytes())).map((item) => item.text), ["원래1", "원래2", "글상자 입력"]);
  for (const locked of [
    withHwpxFields(`${begin(1, { editable: "0" })}${field(2)}${end(1)}`),
    withHwpxFields(begin(1, { editable: "0" }), field(2), end(1)),
    withHwpxFields(`${begin(1, { editable: "0" })}${boxed}${end(1)}`),
  ]) {
    const before = hwpxXml(locked);
    assert.equal(hwpxFields(locked).at(-1).readOnly, true);
    assert.throws(() => runHwpx(locked, "fill_fields", { values: { [`#${hwpxFields(locked).length}`]: "잠금 무시 금지" } }), /읽기 전용/);
    assert.equal(hwpxXml(locked), before);
  }
});

test("HWPX fill_fields: 같은 문단의 정상 칸 여러 개와 한글·이모지·줄바꿈을 저장하고 다시 읽는다", () => {
  const doc = withHwpxFields(`${text("앞 ")}${field(1, { direction: "신청인 이름" })}${text(" 사이 ")}${field(2, { name: "주소" })}${text(" 뒤")}`);
  const beforeBegins = findAll(doc.sections[0].xml.root, "hp:fieldBegin").map((item) => JSON.stringify(item));
  const result = runHwpx(doc, "fill_fields", { values: { "신청인 이름": "홍길동😀\n둘째 줄", 주소: "서울\t제주" } });
  assert.match(result.text, /2개/);
  const again = HwpxDocument.load(doc.toBytes());
  assert.deepEqual(hwpxFields(again).map((item) => item.text), ["홍길동😀\n둘째 줄", "서울\t제주"]);
  assert.deepEqual(findAll(again.sections[0].xml.root, "hp:fieldBegin").map((item) => JSON.stringify(item)), beforeBegins);
  assert.equal(findAll(again.sections[0].xml.root, "hp:fieldEnd").length, 2);
  assert.match(again.text(), /앞 .* 사이 .* 뒤/s);
});

test("DOCX fill_fields: 잠긴 콘텐츠·체크 상자·중첩 컨트롤은 일괄 입력으로 훼손하지 않는다", () => {
  for (const second of [control(2, { lock: "contentLocked" }), control(2, { lock: "sdtContentLocked" }), control(2, { type: "checkbox" }), control(2, { content: control(3), nested: true })]) {
    const doc = withDocxFields(`${control(1)}${second}`);
    const before = docxXml(doc);
    assert.throws(() => runDocx(doc, "fill_fields", { values: { "#1": "첫 수정", "#2": "거절" } }), /읽기 전용|잠|지원|중첩|포함/);
    assert.equal(docxXml(doc), before);
  }
});

test("DOCX fill_fields: 없는 필드와 중복 이름을 먼저 검사하고 sdtLocked의 내용은 정상 입력한다", () => {
  for (const [doc, values] of [
    [withDocxFields(control(1)), { "#1": "첫 수정", 없는이름: "없음" }],
    [withDocxFields(`${control(1, { name: "중복" })}${control(2, { name: "중복" })}`), { 중복: "불명확" }],
  ]) {
    const before = docxXml(doc);
    assert.throws(() => runDocx(doc, "fill_fields", { values }), /찾지 못|여러|중복/);
    assert.equal(docxXml(doc), before);
  }
  const editable = withDocxFields(control(1, { lock: "sdtLocked" }));
  runDocx(editable, "fill_fields", { values: { "#1": "바꾼 내용😀" } });
  assert.equal(docxFields(DocxDocument.load(editable.toBytes()))[0].text, "바꾼 내용😀");
});

test("HWPX 하이퍼링크: 입력 도구 거절 뒤 표시 글을 바꾸어도 링크 명령과 메타데이터를 유지한다", () => {
  const doc = withHwpxFields(field(1, { type: "HYPERLINK" }, "기존 링크"), field(2));
  const metadata = findAll(doc.sections[0].xml.root, "hp:parameters")[0];
  metadata.children.push(parseXml('<hp:stringParam name="Command">https://example.test/?a=1&amp;b=2</hp:stringParam>').root);
  metadata.attrs.cnt = "2";
  const before = serializeXml({ root: findAll(doc.sections[0].xml.root, "hp:fieldBegin")[0] });
  assert.throws(() => runHwpx(doc, "fill_fields", { values: { "#1": "거절" } }), /읽기 전용/);
  runHwpx(doc, "replace_text", { find: "기존 링크", replace: "새 링크" });
  const again = HwpxDocument.load(doc.toBytes());
  assert.equal(hwpxFields(again)[0].text, "새 링크");
  assert.equal(serializeXml({ root: findAll(again.sections[0].xml.root, "hp:fieldBegin")[0] }), before);
});

test("DOCX: 잠긴 상위 컨트롤·연결된 데이터·하이퍼링크·그림과 날짜 상태를 보존한다", () => {
  const parent = withDocxFields(control(1, { lock: "contentLocked", content: control(2), nested: true }));
  assert.equal(docxFields(parent)[1].readOnly, true);
  const beforeParent = docxXml(parent);
  assert.throws(() => runDocx(parent, "fill_fields", { values: { "#2": "거절" } }), /읽기 전용/);
  assert.equal(docxXml(parent), beforeParent);
  for (const options of [
    { content: '<w:hyperlink r:id="rId77"><w:r><w:t>링크</w:t></w:r></w:hyperlink>', nested: true },
    { content: '<w:r><w:drawing><wp:inline/></w:drawing></w:r>', nested: true },
    { type: "date" },
    { type: "picture" },
  ]) {
    const doc = withDocxFields(control(1, options));
    const before = docxXml(doc);
    assert.throws(() => runDocx(doc, "fill_fields", { values: { "#1": "거절" } }), /읽기 전용|포함/);
    assert.equal(docxXml(doc), before);
  }
});

test("MCP 사본: 앱이 나중에 켜져도 사본의 앞 수정을 이어서 편집·저장·실행 취소한다", { timeout: 15000 }, async () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kodocs-mcp-document-transition-")));
  const file = path.join(root, "양식.hwpx"), copy = path.join(root, "양식 (AI 수정).hwpx");
  const original = sampleDocument("원래 내용").toBytes();
  fs.writeFileSync(file, original);
  fs.writeFileSync(path.join(root, "settings.json"), JSON.stringify({ aiFolders: [root] }));
  const client = createDocTools({ userDataDir: root });
  let bridge;
  const calls = [], tabs = new Map();
  try {
    await client.tools.replace_text({ path: file, find: "원래 내용", replace: "첫 수정" });
    const originalReading = await client.tools.read_document({ path: file });
    tabs.set(1, { path: file, doc: HwpxDocument.load(original) });
    bridge = startBridge({ userDataDir: root, version: "test", handlers: {
      ping: async () => ({}),
      list: async () => [...tabs.entries()].map(([tab, value]) => ({ tab, path: value.path, title: path.basename(value.path), format: "hwpx", active: tab === 2 })),
      open: async ({ path: opened }) => { calls.push({ method: "open", path: opened }); tabs.set(2, { path: opened, doc: HwpxDocument.load(fs.readFileSync(opened)) }); return { tab: 2, title: path.basename(opened) }; },
      apply: async ({ tab, command, args }) => { calls.push({ method: "apply", tab }); return { ...runHwpx(tabs.get(tab).doc, command, args), title: path.basename(tabs.get(tab).path) }; },
      save: async ({ tab, path: as }) => { calls.push({ method: "save", tab }); const target = tabs.get(tab); target.path = as || target.path; fs.writeFileSync(target.path, target.doc.toBytes()); return { path: target.path }; },
      undo: async ({ tab }) => { calls.push({ method: "undo", tab }); return { count: 1 }; },
    } });
    for (let i = 0; i < 100 && !fs.existsSync(path.join(root, "ai-session.json")); i += 1) await new Promise((resolve) => setTimeout(resolve, 10));
    const result = await client.tools.replace_text({ path: file, find: "첫 수정", replace: "앱에서 이은 수정" });
    assert.match(originalReading, /원래 내용[\s\S]*사본[\s\S]*양식 \(AI 수정\)/);
    assert.match(result, /바로 고쳤어요/);
    assert.equal(calls.find((call) => call.method === "open").path, copy);
    assert.match(tabs.get(2).doc.text(), /앱에서 이은 수정/);
    await client.tools.save_document({ path: file, save_as: "이어 저장.hwpx" });
    await client.tools.replace_text({ path: file, find: "앱에서 이은 수정", replace: "다른 이름으로 저장 뒤 수정" });
    await client.tools.save_document({ path: file });
    await client.tools.undo_last_edit({ path: file });
    assert.deepEqual(calls.filter((call) => ["save", "undo"].includes(call.method)).map((call) => call.tab), [2, 2, 2]);
    assert.match(HwpxDocument.load(fs.readFileSync(copy)).text(), /첫 수정/);
    assert.match(HwpxDocument.load(fs.readFileSync(path.join(root, "이어 저장.hwpx"))).text(), /다른 이름으로 저장 뒤 수정/);
    assert.deepEqual(fs.readFileSync(file), Buffer.from(original));
  } finally { bridge?.stop(); fs.rmSync(root, { recursive: true, force: true }); }
});

test("MCP 사본: 앞서 만든 사본이 삭제되면 원본에서 조용히 다시 시작하지 않는다", async () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kodocs-mcp-document-missing-copy-")));
  const file = path.join(root, "양식.hwpx"), copy = path.join(root, "양식 (AI 수정).hwpx");
  const original = sampleDocument("원래 내용").toBytes();
  fs.writeFileSync(file, original);
  fs.writeFileSync(path.join(root, "settings.json"), JSON.stringify({ aiFolders: [root] }));
  const client = createDocTools({ userDataDir: root, live: false });
  try {
    await client.tools.replace_text({ path: file, find: "원래 내용", replace: "첫 수정" });
    fs.unlinkSync(copy);
    await assert.rejects(client.tools.replace_text({ path: file, find: "원래 내용", replace: "이전 편집을 잃은 수정" }), /사본.*없|파일이 없/);
    assert.equal(fs.existsSync(copy), false);
    assert.deepEqual(fs.readFileSync(file), Buffer.from(original));
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("fill_fields: 잘못된 값은 먼저 거절하고 길이·특수문자가 다른 인접 칸을 독립적으로 채운다", () => {
  for (const format of ["hwpx", "docx"]) {
    const make = () => format === "hwpx" ? withHwpxFields(field(1), field(2)) : withDocxFields(`${control(1)}${control(2)}`);
    const run = format === "hwpx" ? runHwpx : runDocx;
    const xml = format === "hwpx" ? hwpxXml : docxXml;
    for (const values of [[], { "#1": "첫 수정", "#2": {} }, { "#1": "첫 수정", "#2": 3 }, { "": "빈 식별자" }]) {
      const doc = make(), before = xml(doc);
      assert.throws(() => run(doc, "fill_fields", { values }), /values|글자열|찾지 못/);
      assert.equal(xml(doc), before);
    }
    const contents = ["", "가😀", "<>&\"", "첫 줄\n둘째\t칸"];
    for (const a of contents) for (const b of contents) {
      const doc = format === "hwpx" ? withHwpxFields(`${text("앞 ")}${field(1)}${text(" 사이 ")}${field(2)}${text(" 뒤")}`) : withDocxFields(`${control(1)}${control(2)}`);
      run(doc, "fill_fields", { values: { "#2": b, "#1": a } });
      const again = format === "hwpx" ? HwpxDocument.load(doc.toBytes()) : DocxDocument.load(doc.toBytes());
      assert.deepEqual((format === "hwpx" ? hwpxFields : docxFields)(again).map((item) => item.text), [a, b]);
      if (format === "hwpx") assert.equal(again.text().replace(/양식 본문\n?/, "").trim(), `앞 ${a} 사이 ${b} 뒤`.trim());
    }
  }
});

test("MCP 설정: 상대경로·빈 문자열·NUL 값은 문서 폴더 권한으로 사용하지 않는다", async () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kodocs-mcp-document-settings-")));
  const file = path.join(root, "양식.hwpx");
  fs.writeFileSync(file, sampleDocument("권한 없는 문서").toBytes());
  const relative = path.relative(process.cwd(), root); // CI처럼 드라이브가 다르면 상대경로가 아니라 절대경로가 나온다
  const invalid = ["", " ", ".", path.isAbsolute(relative) ? "kodocs-relative-folder" : relative, root + "\0", null, {}, 7];
  const client = createDocTools({ userDataDir: root, live: false });
  try {
    fs.writeFileSync(path.join(root, "settings.json"), JSON.stringify({ aiFolders: invalid }));
    assert.match(await client.tools.list_documents(), /폴더가 아직 없어요/);
    await assert.rejects(client.tools.read_document({ path: file }), /폴더 밖/);
    await assert.rejects(client.tools.create_document({ title: "허락 안 된 생성", path: path.join(root, "새 양식.hwpx") }), /폴더 안에만/);
    fs.writeFileSync(path.join(root, "settings.json"), JSON.stringify({ aiFolders: [...invalid, root] }));
    assert.match(await client.tools.read_document({ path: file }), /권한 없는 문서/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("실제 MCP stdio: 읽기 전용 필드가 섞인 요청은 사본을 만들지 않고 정상 일괄 입력만 저장한다", { timeout: 20000 }, async () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kodocs-mcp-document-")));
  const file = path.join(root, "양식.hwpx");
  const original = withHwpxFields(field(1), field(2, { type: "MEMO" }), field(3)).toBytes();
  fs.writeFileSync(file, original);
  fs.writeFileSync(path.join(root, "settings.json"), JSON.stringify({ aiFolders: [root] }));
  let child, lines;
  const waiting = new Map();
  try {
    child = spawn(process.execPath, [fileURLToPath(new URL("../desktop/mcp/server.cjs", import.meta.url)), "--user-data", root, "--no-live"], { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
    child.stderr.resume();
    lines = readline.createInterface({ input: child.stdout });
    lines.on("line", (line) => {
      const message = JSON.parse(line);
      const request = waiting.get(message.id);
      if (request) { waiting.delete(message.id); clearTimeout(request.timer); request.resolve(message); }
    });
    let next = 0;
    const call = (method, params) => new Promise((resolve, reject) => {
      const id = ++next;
      const timer = setTimeout(() => { waiting.delete(id); reject(new Error(`MCP request ${id} timed out`)); }, 5000);
      waiting.set(id, { resolve, reject, timer });
      child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
    });
    await call("initialize", { protocolVersion: "2025-06-18" });
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");
    const invoke = (name, args) => call("tools/call", { name, arguments: { path: file, ...args } });
    const list = await invoke("list_fields", {});
    assert.match(list.result.content[0].text, /#2[\s\S]*MEMO[\s\S]*(?:읽기 전용|입력 불가)/);
    const rejected = await invoke("fill_fields", { values: { "#1": "바뀌면 안 됨", "#2": "메모 훼손" } });
    assert.equal(rejected.result.isError, true);
    assert.equal(fs.readdirSync(root).some((name) => name.includes("AI 수정")), false);
    assert.deepEqual(fs.readFileSync(file), Buffer.from(original));
    const accepted = await invoke("fill_fields", { values: { "#1": "첫 칸😀", "#3": "셋째 칸" } });
    assert.equal(accepted.result.isError, undefined, accepted.result.content[0].text);
    assert.match(accepted.result.content[0].text, /누름틀 2개/);
    const output = path.join(root, "양식 (AI 수정).hwpx");
    assert.deepEqual(hwpxFields(HwpxDocument.load(fs.readFileSync(output))).map((item) => item.text), ["첫 칸😀", "원래2", "셋째 칸"]);
    assert.deepEqual(fs.readFileSync(file), Buffer.from(original));
    const exited = new Promise((resolve) => child.once("exit", resolve));
    child.stdin.end();
    assert.equal(await exited, 0);
  } finally {
    for (const request of waiting.values()) { clearTimeout(request.timer); request.reject(new Error("MCP test stopped")); }
    lines?.close();
    if (child && child.exitCode === null) { const exited = new Promise((resolve) => child.once("exit", resolve)); child.kill(); await exited; }
    fs.rmSync(root, { recursive: true, force: true });
  }
});
