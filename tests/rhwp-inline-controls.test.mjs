import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { HwpDocument, initSync } from "@rhwp/core";
import { unzipSync, zipSync } from "fflate";
import { HwpxDocument } from "../desktop/hwpx/package.js";
import { listFields } from "../desktop/hwpx/ops.js";
import { findAll } from "../desktop/common/xml.js";

initSync({ module: fs.readFileSync(new URL(import.meta.resolve("@rhwp/core/rhwp_bg.wasm"))) });
const fixtureBytes = fs.readFileSync(new URL("./fixtures/rhwp-paste-field-outside.hwpx", import.meta.url));
const encoder = new TextEncoder(), decoder = new TextDecoder();
const sectionName = "Contents/section0.xml";
const zip = entries => zipSync(entries, { level: 0, mtime: new Date("2000-01-01T00:00:00Z") });
const textOf = node => typeof node === "string" ? node : (node.children ?? []).map(textOf).join("");

// Synthetic FIELD + tail, with x at body offset5 and y at7. The leading
// variant moves only x before BEGIN: x@0, FIELD, ta, y@7, il. Its untouched
// field start is a valid ClickHere boundary target; x@5 has no such target.
function twoEquations(leading) {
  const entries = unzipSync(fixtureBytes);
  let xml = decoder.decode(entries[sectionName]);
  assert.equal(xml.split("<hp:t>abcdefghij</hp:t>").length, 2);
  entries[sectionName] = encoder.encode(xml.replace("<hp:t>abcdefghij</hp:t>", "<hp:t>tail</hp:t>"));
  const seed = new HwpDocument(zip(entries));
  let source;
  try {
    seed.convertToEditable(); seed.clearActiveField();
    assert.equal(JSON.parse(seed.getTextFileUnicode()), "FIELDtail");
    for (const [at, script] of [[5, "x"], [7, "y"]]) {
      assert.equal(JSON.parse(seed.insertEquation(0, 0, at, script, 1000, 0)).ok, true);
    }
    source = seed.exportHwpx();
  } finally { seed.free(); }
  if (!leading) return source;
  const rewritten = unzipSync(source);
  xml = decoder.decode(rewritten[sectionName]);
  const start = xml.indexOf("<hp:equation"), end = xml.indexOf("</hp:equation>", start) + "</hp:equation>".length;
  assert.ok(start >= 0 && end > start);
  const equation = xml.slice(start, end);
  assert.equal(findAll(HwpxDocument.load(source).sections[0].xml.root, "hp:equation").length, 2);
  xml = xml.slice(0, start) + xml.slice(end);
  const begin = "<hp:ctrl><hp:fieldBegin";
  assert.equal(xml.split(begin).length, 2);
  rewritten[sectionName] = encoder.encode(xml.replace(begin, equation + begin));
  return zip(rewritten);
}
const fixtures = new Map([false, true].map(leading => [leading, twoEquations(leading)]));

function nativeEquations(doc) {
  const positions = JSON.parse(doc.getControlTextPositions(0, 0));
  return JSON.parse(doc.getControls())
    .filter(control => control.ctrlId === "eqed" && control.list === 0 && control.para === 0)
    .sort((a, b) => a.controlIndex - b.controlIndex)
    .map(control => ({
      script: JSON.parse(doc.getEquationProperties(0, 0, control.controlIndex, -1, -1)).script,
      at: positions[control.controlIndex],
    }));
}
function nativeField(doc) {
  const fields = JSON.parse(doc.getFieldList());
  assert.equal(fields.length, 1, "the one synthetic field survives");
  const field = fields[0];
  assert.equal(field.fieldId, 1);
  const value = JSON.parse(doc.getFieldValue(field.fieldId)).value;
  assert.equal(value, field.value);
  return { value, start: field.startCharIdx, end: field.endCharIdx };
}

// Independent XML order oracle: count only actual body hp:t strings and
// record the equation before visiting its script. Control parameters, field
// guides, and equation scripts are not body characters or visible offsets.
function xmlEquations(document) {
  const paragraphs = findAll(document.sections[0].xml.root, "hp:p");
  assert.equal(paragraphs.length, 1);
  let at = 0;
  const equations = [];
  const visit = node => {
    if (!node || typeof node !== "object") return;
    if (node.name === "hp:equation") {
      const scripts = findAll(node, "hp:script");
      assert.equal(scripts.length, 1);
      equations.push({ script: textOf(scripts[0]), at });
    } else if (node.name === "hp:t") at += Array.from(textOf(node)).length;
    else if (node.name !== "hp:ctrl") for (const child of node.children ?? []) visit(child);
  };
  visit(paragraphs[0]);
  return equations;
}

// Raw APIs use paragraph text offsets. Moving one raw character past x also
// passes the following body character. insertTextLogical counts x as one slot,
// so its next position is immediately after x at the same body text boundary.
// Keep these contracts distinct; never infer expected text from mutated output.
for (const method of ["insertText", "replaceBodyTextLocal", "insertTextLogical"]) {
  for (const leading of [false, true]) for (const after of [false, true]) {
    test(`native inline equations: ${method}, field-start target=${leading}, ${after ? "after" : "before"} first equation`, () => {
      const doc = new HwpDocument(fixtures.get(leading));
      try {
        doc.convertToEditable(); doc.clearActiveField();
        const first = leading ? 0 : 5;
        assert.deepEqual(nativeEquations(doc), [{ script: "x", at: first }, { script: "y", at: 7 }], "both distinct controls start at independent positions");
        assert.equal(JSON.parse(doc.getTextFileUnicode()), "FIELDtail");
        assert.deepEqual(nativeField(doc), { value: "FIELD", start: 0, end: 5 });
        const logical = method === "insertTextLogical";
        const textAt = first + (logical ? 0 : Number(after));
        const expectedText = "FIELDtail".slice(0, textAt) + "A" + "FIELDtail".slice(textAt);
        const expectedEquations = [{ script: "x", at: first + Number(!after) }, { script: "y", at: 8 }];
        const expectedField = leading && (!after || logical)
          ? { value: "FIELD", start: 1, end: 6 }
          : leading ? { value: "FAIELD", start: 0, end: 6 }
            : { value: "FIELD", start: 0, end: 5 };
        const inputAt = first + Number(after);
        const result = method === "replaceBodyTextLocal"
          ? doc.replaceBodyTextLocal(0, 0, inputAt, 0, "A")
          : doc[method](0, 0, inputAt, "A");
        assert.equal(JSON.parse(result).ok, true);
        assert.equal(JSON.parse(doc.getTextFileUnicode()), expectedText, "the API-specific body position is preserved");
        assert.deepEqual(nativeField(doc), expectedField, "outside prefixes and inside characters keep their exact membership");
        assert.deepEqual(nativeEquations(doc), expectedEquations, "inserting around x also shifts the later y exactly once");
        for (const format of ["hwp", "hwpx"]) {
          const saved = format === "hwp" ? doc.exportHwp() : doc.exportHwpx();
          const reopened = new HwpDocument(saved);
          try {
            reopened.convertToEditable();
            assert.equal(JSON.parse(reopened.getTextFileUnicode()), expectedText, `${format}: fresh body`);
            assert.deepEqual(nativeField(reopened), expectedField, `${format}: fresh field`);
            assert.deepEqual(nativeEquations(reopened), expectedEquations, `${format}: fresh equation scripts/order/positions`);
          } finally { reopened.free(); }
          if (format === "hwpx") {
            const xml = HwpxDocument.load(saved), fields = listFields(xml);
            assert.equal(xml.text(), expectedText, "HWPX: independent body parser");
            assert.equal(fields.length, 1);
            assert.equal(fields[0].text, expectedField.value, "HWPX: independent field parser");
            assert.deepEqual(xmlEquations(xml), expectedEquations, "HWPX: independent XML equation order and body offsets");
          }
        }
      } finally { doc.free(); }
    });
  }
}

// Replacing the field text must relocate the later inline slots without moving
// BEGIN past its value. A preceding ordinary character is a positive control:
// the same setter must work with and without a non-field prefix.
for (const value of ["VALUE", "x", "longer field value", "가😀𝄞"]) {
  for (const prefix of ["", "A"]) {
    test(`native inline field setter: ${JSON.stringify(value)}, prefix=${JSON.stringify(prefix)}`, () => {
      const doc = new HwpDocument(fixtures.get(false));
      try {
        doc.convertToEditable(); doc.clearActiveField();
        if (prefix) assert.equal(JSON.parse(doc.insertText(0, 0, 0, prefix)).ok, true);
        assert.deepEqual(nativeField(doc), { value: "FIELD", start: prefix.length, end: prefix.length + 5 });
        assert.equal(JSON.parse(doc.setFieldValue(1, value)).ok, true);
        const fieldEnd = prefix.length + Array.from(value).length;
        const expectedText = prefix + value + "tail";
        const expectedField = { value, start: prefix.length, end: fieldEnd };
        const expectedEquations = [{ script: "x", at: fieldEnd }, { script: "y", at: fieldEnd + 2 }];
        assert.equal(JSON.parse(doc.getTextFileUnicode()), expectedText, "live setter body");
        assert.deepEqual(nativeField(doc), expectedField, "live setter membership");
        assert.deepEqual(nativeEquations(doc), expectedEquations, "live setter moves each later equation by the length difference");
        const savedStates = [];
        for (const format of ["hwp", "hwpx"]) {
          const saved = format === "hwp" ? doc.exportHwp() : doc.exportHwpx();
          const reopened = new HwpDocument(saved);
          try {
            reopened.convertToEditable();
            savedStates.push({ format, text: JSON.parse(reopened.getTextFileUnicode()), field: nativeField(reopened), equations: nativeEquations(reopened) });
          } finally { reopened.free(); }
          if (format === "hwpx") {
            const xml = HwpxDocument.load(saved), fields = listFields(xml);
            savedStates.push({ format: "independent HWPX", text: xml.text(), fieldValues: fields.map(field => field.text), equations: xmlEquations(xml) });
          }
        }
        // Collect both saved formats before asserting, so a red run preserves
        // evidence of HWP and HWPX failure instead of stopping at the first one.
        assert.deepEqual(savedStates, [
          { format: "hwp", text: expectedText, field: expectedField, equations: expectedEquations },
          { format: "hwpx", text: expectedText, field: expectedField, equations: expectedEquations },
          { format: "independent HWPX", text: expectedText, fieldValues: [value], equations: expectedEquations },
        ], "a fresh parser retains the exact setter value, body and both inline controls");
      } finally { doc.free(); }
    });
  }
}
