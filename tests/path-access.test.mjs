import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { createDocTools } from "../desktop/mcp/docTools.mjs";
import { sampleDocument } from "./helpers.mjs";
const require = createRequire(import.meta.url);
const { canonicalPath, isInsideRealFolder } = require("../desktop/common/pathAccess.cjs");
const { createFolderAccess } = require("../desktop/main/folderAccess.cjs");

test("MCP 폴더 경계: 하위 정션의 실제 위치를 확인하고 허락할 때 실제 폴더를 보여 준다", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kodocs-path-"));
  const docs = path.join(root, "허락한 곳"), outside = path.join(root, "다른 곳"), link = path.join(docs, "연결 폴더");
  fs.mkdirSync(docs); fs.mkdirSync(outside);
  fs.writeFileSync(path.join(outside, "문서.hwpx"), sampleDocument("바깥 문서").toBytes());
  fs.symlinkSync(outside, link, process.platform === "win32" ? "junction" : "dir");
  fs.writeFileSync(path.join(root, "settings.json"), JSON.stringify({ aiFolders: [docs] }));
  const api = createDocTools({ userDataDir: root, live: false });
  try {
    assert.equal(isInsideRealFolder(docs, path.join(link, "문서.hwpx")), false);
    await assert.rejects(api.tools.read_document({ path: path.join(link, "문서.hwpx") }), /폴더 밖/);
    await assert.rejects(api.tools.create_document({ path: path.join(link, "새 폴더", "새 문서.hwpx"), markdown: "새 글" }), /폴더 안에만/);
    assert.equal(fs.existsSync(path.join(outside, "새 폴더")), false);
    await assert.rejects(api.tools.list_documents({ folder: link }), /폴더 밖/);
    assert.doesNotMatch(await api.tools.find_text({ query: "바깥 문서" }), /■/);
    const dotted = path.join(docs, "..노트");
    fs.mkdirSync(dotted);
    assert.equal(isInsideRealFolder(docs, dotted), true, "..로 시작하는 보통 폴더는 상위 경로가 아니다");
    let folders = [docs], asked;
    const access = createFolderAccess({ getFolders: () => folders, setFolders: (value) => { folders = value; }, ask: async ({ folder }) => { asked = folder; return true; } });
    const result = await access.request({ folder: link });
    assert.equal(result.status, "added");
    assert.equal(asked, fs.realpathSync(outside));
    assert.equal(isInsideRealFolder(folders.at(-1), path.join(link, "문서.hwpx")), true);
    assert.equal(canonicalPath(path.join(link, "아직 없는 폴더", "새 문서.hwpx")), path.join(fs.realpathSync(outside), "아직 없는 폴더", "새 문서.hwpx"));
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("MCP 설정: aiFolders 형식이 잘못되어도 임의 폴더를 허락하거나 서버가 중단되지 않는다", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kodocs-folders-"));
  try {
    fs.writeFileSync(path.join(root, "settings.json"), JSON.stringify({ aiFolders: { bad: root } }));
    const api = createDocTools({ userDataDir: root, live: false });
    assert.match(await api.tools.list_documents(), /폴더가 아직 없어요/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
