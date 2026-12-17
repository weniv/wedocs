import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { unzipSync } from "fflate";
import { DocxDocument } from "../desktop/docx/package.js";
import { runCommand } from "../desktop/docx/commands.js";
import { docxToDoc, docToDocx } from "../desktop/renderer/editor/docx/convert.js";
import { createStore } from "../desktop/renderer/editor/store.js";
import { TINY_PNG } from "./helpers.mjs";

test("DOCX edit clone: XML·서식 캐시는 독립적이고 기존 PM 서식 번호·그림 버퍼는 유지한다", () => {
  const doc = DocxDocument.load(fs.readFileSync(new URL("./fixtures/word-sample.docx", import.meta.url)));
  const store = createStore(), pm = docxToDoc(doc, store);
  docToDocx(pm, doc, store);
  const original = unzipSync(doc.toBytes({ touch: false }));
  const styles = {
    chars: doc.header.charPrIds().map((id) => doc.header.charPr(id)),
    paragraphs: doc.header.paraPrIds().map((id) => doc.header.paraPr(id)),
    fills: doc.header.borderFillIds().map((id) => doc.header.borderFill(id)),
  };
  const candidate = doc.cloneForEdit();
  assert.notEqual(candidate, doc);
  assert.notEqual(candidate.document.root, doc.document.root);
  assert.notEqual(candidate.header, doc.header);
  assert.deepEqual(candidate.header.charPrIds().map((id) => candidate.header.charPr(id)), styles.chars);
  assert.deepEqual(candidate.header.paraPrIds().map((id) => candidate.header.paraPr(id)), styles.paragraphs);
  assert.deepEqual(candidate.header.borderFillIds().map((id) => candidate.header.borderFill(id)), styles.fills);
  for (const [id, entry] of doc.binData) assert.equal(candidate.files.get(entry.path), doc.files.get(entry.path), id);
  runCommand(candidate, "insert_image", { after: 1, data: TINY_PNG });
  runCommand(candidate, "insert_content", { after: 1, markdown: "# 복제 문서 제목\n\n1. 새 목록\n2. 둘째 목록" });
  runCommand(candidate, "format_text", { find: "누리집", bold: true });
  assert.equal(doc.binData.size + 1, candidate.binData.size);
  assert.notEqual(candidate.text(), doc.text());
  const untouched = unzipSync(doc.toBytes({ touch: false }));
  assert.deepEqual(Object.keys(untouched).sort(), Object.keys(original).sort());
  for (const name of Object.keys(original)) assert.deepEqual(untouched[name], original[name], name);
  // 새 명령을 commit한 뒤에도 기존 PM/Undo에 보관된 번호와 원래 XML을 해석할 수 있다.
  Object.assign(doc, candidate);
  docToDocx(pm, doc, store);
  const restored = docxToDoc(doc, createStore());
  assert.equal(restored.textContent, pm.textContent);
  for (const [index, style] of styles.chars.entries()) assert.deepEqual(doc.header.charPr(index), style);
});

test("편집기 store: 실패한 변환의 임시 XML과 구역 설정만 버리고 기존 Undo 참조를 남긴다", () => {
  const store = createStore(), original = { name: "hp:ctrl", attrs: {}, children: [] };
  const key = store.put(original);
  store.sectionSettings[0] = [{ section: "원래 설정" }];
  const checkpoint = store.checkpoint();
  const discarded = store.put({ candidate: true });
  store.sectionSettings[0] = [{ section: "실패한 설정" }];
  store.sectionSettings[1] = [{ section: "새 구역" }];
  store.rollback(checkpoint);
  assert.equal(store.get(key), original);
  assert.equal(store.get(discarded), undefined);
  assert.deepEqual(store.sectionSettings, [[{ section: "원래 설정" }]]);
  const next = store.put({ committed: true });
  assert.equal(store.get(next).committed, true);
  assert.equal(store.get(key), original);
});
