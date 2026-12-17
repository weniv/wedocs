import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import path from "node:path";
import os from "node:os";
import { createRequire } from "node:module";

const { createSettings } = createRequire(import.meta.url)("../desktop/main/settings.cjs");
// 19d7c21의 메뉴에서 뽑은 항목·단축키. 복원한 항목이 다시 빠지지 않게 한다.
const original = JSON.parse(fs.readFileSync(new URL("./fixtures/shell-menu-19d7c21.json", import.meta.url), "utf8"));

const menuFor = (platform, showMarginGuides = true, documentState = {}) => {
  let template;
  const sent = [], margins = [];
  const Menu = { buildFromTemplate(value) { template = value; return value; }, setApplicationMenu() {} };
  const context = { module: { exports: {} }, process: { platform, env: {} }, require(name) { return name === "electron" ? { Menu, app: { name: "kodocs", isPackaged: true } } : path; } };
  vm.runInNewContext(fs.readFileSync(new URL("../desktop/main/menu.cjs", import.meta.url), "utf8"), context);
  context.module.exports.buildMenu({ recentFiles: [], showMarginGuides, documentState, actions: { send(command) { sent.push(command); }, setMarginGuides(shown) { margins.push(shown); } } });
  return { template, sent, margins };
};

// 1.5.0: 한글(rhwp)과 같은 차례로 다시 짰다. 옛 메뉴(19d7c21 스냅숏)의 항목은 이름을 바꿨거나 자리를 옮겼어도
// 같은 단축키로 모두 남아 있어야 한다 (옛 이름 → 새 이름, 설명을 이름에서 뺀 것과 한글 이름으로 바꾼 것)
const RENAMED = {
  "쪽 나누기 (한글 표 안의 Ctrl+Enter는 아래에 줄 넣기)": "쪽 나누기", "표/셀 속성… (F5로 고른 칸 모두)": "표/셀 속성…",
  "칸 안 여백 (고른 칸, 없으면 표 전체)": "칸 안 여백", "기본 (위아래 0.5mm · 좌우 1.8mm)": "기본", "넉넉하게 (위아래 1.5mm · 좌우 2.5mm)": "넉넉하게",
  "아주 넉넉하게 (위아래 3mm · 좌우 3.5mm)": "아주 넉넉하게", "이전 편집기로 열기 / rhwp로 열기": "한글 문서 편집기 바꾸기", "폭에 맞추기": "폭 맞춤",
  "기본 도구 상자 접기/펴기": "기본 도구 상자",
};
const TOP = ["파일", "편집", "보기", "입력", "서식", "쪽", "표", "도구", "AI", "도움말"];
const leaves = (items) => Array.from(items).flatMap((item) => item.submenu ? leaves(item.submenu) : item.type === "separator" ? [] : [item]);
const labelOf = (item) => item.label || item.role;
// rhwp(한글 문서 화면)에서만 켜지는 항목: [이름, 명령, 보이기만 하는 단축키]
const rhwpItems = [["편집 용지…", "page:setup", "F7"], ["모양 복사", "edit:formatCopy", "Alt+C"], ["찾아가기…", "edit:goto", "Alt+G"],
  ["조판 부호", "view:ctrl-mark"], ["문단 부호", "view:para-mark"], ["글상자", "insert:textbox"], ["수식…", "insert:equation"],
  ["문자표…", "insert:symbols", "Alt+F10"], ["하이퍼링크…", "insert:hyperlink"], ["책갈피…", "insert:bookmark"], ["각주", "insert:footnote"], ["미주", "insert:endnote"],
  ["스타일…", "format:styleDialog", "F6"], ["배분 정렬", "align:distribute"], ["문단 번호/글머리표 모양…", "format:numberShape"], ["한 수준 증가", "list:levelIncrease"], ["한 수준 감소", "list:levelDecrease"],
  ["쪽 테두리/배경…", "page:border"], ["머리말", "page:header-create"], ["꼬리말", "page:footer-create"], ["쪽 번호 넣기", "page:insert-field-pagenum"], ["새 번호로 시작…", "page:newNumber"],
  ["단 나누기", "page:columnBreak"], ["다단…", "page:columns", "CmdOrCtrl+Alt+Enter"], ["셀 높이를 같게", "table:cell-height-equal"], ["셀 너비를 같게", "table:cell-width-equal"],
  // 1.6.0: rhwp에 있던 개체 명령을 메뉴에 이었다
  ["도형…", "insert:shape"], ["오른쪽으로 돌리기", "picture:rotateRight"], ["왼쪽으로 돌리기", "picture:rotateLeft"], ["좌우 뒤집기", "picture:flipH"], ["상하 뒤집기", "picture:flipV"],
  ["개체 묶기", "picture:group"], ["개체 풀기", "picture:ungroup"], ["캡션 넣기", "picture:caption"], ["차트 데이터 편집…", "insert:chart-data-edit"]];
// 두 형식 모두 되는 항목: 메뉴를 누르면 이 명령이 문서 화면으로 간다
const bothFormats = ["save", "saveAs", "exportPdf", "print", "edit:undo", "edit:redo", "edit:selectAll", "edit:find", "edit:replace",
  "zoom:in", "zoom:out", "zoom:reset", "zoom:width", "zoom:page", "view:toolbox", "insert:table", "insert:image", "insert:chart", "insert:lineBreak",
  "format:charShape", "format:paraShape", "format:bold", "format:italic", "format:underline", "format:strike", "format:grow", "format:shrink",
  "align:left", "align:center", "align:right", "align:justify", "format:indent", "format:outdent", "list:bullet", "list:number",
  "picture:props", "picture:inline", "picture:front", "picture:behind", "picture:delete", "picture:bringFront", "picture:forward", "picture:backward", "picture:sendBack", "insert:pageBreak",
  "table:props", "table:border-each", "table:rowBefore", "table:rowAfter", "table:colBefore", "table:colAfter", "table:deleteRow", "table:deleteCol",
  "table:merge", "table:split", "table:padding:normal", "table:padding:roomy", "table:padding:wide", "table:delete",
  "edit:fillFields", "doc:check", "insert:design", "ai:log", "ai:skills", "view:legacyHwpx", "help:shortcuts"];

test("Windows 메뉴는 한글과 같은 차례(+AI) 10개이고 옛 메뉴의 항목·단축키가 모두 남아 있다", () => {
  const { template } = menuFor("win32", true, { rhwp: true });
  assert.deepEqual(Array.from(template, (item) => item.label), TOP);
  const all = leaves(template);
  const oldLeaves = leaves(original.win32).filter((item) => labelOf(item) !== "최근 파일 없음");
  for (const old of oldLeaves) {
    const label = RENAMED[labelOf(old)] || labelOf(old);
    const found = all.filter((item) => labelOf(item) === label);
    assert.ok(found.length, `옛 항목 "${labelOf(old)}"이 메뉴에 없다`);
    if (old.accelerator) assert.ok(found.some((item) => item.accelerator === old.accelerator), `${label}의 단축키 ${old.accelerator}`);
  }
  // 메뉴 이름에 설명(괄호 속 안내)을 붙이지 않는다
  for (const item of all) assert.doesNotMatch(String(labelOf(item)), /\(.*(고른|Ctrl|위아래|한글 표).*\)/, labelOf(item));
  assert.equal(all.find((item) => item.label === "굵게").registerAccelerator, false, "편집기가 Ctrl+B를 직접 받는다");
});

test("메뉴 항목은 문서 화면에 명령을 보낸다 (두 형식 모두 되는 것)", () => {
  const { template, sent } = menuFor("win32", true, { rhwp: false });
  // 앱 동작(새 문서·탭 닫기 등)은 이 시험의 actions에 없다. 문서 화면으로 가는 명령만 모은다
  for (const item of leaves(template)) if (item.click && item.enabled !== false && !item.role) { try { item.click({ checked: true }); } catch { /* 앱 동작 */ } }
  for (const command of bothFormats) assert.ok(sent.includes(command), `${command}을 보내는 메뉴가 없다`);
});

test("한글 문서 전용 항목은 Word 문서에서 흐리게, 한글 문서에서 명령을 보내고 단축키는 보이기만 한다", () => {
  for (const rhwp of [false, true]) {
    const { template, sent } = menuFor("win32", true, { rhwp, showControlCodes: true, showParagraphMarks: false });
    const all = leaves(template);
    for (const [label, command, accelerator] of rhwpItems) {
      const items = all.filter((entry) => entry.label === label);
      assert.ok(items.length, label);
      for (const item of items) {
        assert.equal(item.enabled, rhwp, `${label}은 한글 문서 화면에서만 켜진다`);
        if (accelerator) { assert.equal(item.accelerator, accelerator); assert.equal(item.registerAccelerator, false, `${label}: 편집기가 직접 받는다`); }
        if (rhwp) item.click();
      }
      if (rhwp) assert.ok(sent.includes(command), command);
    }
    assert.equal(all.find((item) => item.label === "조판 부호").checked, true);
    assert.equal(all.find((item) => item.label === "문단 부호").checked, false);
    assert.equal(all.find((item) => item.label === "조판 부호").type, "checkbox");
  }
});

test("AI 메뉴는 편집 메뉴들 뒤(도움말 앞)에 있고 연결·끊기·열기가 모두 닿는다", () => {
  const called = [];
  const names = ["connectClaude", "connectClaudeCode", "connectChatGPT", "connectCodex", "chooseAiFolders", "openClaudeCode", "openCodex", "disconnectClaude", "disconnectClaudeCode", "disconnectChatGPT", "disconnectCodex"];
  let template;
  const Menu = { buildFromTemplate(value) { template = value; return value; }, setApplicationMenu() {} };
  const context = { module: { exports: {} }, process: { platform: "win32", env: {} }, require(name) { return name === "electron" ? { Menu, app: { name: "kodocs", isPackaged: true } } : path; } };
  vm.runInNewContext(fs.readFileSync(new URL("../desktop/main/menu.cjs", import.meta.url), "utf8"), context);
  context.module.exports.buildMenu({ recentFiles: [], claudeConnected: true, claudeCodeConnected: true, openaiConfigured: true, actions: { send() {}, ...Object.fromEntries(names.map((name) => [name, () => called.push(name)])) } });
  const labels = Array.from(template, (item) => item.label);
  assert.equal(labels.indexOf("AI"), labels.indexOf("도구") + 1);
  const ai = template.find((item) => item.label === "AI").submenu;
  // 위노트 가족 공통 점검(scripts/ai-smoke.cjs)이 이 이름으로 찾는다
  for (const label of ["Codex 열기", "Codex 연결 끊기", "ChatGPT Desktop 연결 끊기"]) assert.ok(ai.some((item) => item.label === label), label);
  for (const item of ai) if (item.click && item.enabled !== false) { try { item.click(); } catch { /* send 없음 */ } }
  assert.deepEqual([...called].sort(), [...names].sort());
});

test("Mac은 앱·윈도우 시스템 메뉴를 더하고 끝내기는 앱 메뉴에 둔다", () => {
  const { template } = menuFor("darwin");
  assert.deepEqual(Array.from(template, (item) => item.label), ["kodocs", ...TOP.slice(0, -1), "윈도우", "도움말"]);
  assert.ok(template[0].submenu.some((item) => item.role === "quit"));
  assert.ok(!leaves(template.slice(1)).some((item) => item.role === "quit"));
  // Mac의 Cmd+F1은 화면 미러링이라 기본 도구 상자에 단축키를 두지 않는다
  assert.equal(leaves(template).find((item) => item.label === "기본 도구 상자").accelerator, undefined);
});

test("여백 표시의 기본값·체크 상태·설정 저장과 재시작 복원", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kodocs-shell-settings-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const settings = createSettings(dir);
  assert.equal(settings.get("showMarginGuides"), true);
  const menu = menuFor("win32", false);
  const item = menu.template.find((entry) => entry.label === "보기").submenu.find((entry) => entry.label === "여백 표시");
  assert.equal(item.type, "checkbox"); assert.equal(item.checked, false);
  item.click({ checked: true }); assert.deepEqual(menu.margins, [true]);
  settings.set("showMarginGuides", false);
  assert.equal(createSettings(dir).get("showMarginGuides"), false);
  fs.writeFileSync(path.join(dir, "settings.json"), JSON.stringify({ showMarginGuides: "false" }));
  assert.equal(createSettings(dir).get("showMarginGuides"), true);
});
