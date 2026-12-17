// 스킬: SKILL.md 읽기, 켜고 끄기, 가져오기 안전, MCP(use_skill·프롬프트·안내)
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { strToU8, zipSync } from "fflate";

const require = createRequire(import.meta.url);
const { createSkills, parseSkill, readSkillSource, skillId, writeSkill } = require("../desktop/common/skills.cjs");
const { createSkillsMain, skillPrompt } = require("../desktop/main/skillsMain.cjs");
const { createSettings } = require("../desktop/main/settings.cjs");
const { TOOLS, createServer } = require("../desktop/mcp/server.cjs");

const temp = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wedocs-skills-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }));
  return dir;
};
const put = (root, id, text, files = {}) => {
  for (const [name, value] of Object.entries({ "SKILL.md": text, ...files })) {
    const file = path.join(root, "skills", id, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, value);
  }
};
const states = (root, skills) => fs.writeFileSync(path.join(root, "settings.json"), JSON.stringify({ skills }));

test("기본 스킬: 열 개가 모두 읽히고 설명·예시·점검 기준이 있으며 쓰는 도구가 실제로 있다", (t) => {
  const skills = createSkills({ userDataDir: temp(t) }).list(), tools = new Set(TOOLS.map((tool) => tool.name));
  assert.equal(skills.length, 10);
  for (const skill of skills) {
    assert.equal(skill.error, undefined, skill.id);
    assert.equal(skill.state, "auto");
    assert.match(skill.id, /^[a-z-]+$/);
    assert.equal(skill.name, skill.id);
    assert.ok(skill.title && skill.example && skill.group && skill.description.length > 30, skill.id);
    for (const [word] of skill.body.matchAll(/\b[a-z]+(?:_[a-z]+)+\b/g)) if (!["include_format", "near_text", "page_break"].includes(word)) assert.ok(tools.has(word), `${skill.id}: 없는 도구 ${word}`);
  }
});

test("SKILL.md: Claude 스킬의 여러 꼴(여러 줄 설명·따옴표·CRLF·BOM·머리말 없음)을 읽는다", () => {
  const folded = parseSkill("\uFEFF---\r\nname: my-skill\r\ndescription: >\r\n  첫 줄\r\n  둘째 줄\r\nallowed-tools: Read\r\n---\r\n# 우리 양식\r\n본문");
  assert.deepEqual([folded.name, folded.title, folded.description, folded.check], ["my-skill", "우리 양식", "첫 줄 둘째 줄", "general"]);
  assert.equal(parseSkill("---\nname: a\ndescription: \"콜론: 든 '글'\"\n---\n본문").description, "콜론: 든 '글'");
  assert.equal(parseSkill("# 제목만\n\n쓰는 법").title, "제목만");
  assert.throws(() => parseSkill("---\nname: a\n---\n"), /본문/);
  assert.equal(skillId(" 우리 기관/공문.. & $(calc) "), "우리-기관-공문-calc");
});

test("켜고 끄기: 끈 스킬은 목록·프롬프트에서 빠지고 부르면 까닭을 알린다. 부를 때만은 안내에서만 빠진다", (t) => {
  const root = temp(t), skills = createSkills({ userDataDir: root });
  states(root, { "gongmun-draft": "off", "press-release": "manual", "fill-form": "이상한 값" });
  assert.ok(!skills.summary().includes("gongmun-draft") && !skills.summary().includes("press-release") && skills.summary().includes("fill-form"));
  assert.ok(!skills.use({}).text.includes("gongmun-draft"));
  assert.match(skills.use({}).text, /press-release \(보도자료, 사용자가 이름을 부를 때만\)/);
  assert.throws(() => skills.use({ name: "공문·기안문" }), /꺼 두었어요/);
  assert.match(skills.use({ name: "보도 자료" }).text, /## wedocs 공통/);
  assert.equal(skills.prompts().length, 9);
  assert.throws(() => skills.use({ name: "없는 것" }), /스킬이 없어요/);
  // 앱이 설정을 바꾸면 같은 연결에서 바로 듣는다
  states(root, {});
  assert.match(skills.use({ name: "gongmun-draft" }).text, /이하 빈칸/);
  fs.writeFileSync(path.join(root, "settings.json"), "깨진 설정");
  assert.equal(skills.usable().length, 10);
});

test("내 스킬: 같은 이름의 기본 스킬을 대신하고, 깨진 스킬이 나머지를 숨기지 않으며, 폴더 밖 파일은 읽지 않는다", (t) => {
  const root = temp(t), skills = createSkills({ userDataDir: root });
  fs.writeFileSync(path.join(root, "secret.txt"), "비밀");
  put(root, "gongmun-draft", "---\nname: gongmun-draft\ndescription: 우리 기관\n---\n# 우리 공문\n우리 법", { "references/예시.md": "예시 글", "run.py": "print(1)", "양식.hwpx": "PK" });
  put(root, "broken", "---\nname: broken\n---\n");
  const list = skills.list();
  assert.equal(list.filter((skill) => skill.id === "gongmun-draft").length, 1);
  assert.equal(list.find((skill) => skill.id === "gongmun-draft").overrides, true);
  assert.ok(list.find((skill) => skill.id === "broken").error);
  const { text } = skills.use({ name: "gongmun-draft" });
  assert.match(text, /우리 법/); assert.match(text, /실행하지 않는다/); assert.match(text, /references\/예시\.md/);
  assert.equal(skills.use({ name: "gongmun-draft", file: "references/예시.md" }).text, "예시 글");
  for (const file of ["../../secret.txt", "..\\..\\secret.txt", path.join(root, "secret.txt"), "SKILL.md"]) assert.throws(() => skills.use({ name: "gongmun-draft", file }), /파일이 없어요/);
  assert.throws(() => skills.use({ name: "gongmun-draft", file: "양식.hwpx" }), /글 파일이 아니라/);
});

test("고쳐 쓰던 사본이 깨지면 기본 스킬을 쓰고, 설정을 못 읽으면 끈 스킬을 열지 않는다", (t) => {
  const root = temp(t), dir = path.join(root, "skills", "gongmun-draft");
  fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, "SKILL.md"), "---\nname: gongmun-draft\ndescription: 빈 스킬\n---\n");
  const skills = createSkills({ userDataDir: root });
  assert.equal(skills.find("gongmun-draft").source, "builtin");
  assert.equal(skills.find("공문·기안문").source, "builtin");
  states(root, { "press-release": "off" });
  assert.throws(() => skills.find("press-release"), /꺼 두었어요/);
  fs.writeFileSync(path.join(root, "settings.json"), '{"skills":{"press-rel');
  assert.throws(() => skills.find("press-release"), /꺼 두었어요/);
  assert.equal(skills.find("fill-form").id, "fill-form", "바로 앞에 읽은 설정을 쓴다");
  assert.equal(createSkills({ userDataDir: root }).usable().length, 0, "읽은 적이 없으면 모두 끈 것으로 본다");
});

test("긴 스킬은 쪽으로 나눠 끝까지 읽는다", (t) => {
  const root = temp(t), skills = createSkills({ userDataDir: root });
  put(root, "long", `---\nname: long\n---\n# 긴 글\n${"가나다라마바사\n".repeat(6000)}마지막 줄`);
  assert.match(skills.use({ name: "long" }).text, /1\/3쪽이에요\. 이어 읽으려면 page: 2/);
  assert.match(skills.use({ name: "long", page: 3 }).text, /마지막 줄/);
  assert.throws(() => skills.use({ name: "long", page: 4 }), /1~3/);
});

test("가져오기: .skill(zip)·.md·폴더를 읽고, 폴더 밖으로 나가는 이름과 SKILL.md 없는 파일은 거절한다", (t) => {
  const root = temp(t), file = (name, data) => { const full = path.join(root, name); fs.writeFileSync(full, data); return full; };
  const zip = (entries) => zipSync(Object.fromEntries(Object.entries(entries).map(([name, value]) => [name, strToU8(value)])));
  const source = "---\nname: weekly-report\ndescription: 주간 보고\n---\n# 주간 보고\n쓰는 법";
  const [skill] = readSkillSource(file("a.skill", zip({ "weekly-report/SKILL.md": source, "weekly-report/예시/보기.md": "보기", "__MACOSX/x": "", "weekly-report/.DS_Store": "" })));
  assert.equal(skill.id, "weekly-report");
  assert.deepEqual([...skill.files.keys()], ["SKILL.md", "예시/보기.md"]);
  writeSkill(path.join(root, "skills"), skill);
  assert.throws(() => writeSkill(path.join(root, "skills"), skill), /이미 있어요/);
  assert.equal(createSkills({ userDataDir: root }).use({ name: "주간 보고", file: "예시/보기.md" }).text, "보기");
  assert.equal(readSkillSource(path.join(root, "skills", "weekly-report"))[0].files.size, 2);
  assert.equal(readSkillSource(file("우리 양식.md", "# 우리 양식\n쓰는 법"))[0].id, "우리-양식");
  assert.equal(readSkillSource(file("two.zip", zip({ "a/SKILL.md": source, "b/SKILL.md": source.replace("weekly", "monthly") }))).length, 2);
  for (const bad of ["../밖.md", "a/../../밖.md", "C:/밖.md", "a/con.md", "a/b:c.md"]) assert.throws(() => readSkillSource(file("bad.zip", zip({ "a/SKILL.md": source, [bad]: "x" }))), /안전하지 않은|스킬/, bad);
  assert.throws(() => readSkillSource(file("none.zip", zip({ "a.md": "x" }))), /SKILL\.md가 없어요/);
  assert.throws(() => readSkillSource(file("not.zip", "글")), /zip으로 열리지 않는/);
  assert.ok(!fs.existsSync(path.join(root, "밖.md")));
});

test("앱: 상태 저장, 기본 스킬 고쳐 쓰기와 되돌리기, 끈 스킬로는 터미널을 열지 않는다", async (t) => {
  const root = temp(t), settings = createSettings(root), opened = [], started = [], changes = [];
  let answer = 0;
  const main = createSkillsMain({
    settings, userDataDir: root, getWindow: () => undefined, changed: (items) => changes.push(items), showError: async (_win, message, detail) => assert.fail(`${message} ${detail}`),
    dialog: { showMessageBox: async () => ({ response: answer }) },
    shell: { trashItem: async (dir) => fs.rmSync(dir, { recursive: true }), openPath: async (file) => { opened.push(file); return ""; }, showItemInFolder: () => {} },
    openAi: { claude: async (prompt) => started.push(prompt), codex: async (prompt) => started.push(prompt) },
  });
  assert.ok(!("body" in main.list()[0]) && !("dir" in main.list()[0]));
  main.setState("gongmun-draft", "off");
  assert.equal(createSettings(root).get("skills")["gongmun-draft"], "off");
  main.setState("gongmun-draft", "아무 값"); main.setState("없는 것", "off");
  assert.deepEqual(settings.get("skills"), { "gongmun-draft": "off" });
  await main.start("gongmun-draft", "claude"); await main.start("fill-form", "constructor");
  assert.deepEqual(started, []);
  await main.start("fill-form", "claude");
  assert.deepEqual(started, [skillPrompt("fill-form")]);
  assert.doesNotMatch(started[0], /["'`$&|<>\n]/);
  await main.edit("fill-form");
  assert.ok(opened[0].startsWith(path.join(root, "skills", "fill-form")));
  assert.equal(main.list().find((skill) => skill.id === "fill-form").overrides, true);
  answer = 1; assert.equal(await main.remove("fill-form"), null);
  answer = 0; await main.remove("fill-form");
  assert.equal(main.list().find((skill) => skill.id === "fill-form").source, "builtin");
  assert.equal(await main.remove("gongmun-draft"), null, "기본 스킬은 지우지 않는다");
  assert.ok(changes.length >= 3);
});

test("MCP: 안내·도구 설명·프롬프트·use_skill이 지금 켜진 스킬을 따른다", async (t) => {
  const root = temp(t), messages = [], server = createServer({ userDataDir: root, live: false, write: (message) => messages.push(message) });
  t.after(() => server.close());
  let id = 0;
  const call = async (method, params) => { id += 1; await server.handle({ jsonrpc: "2.0", id, method, params }); return messages.find((message) => message.id === id); };
  states(root, { "press-release": "off", "meeting-minutes": "manual" });
  const init = (await call("initialize", { protocolVersion: "2025-06-18" })).result;
  assert.deepEqual(init.capabilities, { tools: {}, prompts: {} });
  // Claude Code는 긴 안내의 앞 2KB만 본다
  const at = init.instructions.indexOf("gongmun-draft(공문·기안문)");
  assert.ok(at > 0 && Buffer.byteLength(init.instructions.slice(0, at + 600)) < 2048 * 1.2, String(at));
  assert.ok(!init.instructions.includes("press-release") && !init.instructions.includes("meeting-minutes"));
  const tool = (await call("tools/list", {})).result.tools.find((item) => item.name === "use_skill");
  assert.match(tool.description, /gongmun-draft/); assert.doesNotMatch(tool.description, /press-release/);
  assert.ok(Buffer.byteLength(tool.description) < 2048);
  const prompts = (await call("prompts/list", {})).result.prompts;
  assert.equal(prompts.length, 9);
  assert.ok(prompts.some((prompt) => prompt.name === "meeting-minutes" && prompt.title === "회의록"));
  const prompt = (await call("prompts/get", { name: "gongmun-draft", arguments: { request: "교육 협조 요청" } })).result.messages[0];
  assert.equal(prompt.role, "user"); assert.match(prompt.content.text, /부탁: 교육 협조 요청/); assert.match(prompt.content.text, /# 공문·기안문/);
  assert.equal((await call("prompts/get", { name: "press-release" })).error.code, -32602);
  assert.equal((await call("prompts/get", { name: 3 })).error.code, -32602);
  const used = (await call("tools/call", { name: "use_skill", arguments: { name: "gongmun-draft" } })).result;
  assert.equal(used.isError, undefined); assert.match(used.content[0].text, /plain: true/);
  assert.equal((await call("tools/call", { name: "use_skill", arguments: { name: "press-release" } })).result.isError, true);
});
