// HWPX 파일(zip) 하나를 읽고 쓴다.
//
// HWPX는 OWPML(KS X 6101)을 따르는 zip 묶음이다: mimetype(맨 앞, 압축 안 함), Contents/content.hpf(목록),
// Contents/header.xml(글꼴·글자 모양·문단 모양·스타일), Contents/section0.xml…(본문), BinData/(그림).
// 고치지 않은 부분은 읽은 그대로 다시 넣는다.
import { unzipSync, zipSync } from "fflate";
import { unzipLimits } from "../common/zipLimits.js";
import { readZipEntries, zipDocument } from "../common/zip.js";
import { child, cloneNode, elements, parseXml, serializeXml } from "../common/xml.js";
import { createHeader } from "./header.js";
import { plainText } from "./text.js";
import { removeEmptyTableRows } from "./hancomSafe.js";

export const MIMETYPE = "application/hwp+zip";

export class HwpxError extends Error {
  constructor(message, code = "HWPX") {
    super(message);
    this.code = code;
  }
}

const utf8 = new TextDecoder("utf-8");
const encoder = new TextEncoder();
const readText = (bytes) => utf8.decode(bytes);

const IMAGE_TYPES = {
  png: "image/png",
  jpg: "image/jpg",
  jpeg: "image/jpg",
  gif: "image/gif",
  bmp: "image/bmp",
  tif: "image/tif",
  tiff: "image/tif",
  wmf: "image/x-wmf",
  emf: "image/x-emf",
  svg: "image/svg+xml",
};
export const imageMediaType = (ext) => IMAGE_TYPES[String(ext).toLowerCase()] || "application/octet-stream";

/** 이미 압축된 것(그림)은 다시 압축하지 않는다 */
const STORED = /\.(png|jpe?g|gif|zip)$/i;

/**
 * HWPX 문서. load()로 만들고 toBytes()로 저장한다.
 * - files: zip 안의 파일 이름 → 바이트 (읽은 순서대로)
 * - header: 글꼴·모양·스타일 (header.js)
 * - sections: [{ path, xml: parseXml 결과 }] 본문 구역
 * - binData: 그림 id(content.hpf의 item id) → { path, mediaType }
 */
export class HwpxDocument {
  constructor() {
    this.files = new Map();
    this.sections = [];
    this.binData = new Map();
    this.header = null;
    this.headerPath = "Contents/header.xml";
    this.contentPath = "Contents/content.hpf";
    this.content = null;
  }

  /** @param {Uint8Array} bytes */
  static load(bytes) {
    let entries;
    const limits = unzipLimits();
    try {
      entries = unzipSync(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes), { filter: limits.filter });
    } catch {
      if (limits.exceeded()) throw new HwpxError("문서가 너무 커서 열 수 없어요.", "TOO_LARGE");
      throw new HwpxError("HWPX 파일이 아니에요 (zip으로 열리지 않아요).", "NOT_HWPX");
    }
    const doc = new HwpxDocument();
    for (const [name, data] of Object.entries(entries)) doc.files.set(name, data);
    // 고치지 않은 항목은 저장할 때 압축된 그대로 옮긴다 (common/zip.js)
    doc.loaded = new Map(doc.files);
    doc.zipEntries = readZipEntries(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes));
    const mimetype = doc.files.get("mimetype");
    if (mimetype && readText(mimetype).trim() !== MIMETYPE) throw new HwpxError("HWPX 파일이 아니에요.", "NOT_HWPX");
    if (!mimetype && !doc.files.has("Contents/header.xml")) {
      // 옛 HWP(5.0)는 zip이 아니라 여기까지 오지 않는다. ODT 등 다른 zip 문서
      throw new HwpxError("HWPX 파일이 아니에요.", "NOT_HWPX");
    }

    // 목록(content.hpf)에서 본문 구역 순서와 그림을 읽는다
    const rootFile = doc.#rootFilePath();
    if (rootFile && doc.files.has(rootFile)) doc.contentPath = rootFile;
    const sectionPaths = [];
    if (doc.files.has(doc.contentPath)) {
      doc.content = parseXml(readText(doc.files.get(doc.contentPath)));
      const manifest = child(doc.content.root, "opf:manifest");
      const spine = child(doc.content.root, "opf:spine");
      const items = new Map(elements(manifest, "opf:item").map((item) => [item.attrs.id, item.attrs]));
      for (const item of items.values()) {
        const href = item.href || "";
        if (/^BinData\//i.test(href)) doc.binData.set(item.id, { path: href, mediaType: item["media-type"] || "" });
        if (/header\.xml$/i.test(href)) doc.headerPath = href;
      }
      for (const ref of elements(spine, "opf:itemref")) {
        const href = items.get(ref.attrs.idref)?.href;
        if (href && /section\d*\.xml$/i.test(href)) sectionPaths.push(href);
      }
    }
    if (!sectionPaths.length) {
      for (const name of doc.files.keys()) if (/^Contents\/section\d+\.xml$/i.test(name)) sectionPaths.push(name);
      sectionPaths.sort((a, b) => Number(a.match(/(\d+)\.xml$/i)[1]) - Number(b.match(/(\d+)\.xml$/i)[1]));
    }
    if (!sectionPaths.length) throw new HwpxError("본문(section)이 없는 HWPX예요.", "NOT_HWPX");
    for (const name of [...doc.files.keys()]) {
      if (/^BinData\//i.test(name) && ![...doc.binData.values()].some((item) => item.path === name)) {
        const id = name.replace(/^BinData\//i, "").replace(/\.[^.]+$/, "");
        doc.binData.set(id, { path: name, mediaType: imageMediaType(name.split(".").pop()) });
      }
    }

    if (!doc.files.has(doc.headerPath)) throw new HwpxError("header.xml이 없는 HWPX예요.", "NOT_HWPX");
    doc.header = createHeader(parseXml(readText(doc.files.get(doc.headerPath))));
    doc.sections = sectionPaths.map((path) => {
      const data = doc.files.get(path);
      if (!data) throw new HwpxError(`${path}이(가) 없어요.`, "NOT_HWPX");
      return { path, xml: parseXml(readText(data)) };
    });
    return doc;
  }

  /** XML은 독립적으로 고치고, 수정하지 않는 그림·압축 데이터는 다시 풀거나 복사하지 않는다. */
  cloneForEdit() {
    const copy = Object.assign(new HwpxDocument(), this);
    const xml = (value) => value ? { ...value, root: cloneNode(value.root), entities: { ...value.entities } } : null;
    copy.files = new Map(this.files);
    copy.loaded = this.loaded ? new Map(this.loaded) : undefined;
    copy.zipEntries = this.zipEntries ? new Map(this.zipEntries) : null;
    copy.header = this.header ? createHeader(xml(this.header.xml)) : null;
    copy.content = xml(this.content);
    copy.sections = this.sections.map((section) => ({ ...section, xml: xml(section.xml) }));
    copy.binData = new Map([...this.binData].map(([id, value]) => [id, { ...value }]));
    return copy;
  }

  #rootFilePath() {
    const container = this.files.get("META-INF/container.xml");
    if (!container) return null;
    try {
      const xml = parseXml(readText(container));
      const files = elements(child(xml.root, "ocf:rootfiles"), "ocf:rootfile");
      return files.find((item) => /\.hpf$/i.test(item.attrs["full-path"] || ""))?.attrs["full-path"] || null;
    } catch {
      return null;
    }
  }

  /** 그림 바이트 (content.hpf의 id 또는 BinData/경로) */
  binary(id) {
    const item = this.binData.get(id);
    const path = item?.path || id;
    return this.files.get(path) || null;
  }

  /** 그림을 넣고 id를 돌려준다 */
  addBinary(bytes, ext) {
    const extension = String(ext || "png").toLowerCase().replace(/^\./, "");
    let number = this.binData.size + 1;
    const taken = () => this.binData.has(`image${number}`) || this.files.has(`BinData/image${number}.${extension}`);
    while (taken()) number += 1;
    const id = `image${number}`;
    const path = `BinData/${id}.${extension}`;
    this.files.set(path, bytes);
    this.binData.set(id, { path, mediaType: imageMediaType(extension), added: true });
    if (this.content) {
      const manifest = child(this.content.root, "opf:manifest");
      if (manifest) {
        const prefix = manifest.name.split(":")[0];
        manifest.children.push({ name: `${prefix}:item`, attrs: { id, href: path, "media-type": imageMediaType(extension), isEmbeded: "1" }, children: [] });
      }
    }
    return id;
  }

  /** 문서 전체의 글 (줄마다 문단 하나) */
  text() {
    return this.sections.map((section) => plainText(section.xml.root)).join("\n");
  }

  /** 문서 제목 (content.hpf의 opf:title) */
  get title() {
    const metadata = child(this.content?.root, "opf:metadata");
    const title = child(metadata, "opf:title");
    return title ? title.children.filter((item) => typeof item === "string").join("") : "";
  }

  set title(value) {
    const metadata = child(this.content?.root, "opf:metadata");
    if (!metadata) return;
    let title = child(metadata, "opf:title");
    if (!title) {
      title = { name: "opf:title", attrs: {}, children: [] };
      metadata.children.unshift(title);
    }
    title.children = value ? [String(value)] : [];
  }

  #touchMetadata() {
    const metadata = child(this.content?.root, "opf:metadata");
    if (!metadata) return;
    const now = new Date().toISOString().replace(/\.\d+Z$/, "Z");
    for (const meta of elements(metadata, "opf:meta")) {
      if (meta.attrs.name === "ModifiedDate") meta.children = [now];
    }
  }

  /**
   * 저장할 바이트. header·본문·목록은 지금 나무로 다시 쓰고, 나머지는 읽은 그대로 넣는다.
   * mimetype은 zip 맨 앞에 압축하지 않고 넣는다 (한글이 이것으로 형식을 안다).
   */
  toBytes({ touch = true } = {}) {
    if (touch) this.#touchMetadata();
    const written = new Map(this.files);
    // 다시 쓴 XML이 읽은 바이트와 같으면 읽은 바이트를 그대로 둔다
    const put = (path, xml) => {
      const bytes = encoder.encode(serializeXml(xml));
      const before = this.files.get(path);
      if (before && sameBytes(before, bytes)) return false;
      written.set(path, bytes);
      return true;
    };
    if (!this.files.has("mimetype") || readText(this.files.get("mimetype")) !== MIMETYPE) written.set("mimetype", encoder.encode(MIMETYPE));
    if (this.header) put(this.headerPath, this.header.xml);
    let bodyChanged = false;
    for (const section of this.sections) if (put(section.path, section.xml)) bodyChanged = true;
    // 한글이 열지 못하는 칸 없는 표 줄(<hp:tr/>)은 어느 편집기·AI 길로 쓰든 바로잡는다 (hancomSafe.js).
    // 글은 그대로라 미리 보기 글을 다시 쓸 일은 아니다.
    for (const section of this.sections) {
      const data = written.get(section.path);
      if (!data) continue;
      const { xml, removed } = removeEmptyTableRows(new TextDecoder().decode(data));
      if (removed.length) written.set(section.path, encoder.encode(xml));
    }
    if (this.content) put(this.contentPath, this.content);
    // 미리 보기 글은 본문이 바뀌었을 때만 새로 쓴다 (한글이 쓴 미리 보기를 손대지 않은 문서에서 지우지 않게)
    if (bodyChanged && written.has("Preview/PrvText.txt") && this.sections.length) written.set("Preview/PrvText.txt", encoder.encode(previewText(this)));

    const entries = {};
    entries.mimetype = [written.get("mimetype"), { level: 0, store: true }];
    for (const [name, data] of written) {
      if (name === "mimetype") continue;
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

/** 미리 보기 글 (Preview/PrvText.txt): 앞부분 글. 한글처럼 1KB 남짓만 둔다 */
const previewText = (doc) => {
  const text = doc.text().replace(/\n{3,}/g, "\n\n");
  return text.length > 1000 ? text.slice(0, 1000) : text;
};
