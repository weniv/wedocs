// 합성/로컬 문서를 실제 코어로 왕복한다. 본문·그림·원래 파일 이름은 보고서에 쓰지 않는다.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import { execFileSync, spawnSync } from "node:child_process";
import { FORMATS } from "../desktop/formats.js";
import { parseXml } from "../desktop/common/xml.js";
import { lossCount } from "../desktop/renderer/rhwp/save.js";
import { createWebFixtures } from "./web-fixtures.mjs";
import { documentWithField, sampleDocument, TINY_PNG } from "../tests/helpers.mjs";
import * as hwpxOps from "../desktop/hwpx/ops.js";
import * as docxOps from "../desktop/docx/ops.js";

const root = fileURLToPath(new URL("../", import.meta.url));
const option = (key) => process.argv.find((value) => value.startsWith(`--${key}=`))?.slice(key.length + 3);
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
const normalize = (text) => text.normalize("NFC").replace(/\s+/g, " ").trim();
const TAGS = new Set(["tbl", "tc", "pic", "rect", "ellipse", "line", "equation", "fieldBegin", "fieldEnd", "bookmark", "header", "footer", "footNote", "endNote", "drawText", "ole", "video", "chart", "drawing", "txbxContent", "footnote", "endnote", "bookmarkStart", "bookmarkEnd", "object", "sdt", "secPr", "sectPr"]);
const sortedAttrs = (attrs, exclude = []) => Object.fromEntries(Object.entries(attrs || {}).filter(([key]) => !exclude.includes(key)).sort(([a], [b]) => a.localeCompare(b)));
const FIELD_ATTRIBUTES = new Set(["type", "name", "editable", "dirty", "zorder", "metaTag"]);
const FIELD_PARAMETERS = new Set(["Number", "Prop", "Author", "Command", "CreateDateTime", "ID", "MemoShapeIDRef", "Formula", "LastResult", "ResultFormat", "Direction", "HelpState", "Category", "DocOpenType", "Path", "TargetType"]);
const differenceCounts = (keys, count, known) => {
  const result = {};
  for (const key of keys) {
    const total = count(key);
    if (total) { const label = known.has(key) ? key : "other"; result[label] = (result[label] || 0) + total; }
  }
  return result;
};
const parameterRecord = (node) => {
  const type = node.name.split(":").at(-1), text = (node.children || []).filter((value) => typeof value === "string").join("");
  let value = text;
  if (type === "integerParam" && /^[+-]?\d+$/.test(text.trim())) value = BigInt(text.trim()).toString();
  return { type, attrs: sortedAttrs(node.attrs), value,
    children: (node.children || []).filter((item) => item && typeof item === "object" && item.name).map(parameterRecord).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))) };
};

const inspect = (bytes, format, marker = "") => {
  const doc = FORMATS[format].load(bytes), tags = {}, hashes = new Map(), used = new Set(), literal = [], names = [], rawFields = [];
  const hashOf = (file) => {
    if (!hashes.has(file)) hashes.set(file, digest(doc.files.get(file)));
    return hashes.get(file);
  };
  const walk = (node) => {
    if (!node || typeof node !== "object" || !node.name) return;
    const local = node.name.split(":").at(-1);
    if (TAGS.has(local)) tags[local] = (tags[local] || 0) + 1;
    if (local === "t") literal.push((node.children || []).filter((value) => typeof value === "string").join(""));
    if (["fieldBegin", "bookmark", "bookmarkStart"].includes(local)) {
      const name = node.attrs.name || node.attrs["w:name"];
      if (name) names.push(name);
    }
    if (local === "fieldBegin") rawFields.push({
      attrs: sortedAttrs(node.attrs, ["id", "fieldid"]),
      parameters: (node.children || []).filter((item) => item && typeof item === "object" && item.name?.split(":").at(-1) === "parameters")
        .flatMap((item) => (item.children || []).filter((child) => child && typeof child === "object" && child.name).map(parameterRecord))
        .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))),
    });
    for (const value of Object.values(node.attrs || {})) {
      const binary = doc.binData?.get(value);
      if (binary && doc.files.has(binary.path)) used.add(hashOf(binary.path));
    }
    for (const next of node.children || []) walk(next);
  };
  for (const [file, data] of [...doc.files.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    if (/\.xml$/i.test(file)) walk(parseXml(new TextDecoder().decode(data)).root);
    if (/^(?:BinData\/|word\/(?:media|embeddings)\/)/i.test(file)) hashOf(file);
  }
  const fullText = doc.text(), text = fullText.replace(marker, ""), literalText = literal.join("").replace(marker, "");
  if (format === "docx") for (const hash of hashes.values()) used.add(hash);
  const fieldRecords = (format === "hwpx" ? hwpxOps : docxOps).listFields(doc)
    .map((field) => ({ type: field.type || "", name: field.name || "", direction: field.direction || "", text: field.text || "" }));
  const fields = fieldRecords.map((field) => JSON.stringify(field)).sort();
  return { text, literalText, fields, fieldRecords, rawFields, names: names.sort(), markerPresent: !marker || fullText.includes(marker), tags, assets: new Set(hashes.values()), used };
};
const compare = (before, after) => {
  const decreased = Object.keys(before.tags).filter((tag) => (after.tags[tag] || 0) < before.tags[tag]);
  return {
    textEqual: before.text === after.text,
    normalizedTextEqual: normalize(before.text) === normalize(after.text),
    literalTextEqual: normalize(before.literalText) === normalize(after.literalText),
    fieldAndBookmarkNamesEqual: JSON.stringify(before.names) === JSON.stringify(after.names),
    fieldMetadataEqual: JSON.stringify(before.fields) === JSON.stringify(after.fields),
    rawFieldAttributesEqual: JSON.stringify(before.rawFields.map((field) => field.attrs).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)))) === JSON.stringify(after.rawFields.map((field) => field.attrs).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)))),
    rawFieldParametersEqual: JSON.stringify(before.rawFields.map((field) => field.parameters).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)))) === JSON.stringify(after.rawFields.map((field) => field.parameters).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)))),
    rawFieldAttributeDifferences: differenceCounts([...new Set(before.rawFields.flatMap((field) => Object.keys(field.attrs)))],
      (key) => before.rawFields.filter((field, index) => field.attrs[key] !== after.rawFields[index]?.attrs[key]).length, FIELD_ATTRIBUTES),
    rawFieldParameterDifferences: differenceCounts([...new Set(before.rawFields.flatMap((field) => field.parameters.map((param) => param.attrs.name || param.type)))],
      (key) => before.rawFields.filter((field, index) => JSON.stringify(field.parameters.filter((param) => (param.attrs.name || param.type) === key)) !== JSON.stringify(after.rawFields[index]?.parameters.filter((param) => (param.attrs.name || param.type) === key))).length, FIELD_PARAMETERS),
    fieldDifferences: Object.fromEntries(["type", "name", "direction", "text"].map((key) => [key, before.fieldRecords.filter((field, index) => field[key] !== after.fieldRecords[index]?.[key]).length])),
    insertedMarkerPresent: after.markerPresent,
    textCharactersBefore: before.text.length, textCharactersAfter: after.text.length,
    beforeTags: before.tags, afterTags: after.tags, decreasedTags: decreased,
    binaryAssetsBefore: before.assets.size, binaryAssetsAfter: after.assets.size,
    referencedBinaryBefore: before.used.size, referencedBinaryAfter: after.used.size,
    missingBinaryContent: [...before.assets].filter((hash) => !after.assets.has(hash)).length,
    missingReferencedBinaryContent: [...before.used].filter((hash) => !after.used.has(hash)).length,
  };
};

if (option("worker")) {
  const file = option("worker"), format = path.extname(file).slice(1).toLowerCase();
  let stage = "read", report = { format, phases: [] };
  try {
    const original = fs.readFileSync(file), originalHash = digest(original);
    report.sourceBytes = original.length;
    const initial = inspect(original, format);
    let rhwp;
    if (format === "hwpx") {
      const coreDir = option("core-dir") && path.resolve(option("core-dir"));
      rhwp = await import(coreDir ? pathToFileURL(path.join(coreDir, "rhwp.js")).href : "@rhwp/core");
      rhwp.initSync({ module: fs.readFileSync(coreDir ? path.join(coreDir, "rhwp_bg.wasm") : createRequire(import.meta.url).resolve("@rhwp/core/rhwp_bg.wasm")) });
    }
    const exportDocument = (bytes) => {
      if (format === "docx") return { bytes: FORMATS.docx.load(bytes).toBytes(), losses: 0 };
      const doc = new rhwp.HwpDocument(bytes);
      try {
        const output = doc.exportHwpxWithReport();
        try { return { bytes: output.takeBytes(), losses: lossCount(JSON.parse(output.contentLoss())) }; }
        finally { output.free(); }
      } finally { doc.free(); }
    };
    let current = original;
    const marker = `ROUNDTRIP-${randomUUID()}`;
    for (const phase of ["native-export", "ai-insert", "reopen-export"]) {
      stage = phase;
      if (phase === "ai-insert") {
        const doc = FORMATS[format].load(current);
        if (!FORMATS[format].runCommand(doc, "insert_content", { after: 0, markdown: marker }).edited) throw new Error("AI 삽입이 반영되지 않음");
        current = doc.toBytes();
      }
      const started = performance.now(), exported = exportDocument(current);
      current = exported.bytes;
      const result = { phase, elapsedMs: Math.round(performance.now() - started), outputBytes: current.length, reportedLosses: exported.losses,
        ...compare(initial, inspect(current, format, phase === "native-export" ? "" : marker)) };
      result.needsReview = !result.normalizedTextEqual || !result.literalTextEqual || !result.fieldAndBookmarkNamesEqual || !result.fieldMetadataEqual || !result.rawFieldAttributesEqual || !result.rawFieldParametersEqual || !result.insertedMarkerPresent || result.missingReferencedBinaryContent > 0 || result.decreasedTags.length > 0 || result.reportedLosses > 0;
      report.phases.push(result);
    }
    if (option("export")) { stage = "write-export"; fs.writeFileSync(option("export"), current, { flag: "wx" }); }
    report.originalUnchanged = originalHash === digest(fs.readFileSync(file));
    report.readable = true;
  } catch (error) { report = { ...report, readable: false, failedStage: stage, errorType: error.name }; }
  process.stdout.write(JSON.stringify(report));
} else {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "kodocs-roundtrip-"));
  const reportPath = path.resolve(option("report") || path.join(root, "scratch/rhwp-roundtrip-audit.json"));
  const corePackage = option("core-dir") ? path.resolve(option("core-dir"), "package.json") : path.join(root, "node_modules/@rhwp/core/package.json");
  const report = { startedAt: new Date().toISOString(), coreVersion: fs.existsSync(corePackage) ? JSON.parse(fs.readFileSync(corePackage, "utf8")).version : "candidate", cases: [] };
  try {
    const fixtures = createWebFixtures(temp).map(({ file }) => ({ file: file instanceof URL ? fileURLToPath(file) : file, source: "synthetic" }));
    const fields = path.join(temp, "누름틀.hwpx"), pictures = path.join(temp, "그림.hwpx");
    fs.writeFileSync(fields, documentWithField().toBytes());
    const pictured = sampleDocument("그림과 본문");
    hwpxOps.insertImage(pictured, { data: TINY_PNG });
    hwpxOps.insertImage(pictured, { data: TINY_PNG });
    fs.writeFileSync(pictures, pictured.toBytes());
    fixtures.push({ file: fields, source: "synthetic" }, { file: pictures, source: "synthetic" });
    if (option("local")) {
      const files = execFileSync("rg", ["--files", path.resolve(option("local")), "-g", "*.hwpx", "-g", "*.docx"], { encoding: "utf8" }).trim().split(/\r?\n/).filter(Boolean).sort();
      fixtures.push(...files.map((file) => ({ file, source: "local" })));
    }
    let exportDir;
    if (option("exports")) {
      fs.mkdirSync(path.resolve(option("exports")), { recursive: true });
      exportDir = fs.mkdtempSync(path.join(path.resolve(option("exports")), "run-"));
      report.exportsDirectory = exportDir;
    }
    for (const [index, entry] of fixtures.entries()) {
      const args = [fileURLToPath(import.meta.url), `--worker=${entry.file}`];
      if (exportDir) args.push(`--export=${path.join(exportDir, `case-${index + 1}${path.extname(entry.file)}`)}`);
      if (option("core-dir")) args.push(`--core-dir=${path.resolve(option("core-dir"))}`);
      const child = spawnSync(process.execPath, args, { timeout: 300000, maxBuffer: 2 * 1024 * 1024, windowsHide: true, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
      let result;
      try { result = JSON.parse(child.stdout); }
      catch { result = { readable: false, failedStage: "worker", errorType: child.error?.code || `EXIT_${child.status}` }; }
      report.cases.push({ id: index + 1, source: entry.source, ...result });
      fs.mkdirSync(path.dirname(reportPath), { recursive: true });
      fs.writeFileSync(reportPath, JSON.stringify(report, null, 2) + "\n");
      console.log(`case ${index + 1}/${fixtures.length}: ${result.format || "unknown"}, readable=${!!result.readable}, review=${result.phases?.some((phase) => phase.needsReview) ?? true}`);
    }
    report.finishedAt = new Date().toISOString();
    fs.writeFileSync(reportPath, JSON.stringify(report, null, 2) + "\n");
    if (report.cases.some((entry) => !entry.readable || !entry.originalUnchanged || entry.phases.some((phase) => phase.needsReview))) process.exitCode = 1;
  } finally {
    if (path.dirname(path.resolve(temp)) !== path.resolve(os.tmpdir())) throw new Error("임시 검사 폴더를 확인하지 못했어요.");
    fs.rmSync(temp, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
  }
}
