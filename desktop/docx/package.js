// DOCX 파일(zip) 하나를 읽고 쓴다.
//
// DOCX는 OOXML(ECMA-376, ISO/IEC 29500) WordprocessingML 묶음이다: [Content_Types].xml(파일 형식 목록),
// _rels/.rels(본문 자리), word/document.xml(본문), word/styles.xml(스타일), word/numbering.xml(목록 번호),
// word/theme/theme1.xml(테마 글꼴), word/_rels/document.xml.rels(그림·링크 등 연결), word/media/(그림).
// 고치지 않은 부분은 읽은 그대로 다시 넣는다. 읽은 XML도 처음 모양 그대로 다시 쓴다 (common/xml.js).
import { unzipSync, zipSync } from "fflate";
import { unzipLimits } from "../common/zipLimits.js";
import { readZipEntries, zipDocument } from "../common/zip.js";
import { child, cloneNode, elements, parseXml, serializeXml } from "../common/xml.js";
import { createDocxStyles } from "./styles.js";
import { createNumbering } from "./numbering.js";
import { bodyText } from "./text.js";

export const MIMETYPE = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
export const W_NS = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
export const R_NS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const REL_NS = "http://schemas.openxmlformats.org/package/2006/relationships";
const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/";
export const REL_TYPES = {
  officeDocument: `${REL}officeDocument`,
  styles: `${REL}styles`,
  numbering: `${REL}numbering`,
  theme: `${REL}theme`,
  image: `${REL}image`,
  hyperlink: `${REL}hyperlink`,
  footnotes: `${REL}footnotes`,
  endnotes: `${REL}endnotes`,
  settings: `${REL}settings`,
  core: "http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties",
};
const CONTENT_TYPES = {
  styles: "application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml",
  numbering: "application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml",
};

export class DocxError extends Error {
  constructor(message, code = "DOCX") {
    super(message);
    this.code = code;
  }
}

const utf8 = new TextDecoder("utf-8");
const encoder = new TextEncoder();
const readText = (bytes) => utf8.decode(bytes);

const IMAGE_TYPES = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  bmp: "image/bmp",
  tif: "image/tiff",
  tiff: "image/tiff",
  wmf: "image/x-wmf",
  emf: "image/x-emf",
  svg: "image/svg+xml",
};
export const imageMediaType = (ext) => IMAGE_TYPES[String(ext).toLowerCase()] || "application/octet-stream";

/** 이미 압축된 것(그림)은 다시 압축하지 않는다 */
const STORED = /\.(png|jpe?g|gif|zip)$/i;

/** 관계의 대상 경로: 그 관계를 가진 파일의 폴더 기준 (앞에 /면 묶음 맨 위 기준) */
const resolveTarget = (sourcePath, target) => {
  if (target.startsWith("/")) return target.slice(1);
  const parts = sourcePath.split("/").slice(0, -1);
  for (const piece of target.split("/")) {
    if (piece === "..") parts.pop();
    else if (piece && piece !== ".") parts.push(piece);
  }
  return parts.join("/");
};
/** 파일의 관계 파일 경로: word/document.xml → word/_rels/document.xml.rels */
const relsPathOf = (partPath) => {
  const parts = partPath.split("/");
  const name = parts.pop();
  return [...parts, "_rels", `${name}.rels`].filter(Boolean).join("/");
};
/** 경로 그대로 찾고, 없으면 대소문자를 가리지 않고 찾는다 (zip 안 이름이 다른 도구로 바뀐 파일) */
const findFile = (files, wanted) => {
  if (files.has(wanted)) return wanted;
  const lower = wanted.toLowerCase();
  for (const name of files.keys()) if (name.toLowerCase() === lower) return name;
  return null;
};

/**
 * DOCX 문서. load()로 만들고 toBytes()로 저장한다.
 * - files: zip 안의 파일 이름 → 바이트 (읽은 순서대로)
 * - document: word/document.xml 나무, body: w:body
 * - header: 글자 모양·문단 모양·스타일 (styles.js, HWPX header와 같은 모양으로 쓴다)
 * - numbering: 목록 번호 (numbering.js)
 * - binData: 그림 관계 id(rId) → { path, mediaType }
 */
export class DocxDocument {
  constructor() {
    this.files = new Map();
    this.parts = new Map(); // 읽어 둔 XML: 경로 → parseXml 결과 (저장할 때 다시 쓴다)
    this.peeked = new Map(); // 보이려고만 읽은 XML (다시 쓰지 않는다)
    this.documentPath = "word/document.xml";
    this.binData = new Map();
    this.header = null;
    this.numbering = null;
  }

  /** @param {Uint8Array} bytes */
  static load(bytes) {
    let entries;
    const limits = unzipLimits();
    try {
      entries = unzipSync(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes), { filter: limits.filter });
    } catch {
      if (limits.exceeded()) throw new DocxError("문서가 너무 커서 열 수 없어요.", "TOO_LARGE");
      throw new DocxError("DOCX 파일이 아니에요 (zip으로 열리지 않아요).", "NOT_DOCX");
    }
    const doc = new DocxDocument();
    for (const [name, data] of Object.entries(entries)) doc.files.set(name, data);
    // 고치지 않은 항목은 저장할 때 압축된 그대로 옮긴다 (common/zip.js)
    doc.loaded = new Map(doc.files);
    doc.zipEntries = readZipEntries(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes));
    if (!doc.files.has("[Content_Types].xml")) throw new DocxError("DOCX 파일이 아니에요 ([Content_Types].xml이 없어요).", "NOT_DOCX");

    // 본문 자리: _rels/.rels의 officeDocument
    const rootRels = doc.#relsOf("");
    const main = rootRels.find((rel) => rel.type === REL_TYPES.officeDocument || rel.type.endsWith("/officeDocument"));
    const mainPath = main ? findFile(doc.files, main.target) : findFile(doc.files, "word/document.xml");
    if (!mainPath) throw new DocxError("본문(word/document.xml)이 없는 DOCX예요.", "NOT_DOCX");
    doc.documentPath = mainPath;
    doc.document = doc.part(mainPath);
    if (doc.document.root.name !== "w:document") {
      if (/glossaryDocument|ftr|hdr/.test(doc.document.root.name)) throw new DocxError("Word 본문 문서가 아니에요.", "NOT_DOCX");
      throw new DocxError("지원하지 않는 DOCX 짜임이에요 (본문이 w: 이름을 쓰지 않아요).", "UNSUPPORTED");
    }
    if (!doc.body) throw new DocxError("본문(w:body)이 없는 DOCX예요.", "NOT_DOCX");

    // 그림 관계
    for (const rel of doc.relations()) {
      if (rel.type === REL_TYPES.image && !rel.external) doc.binData.set(rel.id, { path: rel.path, mediaType: doc.#mediaTypeOf(rel.path) });
    }
    doc.header = createDocxStyles(doc);
    doc.numbering = createNumbering(doc);
    return doc;
  }

  /** XML과 서식 번호는 따로 고치고, 큰 그림·ZIP 바이트는 읽기 전용으로 공유한다. */
  cloneForEdit() {
    const copy = Object.assign(new DocxDocument(), this);
    const xml = (value) => ({ ...value, root: cloneNode(value.root), entities: { ...value.entities } });
    copy.files = new Map(this.files);
    copy.loaded = this.loaded ? new Map(this.loaded) : undefined;
    copy.zipEntries = this.zipEntries ? new Map(this.zipEntries) : null;
    copy.parts = new Map([...this.parts].map(([name, value]) => [name, xml(value)]));
    copy.document = copy.parts.get(copy.documentPath);
    copy.binData = new Map([...this.binData].map(([id, value]) => [id, { ...value }]));
    copy.header = this.header.cloneForDocument(copy);
    copy.numbering = createNumbering(copy);
    return copy;
  }

  /** XML 파일 하나 (처음 부를 때 읽는다). 없으면 null */
  part(path) {
    if (this.parts.has(path)) return this.parts.get(path);
    const data = this.files.get(path);
    if (!data) return null;
    let xml;
    try {
      xml = parseXml(readText(data));
    } catch (error) {
      throw new DocxError(`${path}을(를) 읽지 못했어요: ${error.message}`, "BROKEN");
    }
    this.parts.set(path, xml);
    return xml;
  }

  /**
   * 화면에 보이려고만 읽는 XML (머리글·바닥글·각주·설정). part()와 달리 저장할 때 다시 쓰지 않아 원래 바이트가 그대로 남고,
   * 망가진 파일이면 null을 준다 (보이지 않을 뿐 문서는 열린다)
   */
  peek(path) {
    if (this.parts.has(path)) return this.parts.get(path);
    if (!this.peeked.has(path)) {
      let xml = null;
      try { xml = this.files.has(path) ? parseXml(readText(this.files.get(path))) : null; } catch { /* 보이지 않게 둔다 */ }
      this.peeked.set(path, xml);
    }
    return this.peeked.get(path);
  }
  peekRelated(kind) { return this.peek(this.relatedPath(REL_TYPES[kind])); }

  /** 새 XML 파일을 넣는다 (저장할 때 쓴다) */
  setPart(path, xml) {
    this.parts.set(path, xml);
    this.files.set(path, new Uint8Array(0));
  }

  get body() {
    return child(this.document?.root, "w:body");
  }

  /** 본문 맨 위 요소에 이름공간 선언을 더한다 (그림 wp: 등을 새로 쓸 때) */
  ensureNamespace(prefix, uri) {
    const attrs = this.document.root.attrs;
    if (!attrs[`xmlns:${prefix}`]) attrs[`xmlns:${prefix}`] = uri;
  }

  /** 파일의 관계 목록: [{ id, type, target, path, external }] */
  #relsOf(partPath) {
    const relsPath = relsPathOf(partPath);
    const xml = this.part(relsPath);
    if (!xml) return [];
    return elements(xml.root, "Relationship").map((rel) => {
      const external = rel.attrs.TargetMode === "External";
      const target = rel.attrs.Target || "";
      return { id: rel.attrs.Id, type: rel.attrs.Type || "", target: external ? target : resolveTarget(partPath, target), path: external ? null : resolveTarget(partPath, target), external };
    });
  }

  /** 본문의 관계 목록 */
  relations() {
    return this.#relsOf(this.documentPath);
  }

  /** 본문 관계 id의 대상 */
  relation(id) {
    return this.relations().find((rel) => rel.id === id) || null;
  }

  /** 머리글·바닥글처럼 그림 관계를 따로 가진 파일의 그림 (binary·binData만 있는 읽기용 문서) */
  imagesOf(partPath) {
    const binData = new Map();
    for (const rel of this.#relsOf(partPath)) if (rel.type === REL_TYPES.image && !rel.external) binData.set(rel.id, { path: rel.path, mediaType: this.#mediaTypeOf(rel.path) });
    return { binData, binary: (id) => this.files.get(binData.get(id)?.path) || null };
  }

  /** 본문 관계 중 그 종류의 첫 대상 경로 */
  relatedPath(type) {
    const rel = this.relations().find((item) => item.type === type && !item.external);
    return rel ? findFile(this.files, rel.path) : null;
  }

  /** 본문에 관계를 더하고 id를 돌려준다 */
  addRelation(type, target, { external = false } = {}) {
    const relsPath = relsPathOf(this.documentPath);
    let xml = this.part(relsPath);
    if (!xml) {
      xml = parseXml(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="${REL_NS}"></Relationships>`);
      this.setPart(relsPath, xml);
    }
    const ids = new Set(elements(xml.root, "Relationship").map((rel) => rel.attrs.Id));
    let number = ids.size + 1;
    while (ids.has(`rId${number}`)) number += 1;
    const id = `rId${number}`;
    const attrs = { Id: id, Type: type, Target: target };
    if (external) attrs.TargetMode = "External";
    xml.root.children.push({ name: "Relationship", attrs, children: [] });
    return id;
  }

  #contentTypes() {
    return this.part("[Content_Types].xml");
  }

  #mediaTypeOf(path) {
    const types = this.#contentTypes();
    const override = elements(types?.root, "Override").find((item) => (item.attrs.PartName || "").replace(/^\//, "").toLowerCase() === path.toLowerCase());
    if (override) return override.attrs.ContentType;
    const ext = path.split(".").pop().toLowerCase();
    const fallback = elements(types?.root, "Default").find((item) => (item.attrs.Extension || "").toLowerCase() === ext);
    return fallback?.attrs.ContentType || imageMediaType(ext);
  }

  /** 확장자 기본 형식을 [Content_Types].xml에 더한다 (그림) */
  #ensureDefaultType(ext, contentType) {
    const types = this.#contentTypes();
    if (!types) return;
    if (elements(types.root, "Default").some((item) => (item.attrs.Extension || "").toLowerCase() === ext)) return;
    types.root.children.unshift({ name: "Default", attrs: { Extension: ext, ContentType: contentType }, children: [] });
  }

  /** 파일 형식을 [Content_Types].xml에 더한다 (새로 만든 styles.xml·numbering.xml) */
  ensureOverride(path, contentType) {
    const types = this.#contentTypes();
    if (!types) return;
    if (elements(types.root, "Override").some((item) => (item.attrs.PartName || "").replace(/^\//, "") === path)) return;
    types.root.children.push({ name: "Override", attrs: { PartName: `/${path}`, ContentType: contentType }, children: [] });
  }

  /**
   * 본문이 쓰는 XML 파일 (styles·numbering). 없으면 make()로 만들어 관계·형식까지 더한다 (create가 true일 때).
   * @param {"styles"|"numbering"} kind
   */
  relatedPart(kind, { create = null } = {}) {
    const path = this.relatedPath(REL_TYPES[kind]);
    if (path) return this.part(path);
    if (!create) return null;
    const folder = this.documentPath.split("/").slice(0, -1).join("/");
    const newPath = `${folder ? `${folder}/` : ""}${kind}.xml`;
    const xml = parseXml(create());
    this.setPart(newPath, xml);
    this.addRelation(REL_TYPES[kind], `${kind}.xml`);
    this.ensureOverride(newPath, CONTENT_TYPES[kind]);
    return xml;
  }

  /** 그림 바이트 (관계 id) */
  binary(id) {
    const item = this.binData.get(id);
    return item ? this.files.get(item.path) || null : null;
  }

  /** 그림을 word/media/에 넣고 관계 id를 돌려준다 */
  addBinary(bytes, ext) {
    const extension = String(ext || "png").toLowerCase().replace(/^\./, "").replace("jpeg", "jpg");
    const folder = this.documentPath.split("/").slice(0, -1).join("/");
    const mediaFolder = `${folder ? `${folder}/` : ""}media`;
    let number = 1;
    while (findFile(this.files, `${mediaFolder}/image${number}.${extension}`)) number += 1;
    const path = `${mediaFolder}/image${number}.${extension}`;
    this.files.set(path, bytes);
    this.#ensureDefaultType(extension, imageMediaType(extension));
    const id = this.addRelation(REL_TYPES.image, `media/image${number}.${extension}`);
    this.binData.set(id, { path, mediaType: imageMediaType(extension), added: true });
    return id;
  }

  /** 문서 전체의 글 (줄마다 문단 하나) */
  text() {
    return bodyText(this.body);
  }

  #corePath() {
    const rel = this.#relsOf("").find((item) => item.type === REL_TYPES.core);
    return rel ? findFile(this.files, rel.path) : findFile(this.files, "docProps/core.xml");
  }

  /** 문서 제목 (docProps/core.xml의 dc:title) */
  get title() {
    const path = this.#corePath();
    const core = path ? this.part(path) : null;
    const title = child(core?.root, "dc:title");
    return title ? title.children.filter((item) => typeof item === "string").join("") : "";
  }

  set title(value) {
    const path = this.#corePath();
    const core = path ? this.part(path) : null;
    if (!core) return;
    let title = child(core.root, "dc:title");
    if (!title) {
      title = { name: "dc:title", attrs: {}, children: [] };
      core.root.children.unshift(title);
    }
    title.children = value ? [String(value)] : [];
  }

  #touchMetadata() {
    const path = this.#corePath();
    const core = path ? this.part(path) : null;
    const modified = child(core?.root, "dcterms:modified");
    if (modified) modified.children = [new Date().toISOString().replace(/\.\d+Z$/, "Z")];
  }

  /**
   * 저장할 바이트. 읽어 둔 XML(본문·스타일·목록·관계·형식 목록 등)은 지금 나무로 다시 쓰고, 나머지는 읽은 그대로 넣는다.
   * [Content_Types].xml을 zip 맨 앞에 둔다 (Word가 만드는 차례).
   */
  toBytes({ touch = true } = {}) {
    if (touch) this.#touchMetadata();
    this.header?.flush();
    const written = new Map(this.files);
    for (const [path, xml] of this.parts) {
      const bytes = encoder.encode(serializeXml(xml));
      const before = this.files.get(path);
      // 다시 쓴 XML이 읽은 바이트와 같으면 읽은 바이트를 그대로 둔다 (BOM도 그대로)
      if (!before || !sameBytes(before, bytes)) written.set(path, bytes);
    }
    const entries = {};
    const first = "[Content_Types].xml";
    if (written.has(first)) entries[first] = [written.get(first), { level: 6 }];
    for (const [name, data] of written) {
      if (name === first) continue;
      entries[name] = [data, { level: STORED.test(name) ? 0 : 6 }];
    }
    try {
      return zipDocument(entries, { loaded: this.loaded, raw: this.zipEntries });
    } catch {
      return zipSync(entries, { mtime: new Date() });
    }
  }
}

/** 읽은 바이트(a, 앞의 BOM은 빼고 견준다)와 다시 쓴 바이트(b)가 같은가 */
const sameBytes = (a, b) => {
  const skip = a[0] === 0xef && a[1] === 0xbb && a[2] === 0xbf ? 3 : 0;
  if (a.length - skip !== b.length) return false;
  for (let i = 0; i < b.length; i += 1) if (a[i + skip] !== b[i]) return false;
  return true;
};
