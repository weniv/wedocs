import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { FORMATS } from "../desktop/formats.js";
import { control, field, withDocxFields, withHwpxFields } from "./helpers/document-fields.mjs";

const { createServer } = createRequire(import.meta.url)("../desktop/mcp/server.cjs");
const numbers = text => [...text.matchAll(/^#(\d+) /gm)].map(match => Number(match[1]));
const fixture = format => {
  const entries = Array.from({ length: 500 }, (_, index) => {
    const id = index + 1, name = `input-${id}`, content = `value-${id} ${"synthetic ".repeat(12)}`;
    return format === "hwpx" ? field(id, { name }, content) : control(id, { name, content });
  });
  return format === "hwpx" ? withHwpxFields(...entries) : withDocxFields(entries.join(""));
};

for (const format of ["hwpx", "docx"]) {
  test(`${format} list_fields: 큰 양식을 항목 경계로 나누고 마지막까지 원래 #번호로 읽고 채운다`, () => {
    const document = fixture(format), seen = [];
    let from = 1;
    for (let page = 0; page < 20; page += 1) {
      const result = FORMATS[format].runCommand(document, "list_fields", { from }).text;
      assert.ok(result.length < 24000, "MCP 상한보다 작게 반환해 continuation 안내를 보존한다");
      const selected = numbers(result);
      assert.equal(selected[0], from); seen.push(...selected);
      const next = result.match(/from: (\d+)/);
      if (!next) break;
      assert.equal(Number(next[1]), selected.at(-1) + 1); from = Number(next[1]);
    }
    assert.deepEqual(seen, Array.from({ length: 500 }, (_, index) => index + 1));
    assert.deepEqual(numbers(FORMATS[format].runCommand(document, "list_fields", { from: 498, to: 500 }).text), [498, 499, 500]);
    FORMATS[format].runCommand(document, "fill_fields", { values: { "#500": "Last input filled" } });
    const last = FORMATS[format].runCommand(document, "list_fields", { from: 500, to: 500 }).text;
    assert.match(last, /#500 .*Last input filled/);
    for (const args of [{ from: 0 }, { from: -1 }, { from: 1.5 }, { from: "1" }, { from: 3, to: 2 }, { to: null }]) {
      assert.throws(() => FORMATS[format].runCommand(document, "list_fields", args), /from|to/);
    }
    assert.match(FORMATS[format].runCommand(document, "list_fields", { from: 501 }).text, /500/);
  });
  test(`${format} list_fields: 한 항목이 아주 길어도 뒤 필드와 읽기 전용 표시를 잃지 않는다`, () => {
    const name = `long\n${"😀".repeat(14000)}`, content = "😀".repeat(14000);
    const document = format === "hwpx"
      ? withHwpxFields(field(1, { name, direction: name, type: "MEMO" }, content), field(2, { name: "after-long" }))
      : withDocxFields(control(1, { name, content, lock: "contentLocked" }) + control(2, { name: "after-long" }));
    const first = FORMATS[format].runCommand(document, "list_fields", {}).text;
    assert.ok(first.length < 24000); assert.ok(first.isWellFormed());
    assert.match(first, /읽기 전용/); assert.equal(numbers(first).filter(number => number === 1).length, 1);
    const second = FORMATS[format].runCommand(document, "list_fields", { from: 2, to: 2 }).text;
    assert.deepEqual(numbers(second), [2]); assert.match(second, /after-long/);
  });
}

test("MCP list_fields: 실제 도구 schema가 필드 from/to를 안내하고 뒷쪽 읽기가 원본을 바꾸지 않는다", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "wenote-field-pages-"));
  const source = path.join(root, "form.hwpx"), bytes = fixture("hwpx").toBytes();
  fs.writeFileSync(source, bytes); fs.writeFileSync(path.join(root, "settings.json"), JSON.stringify({ aiFolders: [root] }));
  const messages = [], server = createServer({ userDataDir: root, live: false, write: message => messages.push(message) });
  t.after(async () => { server.close(); await server.drained(); fs.rmSync(root, { recursive: true, force: true }); });
  await server.handle({ jsonrpc: "2.0", id: "init", method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "field-pagination-test", version: "1" } } });
  await server.handle({ jsonrpc: "2.0", id: "list", method: "tools/list" });
  const tool = messages.find(message => message.id === "list").result.tools.find(item => item.name === "list_fields");
  assert.equal(tool.inputSchema.properties.from.type, "integer"); assert.equal(tool.inputSchema.properties.to.type, "integer");
  await server.handle({ jsonrpc: "2.0", id: "fields", method: "tools/call", params: { name: "list_fields", arguments: { path: source, from: 498, to: 500 } } });
  const result = messages.find(message => message.id === "fields").result;
  assert.equal(result.isError, undefined); assert.deepEqual(numbers(result.content[0].text), [498, 499, 500]);
  assert.deepEqual(fs.readFileSync(source), Buffer.from(bytes));
});
