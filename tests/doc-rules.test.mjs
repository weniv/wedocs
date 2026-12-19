// 문서 점검(check_document): 심어 둔 실수는 찾고, 멀쩡한 글은 건드리지 않는다.
import test from "node:test";
import assert from "node:assert/strict";
import { checkOutline, koreanNumber, numberToKorean } from "../desktop/common/docRules.js";
import { DEFAULT_FORMAT, FORMATS } from "../desktop/formats.js";

const lines = (source) => source.split("\n").map((text, index) => ({ kind: "text", block: index + 1, text }));
const table = (rows, extra = {}) => ({ kind: "table", block: 1, table: 1, caption: "", cells: rows.flatMap((row, r) => row.map((text, c) => ({ row: r, col: c, rowSpan: 1, colSpan: 1, text, nested: false }))), ...extra });
const rules = (source, style) => checkOutline(typeof source === "string" ? lines(source) : source, { style }).map((item) => `${item.level}:${item.rule}`);

test("금액: 숫자와 한글을 서로 바꾼다", () => {
  for (const [number, korean] of [[113560, "일십일만삼천오백육십"], [100000000, "일억"], [3000000, "삼백만"], [10001, "일만일"], [0, "영"]]) {
    assert.equal(numberToKorean(number), korean);
    assert.equal(koreanNumber(korean), number);
  }
  assert.equal(koreanNumber("백만"), 1000000);
  assert.equal(koreanNumber("가나"), null);
  assert.deepEqual(rules("금113,560원(금일십일만삼천오백육십원)"), []);
  assert.deepEqual(rules("금113,560원(금일십일만삼천오백원)"), ["error:금액"]);
  assert.deepEqual(rules("일금 1,000,000원정(일금 백만원정)"), []);
  assert.deepEqual(rules("12,34원"), ["error:쉼표"]);
});

test("날짜: 요일, 없는 날짜, 거꾸로 된 기간을 찾고 해를 넘기는 기간은 넘어간다", () => {
  assert.deepEqual(rules("2026. 12. 21.(월)~12. 23.(수) 14:00~16:00"), []);
  assert.deepEqual(rules("2026. 12. 21.(화)"), ["error:요일"]);
  assert.deepEqual(rules("2026. 12. 21.(월)~12. 23.(목)"), ["error:요일"]);
  assert.deepEqual(rules("2026년 12월 21일 화요일"), ["error:요일"]);
  assert.deepEqual(rules("2026. 2. 30."), ["error:날짜"]);
  assert.deepEqual(rules("2026. 12. 30.(수)~1. 2.(토)"), []);
  assert.deepEqual(rules("2026. 12. 23.~2026. 12. 21."), ["error:기간"]);
  assert.deepEqual(rules("14:00~13:00"), ["check:시각"]);
  assert.deepEqual(rules("총무과-1234, 버전 1.2.3, 비율 3:40, 전화 02-123-4567"), []);
});

test("번호: 빠지거나 겹친 번호를 찾고 새 목록·붙임·날짜는 넘어간다", () => {
  assert.deepEqual(rules("1. 가\n  가. 나\n  다. 라\n2. 마"), ["check:번호"]);
  assert.deepEqual(rules("1. 가\n2. 나\n2. 다"), ["error:번호"]);
  assert.deepEqual(rules("1. 가\n2. 나\n3. 다\n1. 새 목록\n2. 이어서"), []);
  assert.deepEqual(rules("1. 가\n2. 나\n붙임  1. 계획서 1부.\n      2. 신청서 1부.  끝."), []);
  assert.deepEqual(rules("1. 가\n3. 2.(월)까지 낸다\n2. 나"), []);
  assert.deepEqual(rules("1. 가\n  1) 나\n  2) 다\n2. 라", "official"), ["check:항목 차례"]);
  // 항목이 하나뿐이면 번호를 붙이지 않는다 (공문만)
  assert.deepEqual(rules("1. 가\n  가. 나\n2. 다\n붙임  1. 계획서 1부.  끝.", "official"), ["check:항목 번호", "check:항목 번호"]);
  assert.deepEqual(rules("1. 가\n  가. 나\n2. 다"), []);
});

test("표: 곱셈과 합계를 세고 단위·소계·부가세가 든 표는 잘못 걸지 않는다", () => {
  const head = ["구분", "수량", "단가(원)", "금액(원)"];
  assert.deepEqual(rules([table([head, ["교재", "10", "5,000", "50,000"], ["다과", "20", "3,000", "60,000"], ["합계", "", "", "110,000"]])]), []);
  assert.deepEqual(rules([table([head, ["교재", "10", "5,000", "60,000"], ["다과", "20", "3,000", "60,000"], ["합계", "", "", "110,000"]])]), ["error:셈", "error:셈"]);
  assert.deepEqual(rules([table([["구분", "수량", "단가(원)", "금액(천원)"], ["교재", "10", "5,000", "50"]])]), []);
  assert.deepEqual(rules([table([["구분", "금액"], ["합계", "300"], ["가", "100"], ["나", "200"]])]), []);
  assert.deepEqual(rules([table([["구분", "금액"], ["가", "100"], ["나", "200"], ["소계", "300"], ["다", "50"], ["라", "60"], ["소계", "110"], ["합계", "410"]])]), []);
  assert.deepEqual(rules([table([["구분", "금액"], ["가", "100"], ["나", "200"], ["부가세", "30"], ["합계", "320"]])]), []);
});

test("맞는 글을 틀렸다고 하지 않고, 긴 공백에서 멈추지 않는다", () => {
  assert.deepEqual(rules([table([["강사료", "100"], ["교재비", "200"], ["다과", "300"], ["합계", "600"]])]), []);
  assert.deepEqual(rules([table([["강사료", "100"], ["교재비", "200"], ["합계", "400"]])]), ["error:셈"]);
  assert.deepEqual(rules([table([["구분", "2025년", "2026년"], ["가", "10", "20"], ["나", "30", "40"], ["합계", "40", "60"]])]), []);
  assert.deepEqual(rules([table([["구분", "2025", "2026"], ["가", "10", "20"], ["나", "30", "40"], ["합계", "40", "60"]])]), []);
  assert.deepEqual(rules([table([["강의", "인원", "시간", "단가", "금액"], ["기초", "1", "4", "250,000", "250,000"]])]), ["check:셈"]);
  assert.deepEqual(rules("1,2,3개 중에서 고르고 10,20,30명씩 나눈다"), []);
  assert.deepEqual(rules("예산 10,00원"), ["error:쉼표"]);
  assert.deepEqual(rules("문서번호 2026-3-5 관련", "official"), []);
  const started = performance.now(), gap = " ".repeat(5000);
  for (const text of [`100원(${gap}`, `금${gap}100${gap}원${gap}`, `끝${gap}x`, `붙${gap}임${gap}`, `2026.${gap}3.${gap}`, `오전${gap}9`, `1.${gap}`, `[${gap}`, "100원(일".repeat(2000), "2026. 3. 2.~".repeat(2000)]) rules(text, "official");
  assert.ok(performance.now() - started < 3000, `${Math.round(performance.now() - started)}ms`);
});

test("공문: 날짜·시각 표기, 붙임, 끝 표시는 official에서만 본다", () => {
  const good = "수신  내부결재\n제목  계획\n1. 일시: 2026. 12. 21.(월) 14:00\n2. 장소: 회의실\n붙임  1. 계획서 1부.\n      2. 신청서 1부.  끝.";
  assert.deepEqual(rules(good, "official"), []);
  assert.deepEqual(rules("2026-12-21 오후 2시 30분", "general"), []);
  const [date, time] = checkOutline(lines("2026-12-21 오후 2시 30분"), { style: "official" });
  assert.match(date.message, /2026\. 12\. 21\./); assert.match(time.message, /14:30/);
  assert.deepEqual(rules("수신  내부결재\n제목  계획\n내용입니다.", "official"), ["check:끝 표시"]);
  assert.deepEqual(rules("수신  내부결재\n내용  끝.\n붙임  계획서 1부.", "official"), ["error:끝 표시"]);
  assert.deepEqual(rules("수신  내부결재\n내용 끝.", "official"), ["check:끝 표시"]);
  assert.deepEqual(rules("붙임: 계획서", "official").sort(), ["check:붙임", "check:붙임"]);
});

test("빈자리: 채우지 않은 자리는 찾고 이름을 가린 글은 넘어간다", () => {
  assert.deepEqual(rules("담당자 ○○○, 장소 [장소 입력]"), ["check:빈자리"]);
  assert.deepEqual(rules("김○○ 주무관이 맡는다"), []);
});

test("보고서: 표 제목과 표 안의 표를 본다", () => {
  const rows = [["가", "나"], ["1", "2"], ["3", "4"]];
  assert.deepEqual(rules([table(rows)], "report"), ["check:표 제목"]);
  assert.deepEqual(rules([table(rows, { caption: "표 1. 현황" })], "report"), []);
  assert.deepEqual(rules([...lines("표 1. 현황"), { ...table(rows), block: 2 }], "report"), []);
  // insert_design 일정표(● 표시)는 표 제목 점검에서 뺀다
  assert.deepEqual(rules([table([["할 일", "1월", "2월"], ["조사", "●", ""], ["교육", "", "●"]])], "report"), []);
  // ●를 표시로 쓴 일반 비교표는 글이 섞여 있어 그대로 점검한다
  assert.deepEqual(rules([table([["항목", "A안", "B안"], ["비용", "●", "높음"], ["속도", "○", "●"]])], "report"), ["check:표 제목"]);
  const nested = table(rows); nested.cells[3].nested = true;
  assert.ok(rules([nested], "report").includes("check:표 안의 표"));
});

test("check_document: HWPX와 DOCX에서 같은 결과를 내고 문서를 바꾸지 않는다", () => {
  const results = Object.values(FORMATS).map((format) => {
    const doc = format.createBlank();
    format.fillBlank(doc, "수신  내부결재\n1. 일시: 2026. 12. 21.(화)\n\n| 구분 | 수량 | 단가 | 금액 |\n| --- | --- | --- | --- |\n| 교재 | 10 | 5,000 | 60,000 |\n", { plain: true });
    const before = format.runCommand(doc, "read_document", {}).text, result = format.runCommand(doc, "check_document", { style: "official" });
    assert.equal(result.edited, false);
    assert.equal(format.runCommand(doc, "read_document", {}).text, before);
    assert.throws(() => format.runCommand(doc, "check_document", { style: "nope" }), /style/);
    return result.text;
  });
  assert.ok(DEFAULT_FORMAT);
  assert.match(results[0], /틀린 것 2개/);
  assert.equal(results[0], results[1]);
});
