// AI가 문서를 읽을 때 (common/commands.js read_document): 빈 문단 묶기, 블록 경계에서 자르고 다음 from 알리기, 표 하나 칸 글 전체로 읽기
import test from "node:test";
import assert from "node:assert/strict";
import { READ_LIMIT, clippedTables, shapeReading } from "../desktop/common/commands.js";
import { runCommand as runHwpx } from "../desktop/hwpx/commands.js";
import { runCommand as runDocx } from "../desktop/docx/commands.js";
import { createBlankDocument as blankDocx } from "../desktop/docx/blank.js";
import { fillBlankDocument as fillDocx } from "../desktop/docx/ops.js";
import { DocxDocument } from "../desktop/docx/package.js";
import { sampleDocument } from "./helpers.mjs";

const LONG = "가나다라마바사아자차카타파하 ".repeat(30).trim();

test("읽기: 모양이 같은 빈 문단이 셋 이상 이어지면 한 줄로 묶는다", () => {
  const text = ["[1] (10pt) (빈 문단)", "[2] (10pt) (빈 문단)", "[3] (10pt) (빈 문단)", "[4] 제목", "[5] (빈 문단)", "[6] (빈 문단)", "[7] (12pt) (빈 문단)", "[8] (빈 문단)"].join("\n");
  assert.equal(shapeReading(text), ["[1~3] (10pt) (빈 문단 3개)", "[4] 제목", "[5] (빈 문단)", "[6] (빈 문단)", "[7] (12pt) (빈 문단)", "[8] (빈 문단)"].join("\n"));
  assert.equal(shapeReading("", { from: 9, total: 4 }), "블록 9이(가) 없어요 (전체 4블록).");
});

test("읽기: 길면 블록 경계에서 자르고 이어 읽을 from을 알린다 (표 칸 줄은 블록과 함께)", () => {
  const lines = [];
  for (let i = 1; i <= 40; i += 1) {
    lines.push(`[${i}] ${"글".repeat(90)}`);
    if (i % 10 === 0) lines.push(`    (1,1) 칸 ${i}`);
  }
  const shaped = shapeReading(lines.join("\n"), { from: 1, total: 120, maxChars: 1000 });
  const shown = shaped.split("\n");
  const last = Number(shaped.match(/블록 1~(\d+)까지만 보여요/)[1]);
  assert.match(shaped, new RegExp(`\\(전체 120블록\\)\\. 이어서 읽으려면 from: ${last + 1}을 주세요\\.$`));
  assert.ok(shaped.length < 1200);
  assert.equal(shown.filter((line) => /^\[\d+\]/.test(line)).length, last, "보인 블록 수와 마지막 번호가 맞는다");
  const tenth = shown.findIndex((line) => line.startsWith("[10] "));
  assert.ok(tenth >= 0 && shown[tenth + 1] === "    (1,1) 칸 10", "표 칸 줄을 블록에서 떼어 놓지 않는다");
});

test("읽기: 실제 문서에서 칸 글이 잘린 표를 알려 주고 table로 그 표의 칸 글 전체를 읽는다 (HWPX·DOCX)", () => {
  const markdown = `# 신청서\n\n| 구분 | 내용 |\n| --- | --- |\n| 이름 | 홍길동 |\n| 의견 | ${LONG} |\n\n끝`;
  const hwpx = sampleDocument(markdown);
  const read = runHwpx(hwpx, "read_document", {}).text;
  assert.match(read, /\(3,2\) .*…/);
  assert.match(read, /※ 칸 글이 길어 잘렸거나 안쪽 표가 있는 표: 표 1\. read_document에 table: 번호를 주면/);
  assert.deepEqual(clippedTables(read), [1]);
  const table = runHwpx(hwpx, "read_document", { table: 1 }).text;
  assert.match(table, /^표 1 \(3행 × 2열, 블록 2\)/);
  assert.ok(table.includes(`(3,2)\n  ${LONG}`), "칸 글을 자르지 않는다");
  assert.throws(() => runHwpx(hwpx, "read_document", { table: 5 }), /표 5이\(가\) 없어요/);

  const blank = blankDocx({ title: "시험" });
  fillDocx(blank, markdown);
  const docx = DocxDocument.load(blank.toBytes());
  assert.match(runDocx(docx, "read_document", {}).text, /표 1\. read_document에 table/);
  assert.ok(runDocx(docx, "read_document", { table: 1 }).text.includes(`(3,2)\n  ${LONG}`));
});

test("읽기: 한 번에 돌려주는 글은 AI 앱 한도 안이다", () => {
  const markdown = Array.from({ length: 900 }, (_, i) => `${i + 1}번째 문단입니다. ${"내용 ".repeat(12)}`).join("\n\n");
  const doc = sampleDocument(markdown);
  const first = runHwpx(doc, "read_document", {}).text;
  assert.ok(first.length <= READ_LIMIT + 200, `${first.length}`);
  const next = Number(first.match(/from: (\d+)을 주세요/)[1]);
  const second = runHwpx(doc, "read_document", { from: next }).text;
  assert.ok(second.startsWith(`[${next}] `), "이어 읽기는 그 블록부터");
});

test("MCP: 어떤 도구 결과든 AI 앱 한도를 넘으면 줄 경계에서 자르고 알린다", async () => {
  const { createRequire } = await import("node:module");
  const { capOutput } = createRequire(import.meta.url)("../desktop/mcp/server.cjs");
  assert.equal(capOutput("짧은 결과"), "짧은 결과");
  const long = Array.from({ length: 3000 }, (_, i) => `■ 줄 ${i} ${"가".repeat(20)}`).join("\n");
  const capped = capOutput(long);
  assert.ok(capped.length < 24200);
  assert.match(capped, /\n… 결과가 길어 앞부분만 보여요 \(전체 [\d,]+자\)/);
  assert.ok(capped.split("\n").at(-2).startsWith("■ 줄 "), "줄 중간에서 자르지 않는다");
  // 도구마다 좁혀 부르는 법을 알린다
  assert.match(capOutput(long, "read_document"), /본문은 같은 from·to 범위의 next_offset을 offset으로 이어 읽어 주세요\. 표는 table의 row_from·row_to로 행을 고르고 같은 조건의 next_offset을 이어 읽어 주세요\.$/);
  assert.match(capOutput(long, "find_text"), /path로 문서 하나만 찾거나, query를 더 길게 주어 좁혀 주세요\.$/);
  assert.match(capOutput(long, "document_info"), /범위\(path·from·to·table\)를 좁혀 다시 불러 주세요\.$/);
});
