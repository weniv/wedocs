// AI가 이미 넣은 그림을 보고(list_pictures) 고치고(set_picture) 지운다(delete_picture). HWPX·DOCX 같은 인자·같은 결과.
// 고친 문서를 저장해 다시 읽고(HWPX는 rhwp로도 열어) 그림이 남는지·바뀐 값이 그대로인지 본다.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { HwpDocument, initSync } from "@rhwp/core";
import { HwpxDocument } from "../desktop/hwpx/package.js";
import { runCommand as runHwpx } from "../desktop/hwpx/commands.js";
import { DocxDocument } from "../desktop/docx/package.js";
import { createBlankDocument as blankDocx } from "../desktop/docx/blank.js";
import { fillBlankDocument as fillDocx } from "../desktop/docx/ops.js";
import { runCommand as runDocx } from "../desktop/docx/commands.js";
import { sampleDocument, SAMPLE_MARKDOWN, TINY_PNG } from "./helpers.mjs";

initSync({ module: fs.readFileSync(new URL(import.meta.resolve("@rhwp/core/rhwp_bg.wasm"))) });

const FORMATS = {
  hwpx: { make: () => sampleDocument(), reload: (doc) => HwpxDocument.load(doc.toBytes()), run: runHwpx },
  docx: { make: () => { const doc = blankDocx({ title: "시험" }); fillDocx(doc, SAMPLE_MARKDOWN); return DocxDocument.load(doc.toBytes()); }, reload: (doc) => DocxDocument.load(doc.toBytes()), run: runDocx },
};

for (const [name, format] of Object.entries(FORMATS)) {
  test(`${name}: list_pictures·set_picture·delete_picture로 넣은 그림을 보고 고치고 지운다`, () => {
    const doc = format.make();
    const run = (command, args = {}) => format.run(doc, command, args);
    const blocks = Number(run("document_info").text.match(/블록 (\d+)개/)[1]);
    assert.equal(run("list_pictures").text, "이 문서에는 그림이 없어요.");

    const first = run("insert_image", { data: TINY_PNG, after: 1 });
    assert.match(first.text, /그림 1번/);
    const second = run("insert_image", { data: TINY_PNG, after: 1, width_mm: 20 });
    assert.match(second.text, /그림 [12]번/);
    const listing = run("list_pictures").text;
    assert.match(listing, /^그림 2개/);
    assert.match(listing, /그림 1: 블록 \d+, 글자처럼, 폭 [\d.]+mm × 높이 [\d.]+mm/);

    // 크기: 폭만 주면 높이는 비율대로
    const size = (n) => run("list_pictures").text.split("\n").find((line) => line.startsWith(`그림 ${n}:`)).match(/폭 ([\d.]+)mm × 높이 ([\d.]+)mm/).slice(1).map(Number);
    const [w0, h0] = size(1);
    const widened = run("set_picture", { picture: 1, width_mm: 50 });
    assert.match(widened.text, /그림 1을\(를\) 고쳤어요/);
    const [w, h] = size(1);
    assert.ok(Math.abs(w - 50) < 0.2 && Math.abs(h - (50 * h0) / w0) < 0.3, `폭 50이면 높이는 비율대로: ${w}×${h} (처음 ${w0}×${h0})`);

    // 배치: 글 앞으로 띄우고 자리를 준다 → 글자처럼으로 되돌린다
    run("set_picture", { picture: 1, wrap: "front", x_mm: 12, y_mm: 5 });
    assert.match(run("list_pictures").text, /그림 1: .*글 앞으로.*자리 x 12mm y 5mm/);
    run("set_picture", { picture: 1, wrap: "behind" });
    assert.match(run("list_pictures").text, /그림 1: .*글 뒤로.*자리 x 12mm y 5mm/, "자리는 그대로");
    run("set_picture", { picture: 1, wrap: "inline" });
    assert.match(run("list_pictures").text, /그림 1: .*글자처럼, 폭 50mm/);

    // 거절: 인자 없음·글자처럼에 자리·없는 번호·숫자 아님
    for (const [args, message] of [[{ picture: 1 }, /바꿀 것을 주세요/], [{ picture: 1, x_mm: 3 }, /띄운 그림/], [{ picture: 9, width_mm: 10 }, /그림 9이\(가\) 없어요/],
      [{ picture: 0, width_mm: 10 }, /그림 번호/], [{ picture: 1, width_mm: -3 }, /0보다/], [{ picture: 1, wrap: "side" }, /inline.*front.*behind/]]) {
      assert.throws(() => run("set_picture", args), message);
    }

    // 저장했다 다시 읽어도 바뀐 값이 남는다
    const again = format.reload(doc);
    assert.match(format.run(again, "list_pictures").text, /^그림 2개/);
    assert.match(format.run(again, "list_pictures").text, /그림 1: .*글자처럼, 폭 50mm/);

    // 지우기: 그림만 있던 문단도 함께 사라져 블록 수가 원래대로
    const removed = run("delete_picture", { picture: 1 });
    assert.match(removed.text, /그림 1을\(를\) 지웠어요/);
    assert.match(run("list_pictures").text, /^그림 1개/);
    run("delete_picture", { picture: 1 });
    assert.equal(run("list_pictures").text, "이 문서에는 그림이 없어요.");
    assert.equal(Number(run("document_info").text.match(/블록 (\d+)개/)[1]), blocks, "그림 문단이 남지 않는다");
    assert.throws(() => run("delete_picture", { picture: 1 }), /그림이 없어요/);
    assert.equal(format.reload(doc).text(), doc.text());
  });
}

test("hwpx: 고친 그림이 든 문서를 rhwp가 연다 (크기·배치를 바꿔도 깨지지 않는다)", () => {
  const doc = sampleDocument();
  runHwpx(doc, "insert_image", { data: TINY_PNG, after: 1, width_mm: 30 });
  runHwpx(doc, "set_picture", { picture: 1, width_mm: 80, wrap: "front", x_mm: 20, y_mm: 10 });
  runHwpx(doc, "set_picture", { picture: 1, wrap: "inline" });
  const rhwp = new HwpDocument(doc.toBytes());
  try { assert.ok(rhwp.pageCount() >= 1); } finally { rhwp.free(); }
});

test("docx: 표 칸 안의 그림도 번호가 붙고 지울 수 있다 (칸의 마지막 문단은 남는다)", () => {
  const doc = blankDocx({ title: "시험" });
  fillDocx(doc, "표 앞\n\n| 이름 | 직인 |\n| --- | --- |\n| 홍길동 | (인) |");
  runDocx(doc, "insert_image", { data: TINY_PNG, table: 1, row: 2, col: 2, width_mm: 15 });
  assert.match(runDocx(doc, "list_pictures").text, /그림 1: 표 칸 안\(블록 \d+\), 글자처럼/);
  runDocx(doc, "delete_picture", { picture: 1 });
  assert.equal(runDocx(doc, "list_pictures").text, "이 문서에는 그림이 없어요.");
  assert.match(DocxDocument.load(doc.toBytes()).text(), /\(인\)/);
});
