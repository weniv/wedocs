// 압축 폭탄: 작은 zip이 풀면 수백 MB가 되는 문서는 풀기 전에 거절한다
import test from "node:test";
import assert from "node:assert/strict";
import { zipSync } from "fflate";
import { DocxDocument } from "../desktop/docx/package.js";
import { HwpxDocument } from "../desktop/hwpx/package.js";
import { unzipLimits } from "../desktop/common/zipLimits.js";
import { createBlankDocument as blankDocx } from "../desktop/docx/blank.js";
import { sampleDocument } from "./helpers.mjs";

/** 중앙 디렉터리의 '풀었을 때 크기'를 거짓으로 고친 zip (실제로 풀면 작지만 한도 검사는 이 값을 본다) */
const claimSize = (bytes, size) => {
  const out = Uint8Array.from(bytes), view = new DataView(out.buffer);
  for (let i = 0; i < out.length - 4; i++) if (view.getUint32(i, true) === 0x02014b50) view.setUint32(i + 24, size, true);
  return out;
};

test("압축 해제 크기 한도: 항목·합계가 한도를 넘으면 푸는 도중 끊고 넘었다고 알린다", () => {
  const limits = unzipLimits({ maxEntry: 100, maxTotal: 150 });
  assert.equal(limits.filter({ originalSize: 80 }), true);
  assert.throws(() => limits.filter({ originalSize: 80 }));
  assert.equal(limits.exceeded(), true);
  assert.throws(() => unzipLimits({ maxEntry: 10 }).filter({ originalSize: 11 }));
});

test("압축 폭탄 DOCX·HWPX는 '너무 커서 열 수 없어요'로 거절하고 보통 문서는 그대로 열린다", () => {
  const docx = blankDocx({ title: "시험" }).toBytes(), hwpx = sampleDocument().toBytes();
  assert.ok(DocxDocument.load(docx) && HwpxDocument.load(hwpx));
  assert.throws(() => DocxDocument.load(claimSize(docx, 300 * 1024 * 1024)), { code: "TOO_LARGE", message: /너무 커서/ });
  assert.throws(() => HwpxDocument.load(claimSize(hwpx, 300 * 1024 * 1024)), { code: "TOO_LARGE", message: /너무 커서/ });
  // 항목마다는 한도 안이어도 합계가 넘으면 거절한다
  const many = zipSync(Object.fromEntries(Array.from({ length: 4 }, (_, i) => [`f${i}.xml`, new Uint8Array(10)])));
  assert.throws(() => DocxDocument.load(claimSize(many, 200 * 1024 * 1024)), { code: "TOO_LARGE" });
});
