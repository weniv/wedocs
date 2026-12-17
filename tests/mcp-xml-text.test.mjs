// AI text must remain representable in XML 1.0 before any document is changed.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { FORMATS, OpError } from "../desktop/formats.js";
import { serializeXml } from "../desktop/common/xml.js";
import { unzipSync } from "fflate";
import { control, field, withDocxFields, withHwpxFields } from "./helpers/document-fields.mjs";

const invalid = [0, 8, 11, 12, 14, 31, 0xd800, 0xdfff, 0xfffe, 0xffff].map(code => `LEFT${String.fromCharCode(code)}RIGHT`);
const decodedInvalid = ["&#11;", "&#xB;", "&#xFFFE;"];
const valid = `한글\t다음\n줄\r끝 😀 ${String.fromCodePoint(0x10000, 0x1fffe, 0x10ffff)} \u007f\u0085\ufdd0`;
const make = (format, markdown = "BASE original") => { const doc = FORMATS[format].createBlank(); FORMATS[format].fillBlank(doc, markdown); return doc; };
const xml = (format, doc) => format === "hwpx" ? doc.sections.map(section => serializeXml(section.xml)).join("\n") : serializeXml(doc.document);
// ZIP 바이트에는 2초 단위 저장 시각이 들어가 경계를 넘으면 달라진다. 안의 파일 내용만 비교한다.
const entries = (doc) => Object.fromEntries(Object.entries(unzipSync(doc.toBytes({ touch: false }))).map(([name, bytes]) => [name, Buffer.from(bytes).toString("base64")]));
const rejected = (run, value) => assert.throws(run, error => error instanceof OpError && /XML/.test(error.message) && !error.message.includes(value), "Reject with a user-facing XML error without echoing document text.");

for (const format of ["hwpx", "docx"]) {
  test(`${format}: forbidden characters produced by Markdown entities are rejected before changing text, styles or tables`, () => {
    for (const value of decodedInvalid) for (const [command, args] of [
      ["set_paragraph_text", { block: 1, text: `**VALID FIRST** ${value}` }],
      ["insert_content", { after: 1, markdown: `**VALID FIRST**\n\n${value}` }],
      ["insert_table", { after: 1, rows: [["**VALID FIRST**", value]] }],
    ]) {
      const doc = make(format), before = entries(doc);
      rejected(() => FORMATS[format].runCommand(doc, command, args), value);
      assert.deepEqual(entries(doc), before);
    }
  });

  test(`${format}: entity spellings remain legal in code and plain field, replacement, cell and row inputs`, () => {
    const value = "&#xB;", doc = make(format);
    FORMATS[format].runCommand(doc, "set_paragraph_text", { block: 1, text: `\`${value}\`` });
    assert.ok(FORMATS[format].load(doc.toBytes()).text().includes(value));
    FORMATS[format].runCommand(doc, "insert_content", { after: 1, markdown: `\`\`\`text\n${value}\n\`\`\`` });
    FORMATS[format].runCommand(doc, "insert_table", { after: 1, rows: [["A", "B"], ["C", "D"]] });
    FORMATS[format].runCommand(doc, "set_table_cells", { table: 1, cells: [{ row: 2, col: 1, text: value }] });
    FORMATS[format].runCommand(doc, "insert_table_rows", { table: 1, after_row: 1, rows: [[value, "plain"]] });
    assert.ok(FORMATS[format].load(doc.toBytes()).text().includes(value));
    const plain = make(format); FORMATS[format].runCommand(plain, "replace_text", { find: "BASE", replace: value });
    assert.ok(FORMATS[format].load(plain.toBytes()).text().includes(value));
    const fields = format === "hwpx" ? withHwpxFields(field(1)) : withDocxFields(control(1));
    FORMATS[format].runCommand(fields, "fill_fields", { values: { "#1": value } });
    assert.ok(FORMATS[format].load(fields.toBytes()).text().includes(value));
  });

  test(`${format}: AI paragraph, replacement and insertion reject invalid XML characters before mutation`, () => {
    for (const value of invalid) for (const [command, args] of [
      ["set_paragraph_text", { block: 1, text: value }],
      ["replace_text", { find: "BASE", replace: value }],
      ["insert_content", { after: 1, markdown: value }],
    ]) {
      const doc = make(format), before = xml(format, doc);
      rejected(() => FORMATS[format].runCommand(doc, command, args), value);
      assert.equal(xml(format, doc), before);
    }
  });

  test(`${format}: a later invalid cell or row leaves the entire table unchanged`, () => {
    for (const value of invalid) for (const [command, args] of [
      ["set_table_cells", { table: 1, cells: [{ row: 1, col: 1, text: "VALID FIRST" }, { row: 1, col: 2, text: value }] }],
      ["insert_table_rows", { table: 1, after_row: 1, rows: [["VALID FIRST", value]] }],
      ["insert_table", { after: 1, rows: [["VALID FIRST", value]] }],
    ]) {
      const doc = make(format, "| A | B |\n| --- | --- |\n| C | D |"), before = xml(format, doc);
      rejected(() => FORMATS[format].runCommand(doc, command, args), value);
      assert.equal(xml(format, doc), before);
    }
  });

  test(`${format}: invalid text in the second field rejects the complete fill request`, () => {
    for (const value of invalid) {
      const doc = format === "hwpx" ? withHwpxFields(field(1), field(2)) : withDocxFields(`${control(1)}${control(2)}`);
      const before = xml(format, doc);
      rejected(() => FORMATS[format].runCommand(doc, "fill_fields", { values: { "#1": "VALID FIRST", "#2": value } }), value);
      assert.equal(xml(format, doc), before);
    }
  });

  test(`${format}: invalid XML attribute text cannot change font definitions`, () => {
    for (const value of invalid) {
      const doc = make(format), before = entries(doc);
      rejected(() => FORMATS[format].runCommand(doc, "format_text", { find: "BASE", font: value }), value);
      assert.deepEqual(entries(doc), before);
    }
  });

  test(`${format}: valid XML whitespace, supplementary Unicode and discouraged legal characters survive`, () => {
    const doc = make(format);
    FORMATS[format].runCommand(doc, "set_paragraph_text", { block: 1, text: valid, path: "/posix/non-xml-locator-\u000b.hwpx" });
    const again = FORMATS[format].load(doc.toBytes());
    assert.ok(again.text().includes(valid.replace(/\r\n?/g, "\n")));
    assert.equal(again.text().includes("\ufffd"), false);
  });
}

const setup = async (t, modern) => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "wenote-xml-text-")));
  const docs = path.join(root, "documents"), user = path.join(root, "user"); fs.mkdirSync(docs); fs.mkdirSync(user);
  fs.writeFileSync(path.join(user, "settings.json"), JSON.stringify({ aiFolders: [docs] }));
  const server = fileURLToPath(new URL("../desktop/mcp/server.cjs", import.meta.url));
  const child = spawn(process.execPath, [server, "--user-data", user, "--no-live"], { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
  const lines = readline.createInterface({ input: child.stdout }), pending = new Map(); let serial = 0, stderr = "";
  child.stderr.on("data", chunk => { stderr = `${stderr}${chunk}`.slice(-4000); });
  lines.on("line", line => { const message = JSON.parse(line), request = pending.get(message.id); if (request) { clearTimeout(request.timer); pending.delete(message.id); request.resolve(message); } });
  const exited = new Promise(resolve => child.once("close", code => { for (const request of pending.values()) { clearTimeout(request.timer); request.reject(new Error(`MCP exited ${code}: ${stderr}`)); } pending.clear(); resolve(code); }));
  t.after(async () => {
    const timer = setTimeout(() => child.kill(), 5000); child.stdin.end();
    try { assert.equal(await exited, 0); assert.equal(pending.size, 0); assert.equal(stderr, ""); }
    finally { clearTimeout(timer); lines.close(); assert.equal(path.dirname(root), fs.realpathSync(os.tmpdir())); fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); }
  });
  const call = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++serial, timer = setTimeout(() => { pending.delete(id); reject(new Error(`MCP timeout ${method}`)); }, 10_000); pending.set(id, { resolve, reject, timer });
    if (modern) params = { ...params, _meta: { "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientCapabilities": {}, "io.modelcontextprotocol/clientInfo": { name: "xml-text-test", version: "1" } } };
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
  });
  if (!modern) { await call("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "xml-text-test", version: "1" } }); child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`); }
  const tool = async (name, args, error = false) => {
    const response = await call("tools/call", { name, arguments: args }); assert.equal(response.error, undefined);
    assert.equal(!!response.result?.isError, error, response.result?.content?.[0]?.text);
    if (error) assert.match(response.result.content[0].text, /XML/);
    return response.result.content[0].text;
  };
  return { root, docs, tool };
};

for (const format of ["hwpx", "docx"]) for (const modern of [false, true]) test(`${format} ${modern ? "modern" : "legacy"} stdio: invalid XML text creates no file and cannot overwrite an existing AI copy`, async t => {
  const { docs, tool } = await setup(t, modern), source = path.join(docs, `source.${format}`), copy = path.join(docs, `source (AI 수정).${format}`);
  const bytes = Buffer.from(make(format).toBytes()); fs.writeFileSync(source, bytes);
  await tool("replace_text", { path: source, find: "BASE", replace: "VALID COPY" }); const copyBytes = fs.readFileSync(copy);
  const initialNames = fs.readdirSync(docs).sort();
  for (const value of decodedInvalid) {
    const target = path.join(docs, `created.${format}`);
    await tool("create_document", { path: target, title: "Synthetic", markdown: `VALID FIRST\n\n${value}`, format }, true);
    await tool("set_paragraph_text", { path: copy, block: 1, text: `**VALID FIRST** ${value}` }, true);
    assert.deepEqual(fs.readdirSync(docs).sort(), initialNames);
    assert.deepEqual(fs.readFileSync(source), bytes); assert.deepEqual(fs.readFileSync(copy), copyBytes);
  }
  for (const value of invalid) {
    const target = path.join(docs, `created.${format}`);
    await tool("create_document", { path: target, title: "Synthetic", markdown: value, format }, true);
    await tool("create_document", { path: target, title: value, markdown: "Valid body", format }, true);
    await tool("set_paragraph_text", { path: copy, block: 1, text: value }, true);
    assert.deepEqual(fs.readdirSync(docs).sort(), initialNames);
    assert.deepEqual(fs.readFileSync(source), bytes); assert.deepEqual(fs.readFileSync(copy), copyBytes);
  }
  await tool("set_paragraph_text", { path: copy, block: 1, text: valid });
  assert.ok(FORMATS[format].load(fs.readFileSync(copy)).text().includes(valid.replace(/\r\n?/g, "\n")));
  assert.deepEqual(fs.readFileSync(source), bytes);
  const title = `${"가".repeat(79)}😀끝`, shortened = `${"가".repeat(79)}.${format}`;
  const created = await tool("create_document", { format, title, markdown: "Valid Unicode filename" });
  const actualNames = fs.readdirSync(docs);
  assert.ok(actualNames.includes(shortened), "The 80-unit filename boundary must not split the emoji.");
  assert.equal(actualNames.some(name => name.includes("\ufffd") || /[\uD800-\uDFFF]/u.test(name)), false);
  assert.ok(created.includes(path.join(docs, shortened)), "Return the actual readable file path.");
  assert.ok(FORMATS[format].load(fs.readFileSync(path.join(docs, shortened))).text().includes("Valid Unicode filename"));
});
