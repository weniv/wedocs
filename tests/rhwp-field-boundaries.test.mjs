import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { HwpDocument, initSync } from "@rhwp/core";
import { unzipSync, zipSync } from "fflate";
import { HwpxDocument } from "../desktop/hwpx/package.js";
import { listFields } from "../desktop/hwpx/ops.js";
import { findAll } from "../desktop/common/xml.js";

initSync({ module: fs.readFileSync(new URL(import.meta.resolve("@rhwp/core/rhwp_bg.wasm"))) });
const bytes = fs.readFileSync(new URL("./fixtures/rhwp-paste-field-outside.hwpx", import.meta.url));
const original = HwpxDocument.load(bytes);
const originalField = listFields(original)[0];
const prefixes = [
  ["Hangul and emoji", "가😀"],
  ["supplementary character", "𝄞x"],
  ["combining character", "e\u0301"],
  ["joined emoji", "👩‍💻"],
  ["Hangul", "한글"],
];

// An outside prefix must stay in the body and out of the field after saving.
// Check the actual bundled WASM and fresh Native parsing in both formats;
// HWPX also has an independent XML text/field oracle.
for (const method of ["insertText", "replaceBodyTextLocal"]) {
  for (const [label, prefix] of prefixes) {
    for (const format of ["hwp", "hwpx"]) {
      test(`native field boundary: ${method}, ${label}, ${format}`, () => {
        const doc = new HwpDocument(bytes);
        let reopened;
        try {
          doc.convertToEditable(); doc.clearActiveField();
          const initialText = JSON.parse(doc.getTextFileUnicode());
          const result = JSON.parse(method === "insertText"
            ? doc.insertText(0, 0, 0, prefix)
            : doc.replaceBodyTextLocal(0, 0, 0, 0, prefix));
          assert.equal(result.ok, true);
          assert.equal(JSON.parse(doc.getTextFileUnicode()), prefix + initialText, "the prefix reaches the exact body position");
          const liveFields = JSON.parse(doc.getFieldList());
          assert.equal(liveFields.length, 1);
          assert.equal(JSON.parse(doc.getFieldValue(liveFields[0].fieldId)).value, originalField.text);

          const saved = format === "hwp" ? doc.exportHwp() : doc.exportHwpx();
          reopened = new HwpDocument(saved); reopened.convertToEditable();
          assert.equal(JSON.parse(reopened.getTextFileUnicode()), prefix + initialText, "fresh Native retains the exact Unicode body");
          const fields = JSON.parse(reopened.getFieldList());
          assert.equal(fields.length, 1);
          assert.equal(JSON.parse(reopened.getFieldValue(fields[0].fieldId)).value, originalField.text, "saved prefix stays outside the field");
          if (format === "hwpx") {
            const xml = HwpxDocument.load(saved), xmlFields = listFields(xml);
            assert.equal(xml.text(), prefix + original.text());
            assert.equal(xmlFields.length, 1);
            assert.equal(xmlFields[0].text, originalField.text);
          }
        } finally {
          reopened?.free(); doc.free();
        }
      });
    }
  }
}

function nestedFieldBytes() {
  const entries = unzipSync(bytes);
  const section = "Contents/section0.xml";
  let xml = new TextDecoder().decode(entries[section]);
  const close = "</hp:fieldBegin></hp:ctrl>";
  const start = xml.indexOf("<hp:ctrl><hp:fieldBegin ");
  const end = xml.indexOf(close, start) + close.length;
  assert.ok(start >= 0 && end > start);
  const begin = xml.slice(start, end);
  assert.match(begin, /\bid="1"/);
  const inner = begin.replace(/\bid="1"/, 'id="9001"');
  xml = xml.slice(0, end) + inner + xml.slice(end);
  const endControl = xml.match(/<hp:ctrl><hp:fieldEnd\b[^>]*beginIDRef="1"[^>]*\/><\/hp:ctrl>/)?.[0];
  assert.ok(endControl);
  xml = xml.replace(endControl, endControl.replace('beginIDRef="1"', 'beginIDRef="9001"') + endControl);
  entries[section] = new TextEncoder().encode(xml);
  return zipSync(entries, { level: 0, mtime: new Date("2000-01-01T00:00:00Z") });
}

for (const at of [0, 5]) for (const format of ["hwp", "hwpx"]) {
  test(`native nested field: active inner at ${at}, ${format}`, () => {
    const doc = new HwpDocument(nestedFieldBytes());
    let reopened;
    try {
      doc.convertToEditable();
      const initialText = JSON.parse(doc.getTextFileUnicode());
      assert.equal(JSON.parse(doc.getFieldList()).length, 2);
      assert.equal(doc.setActiveField(0, 0, at), true);
      assert.equal(JSON.parse(doc.getFieldInfoAt(0, 0, at)).fieldId, 9001, "the inner field is actually active");
      assert.equal(JSON.parse(doc.insertText(0, 0, at, "XYZ")).ok, true);
      const expectedText = initialText.slice(0, at) + "XYZ" + initialText.slice(at);
      const expectedField = at === 0 ? "XYZ" + originalField.text : originalField.text + "XYZ";
      assert.equal(JSON.parse(doc.getTextFileUnicode()), expectedText);
      for (const field of JSON.parse(doc.getFieldList())) assert.equal(JSON.parse(doc.getFieldValue(field.fieldId)).value, expectedField);
      const saved = format === "hwp" ? doc.exportHwp() : doc.exportHwpx();
      reopened = new HwpDocument(saved); reopened.convertToEditable();
      assert.equal(JSON.parse(reopened.getTextFileUnicode()), expectedText);
      const fields = JSON.parse(reopened.getFieldList());
      assert.equal(fields.length, 2, "both fields survive saving");
      assert.deepEqual(fields.map(field => field.fieldId).sort((a, b) => a - b), [1, 9001]);
      for (const field of fields) assert.equal(JSON.parse(reopened.getFieldValue(field.fieldId)).value, expectedField, "inner input stays inside its ancestor");
      if (format === "hwpx") {
        const xml = HwpxDocument.load(saved), xmlFields = listFields(xml);
        assert.equal(xml.text(), original.text().slice(0, at) + "XYZ" + original.text().slice(at));
        assert.equal(xmlFields.length, 2);
        for (const field of xmlFields) assert.equal(field.text, expectedField);
      }
    } finally { reopened?.free(); doc.free(); }
  });
}

function bookmarkedFieldBytes() {
  const entries = unzipSync(bytes), section = "Contents/section0.xml";
  const xml = new TextDecoder().decode(entries[section]);
  const close = "</hp:fieldBegin></hp:ctrl>";
  assert.equal(xml.split(close).length, 2, "one field begins in this fixture");
  entries[section] = new TextEncoder().encode(xml.replace(close, `${close}<hp:ctrl><hp:bookmark name="BOUNDARY-CONTROL"/></hp:ctrl>`));
  return zipSync(entries, { level: 0, mtime: new Date("2000-01-01T00:00:00Z") });
}

const chunkCases = [
  ["one chunk", ["abcdef"]],
  ["twelve keys", Array.from("abcdefghijkl")],
  ["two chunks", ["abcdef", "ghijkl"]],
  ["Unicode keys", ["가", "😀", "𝄞", "x"]],
];
// A control beside BEGIN must retain its own slot on every subsequent input.
// Save and reopen after each key to catch damage hidden by the live field range.
for (const bookmark of [false, true]) for (const method of ["insertText", "replaceBodyTextLocal"]) {
  for (const [label, chunks] of chunkCases) for (const format of ["hwp", "hwpx"]) {
    test(`native repeated field boundary: bookmark=${bookmark}, ${method}, ${label}, ${format}`, () => {
      const doc = new HwpDocument(bookmark ? bookmarkedFieldBytes() : bytes);
      try {
        doc.convertToEditable(); doc.clearActiveField();
        const initialText = JSON.parse(doc.getTextFileUnicode());
        let prefix = "", at = 0;
        for (const chunk of chunks) {
          assert.equal(JSON.parse(method === "insertText"
            ? doc.insertText(0, 0, at, chunk)
            : doc.replaceBodyTextLocal(0, 0, at, 0, chunk)).ok, true);
          prefix += chunk; at += Array.from(chunk).length;
          assert.equal(JSON.parse(doc.getTextFileUnicode()), prefix + initialText);
          const live = JSON.parse(doc.getFieldList());
          assert.equal(live.length, 1);
          assert.equal(JSON.parse(doc.getFieldValue(live[0].fieldId)).value, originalField.text);
          const saved = format === "hwp" ? doc.exportHwp() : doc.exportHwpx();
          const reopened = new HwpDocument(saved);
          try {
            reopened.convertToEditable();
            assert.equal(JSON.parse(reopened.getTextFileUnicode()), prefix + initialText);
            const fields = JSON.parse(reopened.getFieldList());
            assert.equal(fields.length, 1);
            assert.equal(JSON.parse(reopened.getFieldValue(fields[0].fieldId)).value, originalField.text, `field survives ${at} input characters`);
          } finally { reopened.free(); }
          if (format === "hwpx") {
            const xml = HwpxDocument.load(saved), fields = listFields(xml);
            assert.equal(xml.text(), prefix + original.text());
            assert.equal(fields.length, 1);
            assert.equal(fields[0].text, originalField.text);
            assert.equal(findAll(xml.sections[0].xml.root, "hp:bookmark").length, bookmark ? 1 : 0, "the independent control is retained");
          }
        }
      } finally { doc.free(); }
    });
  }
}

for (const bookmark of [false, true]) for (const edge of ["inside", "active-start", "active-end", "inactive-end"]) {
  for (const format of ["hwp", "hwpx"]) {
    test(`native field follow-up: bookmark=${bookmark}, ${edge}, ${format}`, () => {
      const doc = new HwpDocument(bookmark ? bookmarkedFieldBytes() : bytes);
      let reopened;
      try {
        doc.convertToEditable(); doc.clearActiveField();
        const initialText = JSON.parse(doc.getTextFileUnicode());
        assert.equal(JSON.parse(doc.insertText(0, 0, 0, "A")).ok, true);
        const at = edge === "inside" ? 2 : edge === "active-start" ? 1 : 6;
        if (edge.startsWith("active-")) {
          assert.equal(doc.setActiveField(0, 0, at), true);
          assert.equal(JSON.parse(doc.getFieldInfoAt(0, 0, at)).fieldId, 1);
        } else doc.clearActiveField();
        assert.equal(JSON.parse(doc.insertText(0, 0, at, "B")).ok, true);
        const before = "A" + initialText;
        const expectedText = before.slice(0, at) + "B" + before.slice(at);
        const expectedField = edge === "inside" ? "FBIELD" : edge === "active-start" ? "BFIELD" : edge === "active-end" ? "FIELDB" : "FIELD";
        assert.equal(originalField.text, "FIELD", "the synthetic fixture has known ASCII boundaries");
        assert.equal(JSON.parse(doc.getTextFileUnicode()), expectedText);
        const live = JSON.parse(doc.getFieldList());
        assert.equal(live.length, 1);
        assert.equal(JSON.parse(doc.getFieldValue(live[0].fieldId)).value, expectedField);
        const saved = format === "hwp" ? doc.exportHwp() : doc.exportHwpx();
        reopened = new HwpDocument(saved); reopened.convertToEditable();
        assert.equal(JSON.parse(reopened.getTextFileUnicode()), expectedText);
        const fields = JSON.parse(reopened.getFieldList());
        assert.equal(fields.length, 1);
        assert.equal(JSON.parse(reopened.getFieldValue(fields[0].fieldId)).value, expectedField);
        if (format === "hwpx") {
          const xml = HwpxDocument.load(saved), fields = listFields(xml);
          const beforeXml = "A" + original.text();
          assert.equal(xml.text(), beforeXml.slice(0, at) + "B" + beforeXml.slice(at));
          assert.equal(fields.length, 1);
          assert.equal(fields[0].text, expectedField);
          assert.equal(findAll(xml.sections[0].xml.root, "hp:bookmark").length, bookmark ? 1 : 0);
        }
      } finally { reopened?.free(); doc.free(); }
    });
  }
}

for (const bookmark of [false, true]) for (const value of ["VALUE", "x", "longer field value", "", "가😀𝄞"]) {
  for (const format of ["hwp", "hwpx"]) {
    test(`native field value after prefix: bookmark=${bookmark}, ${JSON.stringify(value)}, ${format}`, () => {
      const doc = new HwpDocument(bookmark ? bookmarkedFieldBytes() : bytes);
      let reopened;
      try {
        doc.convertToEditable(); doc.clearActiveField();
        const initialText = JSON.parse(doc.getTextFileUnicode());
        assert.equal(initialText.startsWith(originalField.text), true);
        assert.equal(JSON.parse(doc.insertText(0, 0, 0, "A")).ok, true);
        assert.equal(JSON.parse(doc.setFieldValue(1, value)).ok, true);
        // The Native text-file API displays the guide for an empty field;
        // field values and literal XML still contain an empty string.
        const expectedText = "A" + (value || "guide") + initialText.slice(originalField.text.length);
        assert.equal(JSON.parse(doc.getTextFileUnicode()), expectedText);
        const live = JSON.parse(doc.getFieldList());
        assert.equal(live.length, 1);
        assert.equal(live[0].startCharIdx, 1);
        assert.equal(live[0].endCharIdx, 1 + Array.from(value).length);
        assert.equal(JSON.parse(doc.getFieldValue(live[0].fieldId)).value, value);
        const saved = format === "hwp" ? doc.exportHwp() : doc.exportHwpx();
        reopened = new HwpDocument(saved); reopened.convertToEditable();
        assert.equal(JSON.parse(reopened.getTextFileUnicode()), expectedText);
        const fields = JSON.parse(reopened.getFieldList());
        assert.equal(fields.length, 1);
        assert.equal(fields[0].startCharIdx, 1);
        assert.equal(fields[0].endCharIdx, 1 + Array.from(value).length);
        assert.equal(JSON.parse(reopened.getFieldValue(fields[0].fieldId)).value, value);
        if (format === "hwpx") {
          const xml = HwpxDocument.load(saved), fields = listFields(xml);
          assert.equal(xml.text(), "A" + value + original.text().slice(originalField.text.length));
          assert.equal(fields.length, 1);
          assert.equal(fields[0].text, value);
          assert.equal(findAll(xml.sections[0].xml.root, "hp:bookmark").length, bookmark ? 1 : 0);
        }
      } finally { reopened?.free(); doc.free(); }
    });
  }
}
