import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { createDocTools } from "../desktop/mcp/docTools.mjs";
import { FORMATS } from "../desktop/formats.js";
const { startBridge } = createRequire(import.meta.url)("../desktop/main/aiBridge.cjs");
const { readOpenableFile } = createRequire(import.meta.url)("../desktop/main/files.cjs");

const setup = t => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "wenote-output-path-")));
  const docs = path.join(root, "docs"), inside = path.join(docs, "inside"), outside = path.join(root, "outside"), shortcut = path.join(docs, "shortcut");
  fs.mkdirSync(inside, { recursive: true }); fs.mkdirSync(outside);
  fs.symlinkSync(inside, shortcut, process.platform === "win32" ? "junction" : "dir");
  fs.writeFileSync(path.join(root, "settings.json"), JSON.stringify({ aiFolders: [docs] }));
  const api = createDocTools({ userDataDir: root, live: false });
  let switched = false;
  const switchDirectory = (target = outside) => {
    assert.equal(switched, false); switched = true;
    assert.ok(fs.lstatSync(shortcut).isSymbolicLink());
    if (process.platform === "win32") fs.rmdirSync(shortcut); else fs.unlinkSync(shortcut);
    fs.symlinkSync(target, shortcut, process.platform === "win32" ? "junction" : "dir");
  };
  const originalWrite = fs.promises.writeFile;
  fs.promises.writeFile = async (file, ...args) => {
    if (!switched && String(file).endsWith(".tmp")) {
      switchDirectory();
    }
    return originalWrite(file, ...args);
  };
  t.after(() => { fs.promises.writeFile = originalWrite; assert.ok(root.startsWith(fs.realpathSync(os.tmpdir()) + path.sep)); fs.rmSync(root, { recursive: true, force: true }); });
  return { root, inside, outside, shortcut, api, switchDirectory, switched: () => switched };
};

for (const format of ["hwpx", "docx"]) {
  test(`${format} MCP: 오프라인 사본은 읽은 실제 폴더에 쓰며 출력 직전 정션 교체를 따라가지 않는다`, async t => {
    const env = setup(t), source = path.join(env.inside, `source.${format}`), original = FORMATS[format].createBlank({ title: "Synthetic" });
    FORMATS[format].fillBlank(original, "Original content");
    const bytes = original.toBytes(); fs.writeFileSync(source, bytes);
    const result = await env.api.tools.replace_text({ path: path.join(env.shortcut, `source.${format}`), find: "Original content", replace: "Changed content" });
    assert.equal(env.switched(), true);
    assert.deepEqual(fs.readdirSync(env.outside), [], "새 임시 파일이나 문서를 허락 밖에 쓰지 않는다");
    const expected = path.join(env.inside, `source (AI 수정).${format}`);
    assert.match(result, /Changed content/); assert.ok(result.includes(expected));
    assert.match(FORMATS[format].load(fs.readFileSync(expected)).text(), /Changed content/);
    assert.deepEqual(fs.readFileSync(source), Buffer.from(bytes));
  });
  test(`${format} MCP: 새 문서는 권한 검사한 실제 출력 폴더에 쓰며 정션 교체를 따라가지 않는다`, async t => {
    const env = setup(t), filename = `new.${format}`;
    const result = await env.api.tools.create_document({ path: path.join(env.shortcut, filename), markdown: "New content" });
    assert.equal(env.switched(), true);
    assert.deepEqual(fs.readdirSync(env.outside), []);
    const expected = path.join(env.inside, filename);
    assert.ok(result.includes(expected)); assert.match(FORMATS[format].load(fs.readFileSync(expected)).text(), /New content/);
  });
  test(`${format} MCP: 이미 AI 사본인 경로도 읽은 실제 파일의 revision으로 이어 쓴다`, async t => {
    const env = setup(t), filename = `existing (AI 수정).${format}`, file = path.join(env.inside, filename);
    const document = FORMATS[format].createBlank(); FORMATS[format].fillBlank(document, "Previous copy edit");
    fs.writeFileSync(file, document.toBytes());
    const result = await env.api.tools.replace_text({ path: path.join(env.shortcut, filename), find: "Previous copy edit", replace: "Continued copy edit" });
    assert.equal(env.switched(), true); assert.deepEqual(fs.readdirSync(env.outside), []);
    assert.ok(result.includes(file)); assert.match(FORMATS[format].load(fs.readFileSync(file)).text(), /Continued copy edit/);
    assert.equal(fs.readdirSync(env.inside).filter(name => name.endsWith(`.${format}`)).length, 1);
  });
  test(`${format} MCP: 앱에 보내는 Save As 경로도 허락한 실제 출력 위치로 고정한다`, async t => {
    const env = setup(t), source = path.join(env.inside, `source.${format}`), document = FORMATS[format].createBlank();
    FORMATS[format].fillBlank(document, "Source content");
    const original = document.toBytes(); fs.writeFileSync(source, original);
    const bridge = startBridge({ userDataDir: env.root, version: "path-test", handlers: {
      ping: async () => ({}), list: async () => [{ tab: 11, loadId: 7, path: source, format }],
      save: async ({ path: target, tab, expectedLoadId }) => {
        assert.equal(tab, 11); assert.equal(expectedLoadId, 7);
        env.switchDirectory();
        fs.writeFileSync(target, original); return { path: target };
      },
    } });
    try {
      for (let attempt = 0; attempt < 100 && !fs.existsSync(path.join(env.root, "ai-session.json")); attempt += 1) await new Promise(resolve => setTimeout(resolve, 10));
      const api = createDocTools({ userDataDir: env.root, live: true });
      const result = await api.tools.save_document({ path: source, save_as: path.join(env.shortcut, `saved.${format}`) });
      assert.equal(env.switched(), true); assert.deepEqual(fs.readdirSync(env.outside), []);
      const expected = path.join(env.inside, `saved.${format}`);
      assert.ok(result.includes(expected)); assert.deepEqual(fs.readFileSync(expected), Buffer.from(original));
      assert.deepEqual(fs.readFileSync(source), Buffer.from(original));
    } finally { bridge.stop(); }
  });
  for (const command of ["open_document", "replace_text"]) test(`${format} MCP ${command}: 앱을 여는 동안 연결 대상이 바뀌면 다른 문서에 적용하지 않는다`, async t => {
    const env = setup(t), source = path.join(env.inside, `source.${format}`), peer = path.join(env.inside, "peer");
    fs.mkdirSync(peer);
    const document = FORMATS[format].createBlank(); FORMATS[format].fillBlank(document, "Expected source");
    const bytes = document.toBytes(); fs.writeFileSync(source, bytes); fs.writeFileSync(path.join(peer, `source.${format}`), bytes);
    let readAfterSwitch = false, applied = false;
    const bridge = startBridge({ userDataDir: env.root, version: "source-identity-test", handlers: {
      ping: async () => ({}), list: async () => [],
      open: async ({ path: file, expectedCanonicalPath }) => {
        // 두 대상 모두 허락 폴더 안이다. 다른 파일로 바뀐 사실을 놓치지 않아야 한다.
        env.switchDirectory(peer);
        await readOpenableFile(file, { expectedCanonicalPath });
        readAfterSwitch = true; return { tab: 11, loadId: 7, title: "Synthetic source" };
      },
      apply: async () => { applied = true; return { text: "Changed", loadId: 7, title: "Synthetic source" }; },
    } });
    try {
      for (let attempt = 0; attempt < 100 && !fs.existsSync(path.join(env.root, "ai-session.json")); attempt += 1) await new Promise(resolve => setTimeout(resolve, 10));
      const api = createDocTools({ userDataDir: env.root, live: true });
      await assert.rejects(api.tools[command]({ path: path.join(env.shortcut, `source.${format}`), find: "Expected source", replace: "Changed" }), { code: "FILE_CHANGED" });
      assert.equal(env.switched(), true); assert.equal(readAfterSwitch, false); assert.equal(applied, false);
      assert.deepEqual(fs.readFileSync(source), Buffer.from(bytes)); assert.deepEqual(fs.readFileSync(path.join(peer, `source.${format}`)), Buffer.from(bytes));
    } finally { bridge.stop(); }
  });
}
