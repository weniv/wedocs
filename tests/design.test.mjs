// 디자인 조각: 인자 확인, 두 형식에 넣기·저장 뒤 다시 읽기, 맨 앞 넣기, 앞뒤 간격, 사람이 쓰는 창의 글 풀기
import test from "node:test";
import assert from "node:assert/strict";
import { FORMATS } from "../desktop/formats.js";
import { DESIGN_FORMS, DESIGN_KINDS, designFromForm, planDesign } from "../desktop/common/design.js";
import { findAll } from "../desktop/common/xml.js";

const SPECS = {
  cover: { kind: "cover", title: "교육 계획", subtitle: "2027년", note: "2026. 12.\n○○기관" },
  title: { kind: "title", title: "교육 계획", note: "2026. 12. 17." },
  heading: { kind: "heading", number: "Ⅰ", title: "추진 배경" },
  summary: { kind: "summary", title: "요약", lines: ["첫째 <줄> & 기호", "둘째 **줄**"] },
  numbers: { kind: "numbers", items: [{ title: "120명", text: "인원" }, { title: "12회", text: "횟수" }] },
  steps: { kind: "steps", items: [{ title: "준비", text: "조사\n선정" }, { title: "교육" }, { title: "점검", text: "공유" }] },
  schedule: { kind: "schedule", columns: ["1월", "2월", "3월"], rows: [{ title: "조사", from: 1 }, { title: "교육", from: 2, to: 3 }] },
};
const setup = async (id, text = "첫 문단\n둘째 문단") => {
  const format = FORMATS[id], doc = await format.createBlank();
  const run = (name, args = {}) => format.runCommand(doc, name, args).text;
  run("insert_content", { markdown: text, plain: true, after: 0 });
  return { format, doc, run };
};

for (const id of ["hwpx", "docx"]) {
  test(`디자인 조각 (${id}): 일곱 가지가 들어가고 저장했다 다시 읽어도 글이 그대로다`, async () => {
    for (const [kind, spec] of Object.entries(SPECS)) {
      const { format, doc, run } = await setup(id);
      assert.match(run("insert_design", { ...spec, after: 1 }), new RegExp(`'${DESIGN_KINDS[kind]}' 조각을 넣었어요`));
      const again = await format.load(await doc.toBytes()), read = (name, args = {}) => format.runCommand(again, name, args).text;
      const text = read("read_document", { table: 1 });
      for (const cell of planDesign(spec).cells) for (const line of cell.text.split("\n")) assert.ok(text.includes(line), `${kind}: ${line}`);
      const whole = read("read_document");
      assert.ok(whole.indexOf("첫 문단") < whole.indexOf("표 1") && whole.indexOf("표 1") < whole.indexOf("둘째 문단"), kind);
      assert.match(read("check_document", { style: "general" }), /점검 결과/);
    }
  });

  test(`디자인 조각 (${id}): after 0은 문서 맨 앞이고 용지 설정은 하나로 남는다`, async () => {
    const { format, doc, run } = await setup(id);
    const before = run("document_info").split("\n").filter((line) => /용지|여백/.test(line));
    run("insert_design", { ...SPECS.title, after: 0 });
    run("insert_design", { ...SPECS.cover, after: 0 });
    const again = await format.load(await doc.toBytes());
    const lines = format.runCommand(again, "read_document", {}).text.split("\n");
    assert.match(lines[0], /^\[1\] 표 1/);
    assert.ok(lines.findIndex((line) => line.includes("○○기관")) < lines.findIndex((line) => line.includes("첫 문단")));
    assert.deepEqual(format.runCommand(again, "document_info", {}).text.split("\n").filter((line) => /용지|여백/.test(line)), before);
    if (id === "hwpx") assert.equal(findAll(again.sections[0].xml.root, "hp:secPr").length, 1);
  });

  test(`디자인 조각 (${id}): 앞뒤 글과 빈 줄 하나로 떨어지고, 이미 빈 줄이면 더하지 않는다`, async () => {
    const { run } = await setup(id);
    run("insert_design", { ...SPECS.numbers, after: 1 });
    const kinds = () => run("read_document").split("\n").filter((line) => /^\[\d+\]/.test(line)).map((line) => (/표 \d/.test(line) ? "표" : /빈 문단/.test(line) ? "빈" : "글"));
    assert.deepEqual(kinds().slice(0, 5), ["글", "빈", "표", "빈", "글"]);
    run("insert_design", { ...SPECS.steps, after: 4 });
    assert.deepEqual(kinds().slice(0, 7), ["글", "빈", "표", "빈", "표", "빈", "글"]);
  });

  test(`디자인 조각 (${id}): 잘못된 부탁은 문서를 건드리지 않는다`, async () => {
    const { format, doc } = await setup(id);
    const before = format.runCommand(doc, "read_document", {}).text;
    for (const bad of [{ kind: "없음" }, {}, { kind: "title" }, { kind: "numbers", items: [{ title: "1" }] }, { kind: "summary", lines: [] }, { kind: "heading", title: 3 },
      { kind: "schedule", columns: ["1월", "2월"], rows: [{ title: "가", from: 2, to: 1 }] }, { kind: "schedule", columns: ["1월", "2월"], rows: [{ title: "가", from: 3 }] }, { ...SPECS.title, after: 99 }]) {
      assert.throws(() => format.runCommand(doc, "insert_design", bad), (error) => error.name === "Error" && /[가-힣]/.test(error.message), JSON.stringify(bad));
      assert.equal(format.runCommand(doc, "read_document", {}).text, before);
    }
  });

  test(`새 표의 열 너비 비율 (${id})`, async () => {
    const { run } = await setup(id);
    run("insert_table", { rows: [["가", "나"]], widths: [1, 4] });
    assert.throws(() => run("insert_table", { rows: [["가", "나"]], widths: [1] }), /열 수\(2\)/);
    assert.throws(() => run("insert_table", { rows: [["가", "나"]], widths: [1, 99] }), /2% 이상/);
    run("set_table_cells", { table: 1, cells: [{ row: 1, col: 1, format: { font: "함초롬돋움" } }] });
    assert.throws(() => run("set_table_cells", { table: 1, cells: [{ row: 1, col: 1, format: { font: " " } }] }), /글꼴 이름/);
  });
}

test("쪽 경계에서 나누지 않기: HWPX는 표 설정, DOCX는 '다음 문단과 함께'", async () => {
  const hwpx = await setup("hwpx"), docx = await setup("docx");
  hwpx.run("insert_design", SPECS.steps);
  assert.equal(findAll(hwpx.doc.sections[0].xml.root, "hp:tbl")[0].attrs.pageBreak, "NONE");
  docx.run("insert_design", SPECS.steps);
  const rows = findAll(docx.doc.body, "w:tr");
  assert.ok(findAll(rows[0], "w:p").every((p) => findAll(p, "w:keepNext").length === 1));
  assert.equal(findAll(rows[1], "w:keepNext").length, 0);
  assert.ok(rows.every((row) => findAll(row, "w:cantSplit").length === 1));
});

test("디자인 조각 창: 보기 글이 모두 그대로 쓸 수 있고, 이름으로 적은 기간을 칸 번호로 바꾼다", () => {
  for (const kind of Object.keys(DESIGN_KINDS)) assert.equal(designFromForm(kind, Object.fromEntries(DESIGN_FORMS[kind].fields.map(([key, , sample]) => [key, sample]))).kind, kind);
  assert.deepEqual(designFromForm("schedule", { columns: "1월, 2월, 3월", rows: "교육 | 2월 | 3월\n공유 | 3월" }).rows, [{ title: "교육", from: 2, to: 3 }, { title: "공유", from: 3, to: 3 }]);
  assert.equal(designFromForm("numbers", { items: "1,200만 원 | 예산\n3회 | 횟수" }).items[0].title, "1,200만 원");
  assert.equal(designFromForm("steps", { items: "준비 | 조사 / 선정\n끝 | 2026/2027" }).items[0].text, "조사\n선정");
  assert.throws(() => designFromForm("schedule", { columns: "1월, 2월", rows: "교육 | 5월" }), /기간에 없어요/);
});

test("표지 제목이 길면 가운데 띄어쓰기에서 두 줄로 나눈다", () => {
  const titleOf = (title) => planDesign({ kind: "cover", title }).cells[0].text;
  assert.equal(titleOf("2027년 인공지능 활용 교육 운영 계획서"), "2027년 인공지능 활용\n교육 운영 계획서");
  assert.equal(titleOf("교육 운영 계획(안)"), "교육 운영 계획(안)");
  assert.equal(titleOf("2027년\\n교육 계획"), "2027년\n교육 계획", "글자로 온 \\n도 줄바꿈으로 읽는다");
  assert.equal(titleOf("첫 줄을\n손으로 나눈 아주 긴 제목이에요"), "첫 줄을\n손으로 나눈 아주 긴 제목이에요");
});

test("핵심 숫자는 칸에 한 줄로 들어가게 글자를 함께 줄인다", () => {
  const sizes = (...titles) => planDesign({ kind: "numbers", items: titles.map((title) => ({ title })) }).cells.filter((cell) => cell.row === 1).map((cell) => cell.format.size);
  assert.deepEqual(sizes("120명", "12회"), [20, 20]);
  const four = sizes("120명", "주 5시간", "12회", "1,200만 원");
  assert.ok(four[0] < 20 && four[0] >= 14 && new Set(four).size === 1, String(four));
});

test("흑백 인쇄: 조각의 색은 모두 무채색이고 왼쪽 세로 띠가 없다", () => {
  for (const spec of Object.values(SPECS)) for (const { format } of planDesign(spec).cells) {
    for (const [, r, g, b] of JSON.stringify(format).matchAll(/#([0-9A-F]{2})([0-9A-F]{2})([0-9A-F]{2})/g)) assert.ok(r === g && g === b);
    assert.ok(!(format.border?.left?.width_mm > 0.2));
  }
});
