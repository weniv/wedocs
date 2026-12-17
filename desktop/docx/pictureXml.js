// Word 문서의 그림(w:drawing) XML을 읽고 고치는 순수 함수. 화면(ProseMirror)과 AI 명령(docx/ops.js)이 함께 쓴다.
// 길이는 mm로 주고받는다 (EMU: 1mm = 36000).
import { child, cloneNode } from "../common/xml.js";

export const EMU_PER_MM = 36000;
const WRAPS = new Set(["wp:wrapNone", "wp:wrapSquare", "wp:wrapTight", "wp:wrapThrough", "wp:wrapTopAndBottom"]);
const el = (name, attrs = {}, children = []) => ({ name, attrs, children });
const textOf = (node) => (node?.children || []).find((item) => typeof item === "string") || "";
const emu = (mm) => String(Math.round(mm * EMU_PER_MM));
export const round = (mm) => Math.round(mm * 10) / 10;

const findIn = (node, name) => {
  if (!node || typeof node === "string" || !node.name) return null;
  if (node.name === name) return node;
  for (const item of node.children) {
    const found = findIn(item, name);
    if (found) return found;
  }
  return null;
};

/** 그림 XML(w:drawing) → { layout, width, height, x, y } (mm). x·y는 기준(문단·단 등)에서 잰 자리, 맞춤(가운데 등)이면 null */
export const pictureInfo = (drawing) => {
  const anchor = child(drawing, "wp:anchor");
  const holder = anchor || child(drawing, "wp:inline");
  if (!holder) return null;
  const extent = child(holder, "wp:extent");
  const layout = !anchor ? "inline" : anchor.attrs.behindDoc === "1" ? "behind" : child(anchor, "wp:wrapNone") ? "front" : "wrap";
  const offset = (name) => {
    const found = child(child(anchor, name), "wp:posOffset");
    return found ? round(Number(textOf(found)) / EMU_PER_MM) : null;
  };
  return {
    layout,
    width: round((Number(extent?.attrs.cx) || 0) / EMU_PER_MM),
    height: round((Number(extent?.attrs.cy) || 0) / EMU_PER_MM),
    x: anchor ? offset("wp:positionH") : null,
    y: anchor ? offset("wp:positionV") : null,
  };
};

/** 글자처럼 놓인 그림을 띄운다. 자리는 화면에서 잰 문단 기준 자리(measured) */
const toAnchor = (inline, measured) => {
  const pick = (name) => child(inline, name);
  const { distT = "0", distB = "0", distL = "0", distR = "0" } = inline.attrs;
  return el("wp:anchor", { distT, distB, distL, distR, simplePos: "0", relativeHeight: "251659264", behindDoc: "0", locked: "0", layoutInCell: "1", allowOverlap: "1" }, [
    el("wp:simplePos", { x: "0", y: "0" }),
    el("wp:positionH", { relativeFrom: "column" }, [el("wp:posOffset", {}, [emu(measured?.x || 0)])]),
    el("wp:positionV", { relativeFrom: "paragraph" }, [el("wp:posOffset", {}, [emu(measured?.y || 0)])]),
    ...["wp:extent", "wp:effectExtent"].map(pick).filter(Boolean),
    el("wp:wrapNone"),
    ...["wp:docPr", "wp:cNvGraphicFramePr", "a:graphic"].map(pick).filter(Boolean),
  ]);
};

/** 띄운 그림을 글자처럼 (자리·감싸기 정보는 버린다) */
const toInline = (anchor) => {
  const { distT = "0", distB = "0", distL = "0", distR = "0" } = anchor.attrs;
  return el("wp:inline", { distT, distB, distL, distR }, ["wp:extent", "wp:effectExtent", "wp:docPr", "wp:cNvGraphicFramePr", "a:graphic"].map((name) => child(anchor, name)).filter(Boolean));
};

/** 가로·세로 자리 (positionH·V) 하나를 고친다. mm: 새 자리, delta: 옮긴 만큼, measured: 맞춤(가운데 등)일 때 화면에서 잰 자리 */
const setPosition = (anchor, name, { mm, delta, measured, relative }) => {
  let position = child(anchor, name);
  if (!position) {
    position = el(name, { relativeFrom: relative });
    const at = anchor.children.findIndex((item) => item.name === (name === "wp:positionH" ? "wp:positionV" : "wp:extent"));
    anchor.children.splice(at < 0 ? 0 : at, 0, position);
  }
  const offset = child(position, "wp:posOffset");
  let value;
  if (offset && mm === undefined) value = Number(textOf(offset)) / EMU_PER_MM + (delta || 0);
  else if (mm !== undefined && offset) value = mm;
  else {
    // 맞춤(wp:align)이던 자리는 화면에서 잰 문단 기준 자리로 바꾼다
    position.attrs = { ...position.attrs, relativeFrom: relative };
    value = mm !== undefined ? mm : (measured || 0) + (delta || 0);
  }
  position.children = [el("wp:posOffset", {}, [emu(value)])];
};

/**
 * 그림 XML 사본을 고친다 (relativeHeight: 겹침 차례 값, 띄운 그림에만).
 * @param {object} drawing w:drawing (고치지 않는다)
 * @param {{ layout?: "inline"|"front"|"behind", x?: number, y?: number, dx?: number, dy?: number, width?: number, height?: number }} patch mm
 * @param {{ x: number, y: number } | null} measured 화면에서 잰 문단 기준 자리 (mm)
 */
export const patchDrawing = (drawing, patch, measured = null) => {
  const next = cloneNode(drawing);
  const index = next.children.findIndex((item) => item.name === "wp:inline" || item.name === "wp:anchor");
  if (index < 0) return next;
  let holder = next.children[index];
  if (patch.layout === "inline" && holder.name === "wp:anchor") holder = toInline(holder);
  else if (patch.layout && patch.layout !== "inline" && holder.name === "wp:inline") holder = toAnchor(holder, measured);
  if (holder.name === "wp:anchor" && (patch.layout === "front" || patch.layout === "behind")) {
    holder.attrs = { ...holder.attrs, behindDoc: patch.layout === "behind" ? "1" : "0" };
    // 둘러싸기(어울림·자리 차지)는 글 앞·뒤에 뜨는 것(wrapNone)으로 바꾼다
    const wrapAt = holder.children.findIndex((item) => WRAPS.has(item.name));
    if (wrapAt >= 0) holder.children.splice(wrapAt, 1, el("wp:wrapNone"));
    else holder.children.splice(Math.max(0, holder.children.findIndex((item) => item.name === "wp:docPr")), 0, el("wp:wrapNone"));
  }
  if (holder.name === "wp:anchor") {
    if (patch.x !== undefined || patch.dx) setPosition(holder, "wp:positionH", { mm: patch.x, delta: patch.dx, measured: measured?.x, relative: "column" });
    if (patch.y !== undefined || patch.dy) setPosition(holder, "wp:positionV", { mm: patch.y, delta: patch.dy, measured: measured?.y, relative: "paragraph" });
  }
  if (patch.relativeHeight !== undefined && holder.name === "wp:anchor") holder.attrs = { ...holder.attrs, relativeHeight: String(Math.max(0, Math.round(patch.relativeHeight))) };
  if (patch.width || patch.height) {
    const extent = child(holder, "wp:extent");
    const cx = Number(extent?.attrs.cx) || 1, cy = Number(extent?.attrs.cy) || 1;
    // 하나만 주면 비율대로
    const width = patch.width ? Number(emu(patch.width)) : Math.round((cx * Number(emu(patch.height))) / cy);
    const height = patch.height ? Number(emu(patch.height)) : Math.round((cy * width) / cx);
    if (extent) extent.attrs = { ...extent.attrs, cx: String(Math.max(1, width)), cy: String(Math.max(1, height)) };
    const ext = findIn(findIn(holder, "pic:spPr"), "a:ext");
    if (ext) ext.attrs = { ...ext.attrs, cx: String(Math.max(1, width)), cy: String(Math.max(1, height)) };
  }
  next.children[index] = holder;
  return next;
};

