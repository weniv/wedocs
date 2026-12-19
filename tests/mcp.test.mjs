// AI 연결(MCP 서버, desktop/mcp): 도구 목록, 앱이 꺼져 있을 때 파일에 고치기(원본은 그대로), 앱이 켜져 있을 때 앱에 부탁하기
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { HwpxDocument } from "../desktop/hwpx/package.js";
import { runCommand } from "../desktop/hwpx/commands.js";
import { hwpToHwpx } from "../desktop/hwp/node.js";
import { sampleDocument, TINY_PNG } from "./helpers.mjs";
import { createDocTools } from "../desktop/mcp/docTools.mjs";

const HWP_FIXTURE = new URL("./fixtures/hwp-form.hwp", import.meta.url);

const require = createRequire(import.meta.url);
const { createServer, TOOLS } = require("../desktop/mcp/server.cjs");
const { startBridge } = require("../desktop/main/aiBridge.cjs");

const setup = ({ live = false } = {}) => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kodocs-mcp-")));
  const userDataDir = path.join(root, "user");
  const docs = path.join(root, "docs");
  fs.mkdirSync(userDataDir);
  fs.mkdirSync(docs);
  fs.writeFileSync(path.join(userDataDir, "settings.json"), JSON.stringify({ aiFolders: [docs] }));
  fs.writeFileSync(path.join(docs, "계획서.hwpx"), sampleDocument().toBytes());
  fs.writeFileSync(path.join(docs, "도장.png"), TINY_PNG);
  const messages = [];
  const server = createServer({ userDataDir, live, write: (message) => messages.push(message) });
  const ready = server.handle({ jsonrpc: "2.0", id: "fixture-initialize", method: "initialize", params: { protocolVersion: "2025-06-18" } });
  let id = 0;
  const call = async (name, args = {}) => {
    await ready;
    id += 1;
    await server.handle({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } });
    const result = messages.find((message) => message.id === id).result;
    return { text: result.content[0].text, error: !!result.isError };
  };
  const ok = async (name, args) => {
    const result = await call(name, args);
    assert.equal(result.error, false, result.text);
    return result.text;
  };
  return { root, userDataDir, docs, server, messages, ready, call, ok, cleanup: () => fs.rmSync(root, { recursive: true, force: true }) };
};

test("MCP: 시작·도구 목록", async () => {
  const env = setup();
  try {
    await env.server.handle({ jsonrpc: "2.0", id: 100, method: "initialize", params: { protocolVersion: "2025-06-18" } });
    const init = env.messages.find((message) => message.id === 100).result;
    assert.equal(init.serverInfo.name, "wedocs");
    assert.match(init.instructions, /고치는 모습을 보며/);
    await env.server.handle({ jsonrpc: "2.0", id: 101, method: "tools/list" });
    const names = env.messages.find((message) => message.id === 101).result.tools.map((tool) => tool.name);
    assert.deepEqual(names, TOOLS.map((tool) => tool.name));
    for (const name of ["read_document", "replace_text", "insert_content", "set_table_cells", "insert_table_rows", "fill_fields", "create_document", "save_document"]) assert.ok(names.includes(name), name);
  } finally {
    env.cleanup();
  }
});

test("MCP(앱 없이): 사본을 만든 뒤 원본이 바뀌면 옛 사본에 잇지 않고 새 사본을 만든다", async () => {
  const env = setup();
  try {
    const file = path.join(env.docs, "계획서.hwpx");
    await env.ok("replace_text", { path: "계획서.hwpx", find: "기초 과정", replace: "입문 과정" });
    const later = new Date(Date.now() + 60000);
    fs.utimesSync(file, later, later); // 사용자가 원본을 직접 고친 것으로 본다
    const again = await env.ok("replace_text", { path: "계획서.hwpx", find: "심화 과정", replace: "고급 과정" });
    assert.match(again, /원본이 바뀌어서/);
    assert.equal(fs.readdirSync(env.docs).filter((name) => name.includes("AI 수정")).length, 2);
  } finally {
    env.cleanup();
  }
});

test("MCP(앱 없이): 사본을 만든 뒤 원본이 지워져도 앞서 만든 사본에 이어 고친다", async () => {
  const env = setup();
  try {
    const file = path.join(env.docs, "계획서.hwpx");
    await env.ok("replace_text", { path: "계획서.hwpx", find: "기초 과정", replace: "입문 과정" });
    fs.rmSync(file); // 원본이 지워지거나 옮겨진 경우
    const again = await env.ok("replace_text", { path: "계획서.hwpx", find: "심화 과정", replace: "고급 과정" });
    assert.doesNotMatch(again, /원본이 바뀌어서/);
    assert.match(again, /앞서 만든 사본에 이어서/);
    assert.equal(fs.readdirSync(env.docs).filter((name) => name.includes("AI 수정")).length, 1);
  } finally {
    env.cleanup();
  }
});

test("MCP: 잘못된 method·id·params를 받아도 다음 요청을 계속 처리한다", async () => {
  const messages = [], server = createServer({ userDataDir: os.tmpdir(), write: (message) => messages.push(message) });
  for (const bad of [null, [], { jsonrpc: "2.0", id: 1, method: { toString: 0 } }, { jsonrpc: "2.0", id: {}, method: "ping" }]) {
    await server.handle(bad);
    assert.equal(messages.at(-1).error.code, -32600);
  }
  await server.handle({ jsonrpc: "2.0", id: 2, method: "initialize", params: null });
  assert.equal(messages.at(-1).error.code, -32602);
  await server.handle({ jsonrpc: "2.0", id: 3, method: "ping" });
  assert.deepEqual(messages.at(-1), { jsonrpc: "2.0", id: 3, result: {} });
});

test("MCP(앱 없이): 읽기·찾기, 고치면 원본 옆 'AI 수정' 사본에 이어서 쓴다", async () => {
  const env = setup();
  try {
    assert.match(await env.ok("list_documents"), /계획서\.hwpx/);
    assert.match(await env.ok("read_document", { path: "계획서.hwpx" }), /\[1\] .*2026년 교육 운영 계획/);
    assert.match(await env.ok("find_text", { query: "심화" }), /계획서\.hwpx[\s\S]*【심화】/);
    const original = fs.readFileSync(path.join(env.docs, "계획서.hwpx"));
    const first = await env.ok("set_table_cells", { path: "계획서.hwpx", table: 1, cells: [{ row: 2, col: 3, text: "현장" }] });
    const copy = path.join(env.docs, "계획서 (AI 수정).hwpx");
    assert.match(first, /원본은 그대로 두고 새 파일에 저장했어요/);
    assert.ok(fs.existsSync(copy));
    assert.deepEqual(fs.readFileSync(path.join(env.docs, "계획서.hwpx")), original, "원본은 그대로");
    // 사본을 다시 고치면 그 사본에 이어서 쓴다
    await env.ok("replace_text", { path: "계획서 (AI 수정).hwpx", find: "기초 과정", replace: "입문 과정" });
    assert.equal(fs.readdirSync(env.docs).filter((name) => name.includes("AI 수정")).length, 1);
    const text = HwpxDocument.load(fs.readFileSync(copy)).text();
    assert.match(text, /현장/);
    assert.match(text, /입문 과정/);
    await env.ok("insert_image", { path: "계획서 (AI 수정).hwpx", image_path: "도장.png", after: 1 });
    // AI가 다시 원본 경로를 주어도 새 사본을 또 만들지 않고 앞서 만든 사본에 이어서 쓴다
    const again = await env.ok("replace_text", { path: "계획서.hwpx", find: "심화 과정", replace: "고급 과정" });
    assert.match(again, /앞서 만든 사본에 이어서/);
    assert.equal(fs.readdirSync(env.docs).filter((name) => name.includes("AI 수정")).length, 1);
    assert.match(HwpxDocument.load(fs.readFileSync(copy)).text(), /현장[\s\S]*고급 과정|고급 과정[\s\S]*현장/);
    assert.deepEqual(fs.readFileSync(path.join(env.docs, "계획서.hwpx")), original, "원본은 그대로");
  } finally {
    env.cleanup();
  }
});

test("MCP: 새 문서 만들기, 폴더 밖·옛 Word·덮어쓰기는 거절", async () => {
  const env = setup();
  try {
    const made = await env.ok("create_document", { title: "회의록", markdown: "# 회의록\n\n- 참석: 민수" });
    const file = path.join(env.docs, "회의록.hwpx");
    assert.match(made, /새 문서를 만들었어요/);
    assert.match(HwpxDocument.load(fs.readFileSync(file)).text(), /참석: 민수/);
    await env.ok("create_document", { title: "회의록", markdown: "둘째" });
    assert.ok(fs.existsSync(path.join(env.docs, "회의록 (2).hwpx")), "이름이 겹치면 번호를 붙인다");
    const outside = await env.call("read_document", { path: path.join(os.tmpdir(), "남의 폴더", "a.hwpx") });
    assert.equal(outside.error, true);
    assert.match(outside.text, /AI가 볼 수 있는 폴더 밖/);
    const old = await env.call("read_document", { path: "옛 문서.doc" });
    assert.match(old.text, /옛 Word 파일/);
    const exists = await env.call("create_document", { title: "x", markdown: "y", path: "계획서.hwpx" });
    assert.match(exists.text, /덮어쓰지 않아요/);
    const badBlock = await env.call("set_paragraph_text", { path: "계획서.hwpx", block: 999, text: "x" });
    assert.match(badBlock.text, /블록 999이\(가\) 없어요/);
  } finally {
    env.cleanup();
  }
});

test("MCP: 여러 연결에서 같은 이름으로 만드는 문서와 AI 사본을 각각 보존한다", async () => {
  const env = setup();
  try {
    const clients = Array.from({ length: 6 }, () => createDocTools({ userDataDir: env.userDataDir, live: false }));
    await Promise.all(clients.map((client, i) => client.tools.create_document({ title: "동시 회의록", markdown: `연결 ${i}` })));
    const created = fs.readdirSync(env.docs).filter((name) => name.startsWith("동시 회의록"));
    assert.equal(created.length, clients.length);
    const texts = created.map((name) => HwpxDocument.load(fs.readFileSync(path.join(env.docs, name))).text());
    for (let i = 0; i < clients.length; i += 1) assert.equal(texts.filter((text) => text.includes(`연결 ${i}`)).length, 1);
    const original = fs.readFileSync(path.join(env.docs, "계획서.hwpx"));
    await Promise.all(clients.map((client, i) => client.tools.replace_text({ path: "계획서.hwpx", find: "심화 과정", replace: `연결 ${i} 과정` })));
    const copies = fs.readdirSync(env.docs).filter((name) => name.includes("AI 수정"));
    assert.equal(copies.length, clients.length);
    const edited = copies.map((name) => HwpxDocument.load(fs.readFileSync(path.join(env.docs, name))).text());
    for (let i = 0; i < clients.length; i += 1) assert.equal(edited.filter((text) => text.includes(`연결 ${i} 과정`)).length, 1);
    assert.deepEqual(fs.readFileSync(path.join(env.docs, "계획서.hwpx")), original);
  } finally { env.cleanup(); }
});

test("MCP: 기존 AI 사본이 저장 도중 바뀌면 그 내용을 보존하고 원본 충돌을 명확히 알린다", async () => {
  const env = setup(), file = path.join(env.docs, "계획서 (AI 수정).hwpx");
  fs.copyFileSync(path.join(env.docs, "계획서.hwpx"), file);
  const external = sampleDocument("밖에서 고친 내용").toBytes(), write = fs.promises.writeFile;
  let changed = false;
  fs.promises.writeFile = async (target, ...args) => {
    const result = await write(target, ...args);
    if (!changed && path.dirname(String(target)) === env.docs && String(target).endsWith(".tmp")) {
      changed = true; fs.writeFileSync(file, external);
    }
    return result;
  };
  try {
    const result = await env.call("replace_text", { path: file, find: "심화 과정", replace: "덮어쓸 수 없는 수정" });
    assert.equal(result.error, true);
    assert.match(result.text, /^다른 프로그램.*다른 이름으로 저장/);
    assert.deepEqual(new Uint8Array(fs.readFileSync(file)), external);
  } finally { fs.promises.writeFile = write; env.cleanup(); }
});

test("MCP(앱 켜짐): 앱 통로로 열고 그 자리에서 고친다", async () => {
  const env = setup({ live: true });
  // 앱 대신 같은 엔진으로 부탁을 처리하는 가짜 앱
  const tabs = new Map();
  const calls = [];
  const bridge = startBridge({
    userDataDir: env.userDataDir,
    version: "test",
    handlers: {
      ping: async () => ({ version: "test" }),
      list: async () => [...tabs.entries()].map(([tab, value]) => ({ tab, path: value.path, title: path.basename(value.path), dirty: value.dirty, active: true })),
      open: async ({ path: filePath }) => {
        calls.push("open");
        tabs.set(1, { path: filePath, doc: HwpxDocument.load(fs.readFileSync(filePath)), dirty: false });
        return { tab: 1, title: path.basename(filePath) };
      },
      apply: async ({ tab, command, args }) => {
        calls.push(`apply:${command}`);
        const value = tabs.get(tab);
        value.dirty = true;
        return { text: runCommand(value.doc, command, args).text, title: path.basename(value.path) };
      },
      read: async ({ tab, command, args }) => ({ text: runCommand(tabs.get(tab).doc, command, args).text }),
      undo: async () => ({ count: 1 }),
      save: async ({ tab, path: target }) => {
        const value = tabs.get(tab);
        fs.writeFileSync(target || value.path, value.doc.toBytes());
        return { path: target || value.path };
      },
    },
  });
  try {
    // 통로가 열릴 때까지
    for (let i = 0; i < 50 && !fs.existsSync(path.join(env.userDataDir, "ai-session.json")); i += 1) await new Promise((resolve) => setTimeout(resolve, 20));
    const before = fs.readFileSync(path.join(env.docs, "계획서.hwpx"));
    const edited = await env.ok("replace_text", { path: "계획서.hwpx", find: "심화 과정", replace: "고급 과정" });
    assert.match(edited, /탭에서 바로 고쳤어요 \(아직 저장 안 함\)/);
    assert.deepEqual(calls, ["open", "apply:replace_text"]);
    assert.deepEqual(fs.readFileSync(path.join(env.docs, "계획서.hwpx")), before, "저장 전에는 파일이 그대로");
    assert.match(await env.ok("get_open_documents"), /\[지금 보는 탭\].*계획서\.hwpx.*저장하지 않은/);
    assert.match(await env.ok("read_document", { path: "계획서.hwpx" }), /고급 과정/, "열린 문서는 고친 내용까지 읽는다");
    assert.match(await env.ok("save_document", { path: "계획서.hwpx", save_as: "계획서 최종.hwpx" }), /저장했어요/);
    assert.match(HwpxDocument.load(fs.readFileSync(path.join(env.docs, "계획서 최종.hwpx"))).text(), /고급 과정/);
    const refused = await env.call("save_document", { path: "계획서.hwpx", save_as: "계획서 최종.hwpx" });
    assert.match(refused.text, /덮어쓰지 않아요/);
    // 열쇠가 틀리면 앱이 받지 않는다
    const session = JSON.parse(fs.readFileSync(path.join(env.userDataDir, "ai-session.json"), "utf8"));
    const { callApp } = await import("../desktop/mcp/bridge.mjs");
    await assert.rejects(callApp({ ...session, token: "wrong" }, "list"), /열쇠/);
  } finally {
    bridge.stop();
    env.cleanup();
  }
});

test("MCP(앱 없이): 옛 HWP는 HWPX로 바꿔 읽고, 고치면 원본 옆 'AI 수정' HWPX 사본에 쓴다", async () => {
  const env = setup();
  try {
    const source = path.join(env.docs, "신청서.hwp");
    fs.copyFileSync(HWP_FIXTURE, source);
    const original = fs.readFileSync(source);
    assert.match(await env.ok("list_documents"), /- 신청서\.hwp$/m);
    assert.match(await env.ok("read_document", { path: "신청서.hwp" }), /해커톤 지원신청서/);
    assert.match(await env.ok("find_text", { query: "아이디어명" }), /신청서\.hwp[\s\S]*아이디어명/);
    const edited = await env.ok("replace_text", { path: "신청서.hwp", find: "해커톤 지원신청서", replace: "해커톤 참가신청서", all: true });
    const copy = path.join(env.docs, "신청서 (AI 수정).hwpx");
    assert.match(edited, /옛 HWP라 HWPX로/);
    assert.ok(fs.existsSync(copy), "사본은 .hwpx");
    assert.match(HwpxDocument.load(fs.readFileSync(copy)).text(), /해커톤 참가신청서/);
    assert.deepEqual(fs.readFileSync(source), original, "원본 .hwp는 그대로");
    // 원본 경로로 다시 고쳐도 같은 사본에 이어서 쓴다
    assert.match(await env.ok("replace_text", { path: "신청서.hwp", find: "아이디어명", replace: "아이디어 이름" }), /앞서 만든 사본에 이어서/);
    assert.match(HwpxDocument.load(fs.readFileSync(copy)).text(), /해커톤 참가신청서[\s\S]*아이디어 이름/);
  } finally {
    env.cleanup();
  }
});

test("MCP(앱 켜짐): 옛 HWP 탭은 원본 경로로 찾고, 저장하면 원본 옆 같은 이름 .hwpx", async () => {
  const env = setup({ live: true });
  const source = path.join(env.docs, "신청서.hwp");
  fs.copyFileSync(HWP_FIXTURE, source);
  const original = fs.readFileSync(source);
  // 앱(main.cjs)처럼: HWP는 HWPX로 바꿔 열고 path 없이 source만 둔다. 저장하면 path가 생기고 source는 없어진다
  const tabs = new Map();
  const calls = [];
  const bridge = startBridge({
    userDataDir: env.userDataDir,
    version: "test",
    handlers: {
      ping: async () => ({ version: "test" }),
      list: async () => [...tabs.entries()].map(([tab, value]) => ({ tab, path: value.path, source: value.source, title: "신청서.hwp", format: "hwpx", dirty: value.dirty, active: true })),
      open: async ({ path: filePath }) => {
        calls.push("open");
        tabs.set(1, { path: null, source: filePath, doc: HwpxDocument.load((await hwpToHwpx(fs.readFileSync(filePath))).bytes), dirty: false });
        return { tab: 1, title: path.basename(filePath), importedFrom: "hwp" };
      },
      apply: async ({ tab, command, args }) => {
        calls.push(`apply:${command}`);
        const value = tabs.get(tab);
        value.dirty = true;
        return { text: runCommand(value.doc, command, args).text, title: "신청서.hwp" };
      },
      read: async ({ tab, command, args }) => ({ text: runCommand(tabs.get(tab).doc, command, args).text }),
      undo: async () => ({ count: 1 }),
      save: async ({ tab, path: target }) => {
        const value = tabs.get(tab);
        assert.ok(target, "HWP 탭은 늘 새 경로로 저장한다");
        fs.writeFileSync(target, value.doc.toBytes());
        Object.assign(value, { path: target, source: null, dirty: false });
        return { path: target };
      },
    },
  });
  try {
    for (let i = 0; i < 50 && !fs.existsSync(path.join(env.userDataDir, "ai-session.json")); i += 1) await new Promise((resolve) => setTimeout(resolve, 20));
    assert.match(await env.ok("open_document", { path: "신청서.hwp" }), /HWPX로 바꿔 열었어요/);
    const edited = await env.ok("replace_text", { path: "신청서.hwp", find: "해커톤 지원신청서", replace: "해커톤 참가신청서", all: true });
    assert.match(edited, /새 HWPX 파일로 저장돼요/);
    assert.deepEqual(calls, ["open", "apply:replace_text"], "원본 경로로 이미 연 탭을 찾는다");
    assert.match(await env.ok("get_open_documents"), /신청서\.hwp \(옛 HWP를 HWPX로 바꿔 연 탭/);
    assert.match(await env.ok("save_document", { path: "신청서.hwp" }), /저장했어요: .*신청서\.hwpx/);
    assert.match(HwpxDocument.load(fs.readFileSync(path.join(env.docs, "신청서.hwpx"))).text(), /해커톤 참가신청서/);
    assert.deepEqual(fs.readFileSync(source), original, "원본 .hwp는 그대로");
    // 저장한 탭은 이제 신청서.hwpx다. 같은 이름 .hwpx가 이미 있으면 덮어쓰지 않는다
    tabs.set(2, { path: null, source, doc: HwpxDocument.load((await hwpToHwpx(original)).bytes), dirty: true });
    const refused = await env.call("save_document", { path: "tab:2" });
    assert.match(refused.text, /덮어쓰지 않아요[\s\S]*save_as/);
    assert.match(await env.ok("save_document", { path: "tab:2", save_as: "신청서 2.hwp" }), /신청서 2\.hwp\.hwpx|신청서 2\.hwpx/);
  } finally {
    bridge.stop();
    env.cleanup();
  }
});

test("MCP: AI 앱이 진행 표시를 부탁하면(progressToken) 오래 걸리는 일의 진행을 알린다", async () => {
  const env = setup();
  try {
    await env.ready;
    fs.writeFileSync(path.join(env.docs, "둘째.hwpx"), sampleDocument("# 둘째\n\n심화 내용").toBytes());
    await env.server.handle({ jsonrpc: "2.0", id: 500, method: "tools/call", params: { name: "find_text", arguments: { query: "심화" }, _meta: { progressToken: "p1" } } });
    const notes = env.messages.filter((message) => message.method === "notifications/progress");
    assert.ok(notes.length >= 2, "파일마다 알린다");
    assert.ok(notes.every((note) => note.params.progressToken === "p1" && note.params.total === notes.length));
    assert.deepEqual(notes.map((note) => note.params.progress), notes.map((_, index) => index + 1), "늘어나기만 한다");
    assert.match(notes[0].params.message, /찾는 중 \(1\/\d+\)/);
    assert.match(env.messages.find((message) => message.id === 500).result.content[0].text, /심화/);
    // 부탁하지 않으면 알리지 않는다
    const before = env.messages.length;
    await env.ok("find_text", { query: "심화" });
    assert.equal(env.messages.slice(before).filter((message) => message.method).length, 0);
  } finally {
    env.cleanup();
  }
});

test("MCP: 도구 결과는 2만 4천 자를 넘지 않는다 (Claude Code가 통째로 버리지 않게). 문서 목록은 열린 문서를 먼저, 잘리면 좁히는 법을 알린다", async () => {
  const env = setup();
  try {
    // 이름이 긴 문서 500개 (훑는 상한) → 목록이 한도를 넘는다
    for (let i = 0; i < 500; i += 1) fs.writeFileSync(path.join(env.docs, `${"아주 긴 이름의 신청서 양식 문서 ".repeat(3)}${String(i).padStart(3, "0")}.hwpx`), "");
    const listed = await env.ok("list_documents");
    assert.ok(listed.length <= 24200, `${listed.length}`);
    assert.ok(listed.startsWith("wedocs에 열린 문서:"), "열린 문서는 잘리지 않게 맨 앞");
    assert.match(listed, /\n… 결과가 길어 앞부분만 보여요 \(전체 [\d,]+자\)\. folder에 하위 폴더를 주어 좁혀 주세요\.$/);
    assert.match(listed.split("\n").at(-2), /^- .+\.hwpx$/, "줄 중간에서 자르지 않는다");
  } finally {
    env.cleanup();
  }
});

test("Claude Code 열기: 첫 부탁이 부르는 get_open_documents는 읽기 도구라 묻지 않고 쓰고, 고치는 도구는 읽기 도구가 아니다", () => {
  const readOnly = TOOLS.filter((tool) => tool.annotations?.readOnlyHint === true).map((tool) => tool.name);
  assert.ok(readOnly.includes("get_open_documents"));
  for (const name of ["read_document", "list_documents", "find_text"]) assert.ok(readOnly.includes(name), name);
  for (const name of ["replace_text", "insert_content", "delete_blocks", "set_table_cells", "save_document", "create_document", "request_folder_access"]) assert.ok(!readOnly.includes(name), name);
  const main = fs.readFileSync(new URL("../desktop/main/main.cjs", import.meta.url), "utf8");
  assert.match(main.match(/const CLAUDE_CODE_PROMPT = "([^"]+)"/)[1], /get_open_documents/);
});
