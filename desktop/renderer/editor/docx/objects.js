// DOCX 개체 화면: 그림(w:drawing), 도형·글상자(wps·wpg·VML, 글은 DOCX 문단 변환으로), 지운 글(추적한 삭제), 쪽 나누기, 각주 번호, 메모 표시.
// 그림 화면 모양(.hwp-pic, is-floating …)은 HWPX 그림과 같은 CSS를 쓴다.
import { DOMSerializer, Fragment } from "prosemirror-model";
import { child } from "../../../common/xml.js";
import { pageOf } from "../../../docx/ops.js";
import { cssColor } from "../styles.js";
import { schema } from "../schema.js";
import { createStore } from "../store.js";
import { docxBlocks } from "./convert.js";

const EMU_TO_PX = 96 / 914400;
const textOf = (el) => (el?.children || []).filter((item) => typeof item === "string").join("");
const emu = (value) => (Number(value) || 0) * EMU_TO_PX;

const findIn = (node, name) => {
  if (!node || typeof node === "string" || !node.name) return null;
  if (node.name === name) return node;
  for (const item of node.children) {
    const found = findIn(item, name);
    if (found) return found;
  }
  return null;
};

/**
 * 글이 옆을 감싸는 그림(정사각형·빽빽하게): 가까운 쪽 가장자리에 붙인 float로 그린다. 글은 그림의 폭과 양옆 거리만큼 비켜 가고,
 * 그림보다 위(문단에서 내려온 거리)에 있는 줄은 온전한 폭을 쓴다. Word는 가운데 놓인 그림의 양쪽에 글을 두지만 여기서는 넓은 한쪽에만 둔다.
 */
const placeWrapped = (wrap, holder, horizontal, vertical, align, page) => {
  const offsetOf = (position) => (Number(textOf(child(position, "wp:posOffset"))) || 0) * EMU_TO_PX;
  const width = emu(child(holder, "wp:extent")?.attrs.cx), room = page ? ((page.width - page.left - page.right - page.gutter) / 7200) * 96 : 0;
  const fromPage = horizontal?.attrs.relativeFrom === "page", inset = page ? ((page.left + page.gutter) / 7200) * 96 : 0;
  const x = Math.max(0, align === "center" ? (room - width) / 2 : offsetOf(horizontal) - (fromPage ? inset : 0));
  const right = ["right", "outside"].includes(align) || (!["left", "inside"].includes(align) && x > room - x - width);
  const y = ["paragraph", "line", undefined].includes(vertical?.attrs.relativeFrom) ? Math.max(0, offsetOf(vertical)) : 0;
  const gap = (name) => emu(holder.attrs[name]);
  wrap.classList.add("is-wrapped");
  Object.assign(wrap.style, {
    float: right ? "right" : "left",
    width: `${width}px`,
    margin: `${y}px ${right ? 0 : gap("distR")}px ${gap("distB")}px ${right ? gap("distL") : 0}px`,
    [right ? "marginRight" : "marginLeft"]: right ? (align ? "0" : `max(0px, calc(100% - ${x + width}px))`) : `${x}px`,
  });
  // 그림보다 위의 줄은 온전한 폭을 쓴다. 브라우저는 줄의 윗변만 보고 자리를 정하므로, 그림에 걸치는 줄이 비켜 가도록 한 줄 위부터 잡는다
  if (y > 0) wrap.style.shapeOutside = `inset(max(0px, calc(${y - gap("distT") + 1}px - 1lh)) 0 0 0)`;
};

/** 그림·도형 자리 (wp:inline은 글자처럼, wp:anchor는 뜨거나 글 옆·위아래로). page: 용지 */
const placeDrawing = (wrap, holder, page) => {
  if (holder?.name === "wp:anchor") {
    const behind = holder.attrs.behindDoc === "1";
    const floating = !!child(holder, "wp:wrapNone");
    const horizontal = child(holder, "wp:positionH");
    const vertical = child(holder, "wp:positionV");
    const align = child(horizontal, "wp:align")?.children.find((item) => typeof item === "string") || "";
    if (floating) {
      // 글 앞·뒤에 뜬 그림 (도장·서명 등): 자리를 차지하지 않고 문단 기준으로 놓는다
      wrap.classList.add("is-floating", behind ? "is-behind" : "is-front");
      // 겹침 차례: Word의 relativeHeight가 클수록 위. 쪽 사이 가림막(z-index 2~4)보다 높아지지 않게 CSS가 chrome을 더 높게 둔다
      const height = Number(holder.attrs.relativeHeight);
      if (!behind && Number.isFinite(height) && height > 0) wrap.style.zIndex = String(Math.min(Math.round(height), 2147483000));
      const x = Number(child(horizontal, "wp:posOffset")?.children.find((item) => typeof item === "string")) || 0;
      const y = Number(child(vertical, "wp:posOffset")?.children.find((item) => typeof item === "string")) || 0;
      wrap.style.top = `${y * EMU_TO_PX}px`;
      if (align === "center") {
        wrap.style.left = "50%";
        wrap.style.transform = "translateX(-50%)";
      } else if (align === "right") wrap.style.right = "0";
      else wrap.style.left = `${x * EMU_TO_PX}px`;
    } else if (child(holder, "wp:wrapSquare") || child(holder, "wp:wrapTight") || child(holder, "wp:wrapThrough")) placeWrapped(wrap, holder, horizontal, vertical, align, page);
    else {
      wrap.classList.add("is-block");
      wrap.dataset.align = align || "left";
    }
  }
};

const pictureDom = (el, images, doc) => {
  const holder = child(el, "wp:inline") || child(el, "wp:anchor");
  const extent = child(holder, "wp:extent");
  const width = Number(extent?.attrs.cx) || 0;
  const height = Number(extent?.attrs.cy) || 0;
  const blip = findIn(el, "a:blip");
  const wrap = document.createElement("span");
  wrap.className = "hwp-pic";
  placeDrawing(wrap, holder, doc && pageOf(doc));
  const url = blip ? images.url(blip.attrs["r:embed"]) : null;
  if (url) {
    const image = document.createElement("img");
    image.src = url;
    image.alt = "";
    image.draggable = false;
    if (width) image.style.width = `${width * EMU_TO_PX}px`;
    if (height) image.style.height = `${height * EMU_TO_PX}px`;
    wrap.appendChild(image);
  } else {
    wrap.classList.add("is-missing");
    wrap.textContent = "[그림]";
  }
  return wrap;
};

const span = (className, text = "", title = "") => {
  const dom = document.createElement("span");
  dom.className = className;
  if (text) dom.textContent = text;
  if (title) dom.title = title;
  return dom;
};

// ── 도형·글상자 (DrawingML wps·wpg, VML) ───────────────────────────────
const SVG = "http://www.w3.org/2000/svg";

/** a:solidFill 등의 색 (테마 색은 모른다: null) */
const drawingColor = (fill) => {
  const rgb = child(fill, "a:srgbClr");
  if (rgb) return cssColor(`#${rgb.attrs.val || ""}`);
  const sys = child(fill, "a:sysClr");
  return sys ? cssColor(`#${sys.attrs.lastClr || ""}`) : null;
};

/** 글만 뽑기 (문서 없이 그릴 때) */
const contentText = (node) => {
  const out = [];
  const visit = (item) => {
    if (typeof item === "string") return;
    if (item.name === "w:t") out.push(textOf(item));
    else if (item.name === "w:p" && out.length) out.push("\n");
    item.children.forEach(visit);
  };
  visit(node);
  return out.join("");
};

/** 글상자 글: 편집기 문단 모양으로 그린다 (DOCX 문단 변환을 그대로 쓴다) */
const textBoxDom = (content, doc, insets) => {
  const text = document.createElement("div");
  text.className = `hwp-shape-text va-${insets.anchor}`;
  Object.assign(text.style, { left: "0", top: "0", width: "100%", height: "100%", padding: `${insets.top}px ${insets.right}px ${insets.bottom}px ${insets.left}px` });
  try {
    if (!doc) throw new Error("no document");
    const nodes = docxBlocks(doc, content, createStore());
    text.appendChild(DOMSerializer.fromSchema(schema).serializeFragment(Fragment.from(nodes)));
  } catch {
    text.textContent = contentText(content);
  }
  return text;
};

/** wps:wsp 하나를 rect 자리에 그린다 */
const wspDom = (wsp, rect, doc) => {
  const spPr = child(wsp, "wps:spPr");
  const geometry = child(spPr, "a:prstGeom")?.attrs.prst || "rect";
  const line = child(spPr, "a:ln");
  const stroke = line && !child(line, "a:noFill") ? { width: Math.max(0.75, emu(line.attrs.w || 9525)), color: drawingColor(child(line, "a:solidFill")) || "#000000", dash: child(line, "a:prstDash")?.attrs.val } : null;
  const fill = child(spPr, "a:noFill") ? null : drawingColor(child(spPr, "a:solidFill"));
  const part = document.createElement("div");
  part.className = "hwp-shape-box";
  Object.assign(part.style, { left: `${rect.left}px`, top: `${rect.top}px`, width: `${rect.width}px`, height: `${rect.height}px` });
  if (/line|Connector/i.test(geometry)) {
    const xfrm = child(spPr, "a:xfrm");
    const flipH = xfrm?.attrs.flipH === "1";
    const flipV = xfrm?.attrs.flipV === "1";
    const svg = document.createElementNS(SVG, "svg");
    svg.setAttribute("width", String(Math.max(1, rect.width)));
    svg.setAttribute("height", String(Math.max(1, rect.height)));
    svg.setAttribute("overflow", "visible");
    const path = document.createElementNS(SVG, "line");
    path.setAttribute("x1", String(flipH ? rect.width : 0));
    path.setAttribute("y1", String(flipV ? rect.height : 0));
    path.setAttribute("x2", String(flipH ? 0 : rect.width));
    path.setAttribute("y2", String(flipV ? 0 : rect.height));
    path.setAttribute("stroke", stroke?.color || "#000000");
    path.setAttribute("stroke-width", String(stroke?.width || 0.75));
    if (stroke?.dash && stroke.dash !== "solid") path.setAttribute("stroke-dasharray", "4 3");
    svg.appendChild(path);
    part.appendChild(svg);
    return part;
  }
  if (fill) part.style.background = fill;
  if (stroke) part.style.border = `${stroke.width}px ${stroke.dash && stroke.dash !== "solid" ? "dashed" : "solid"} ${stroke.color}`;
  if (geometry === "ellipse") part.style.borderRadius = "50%";
  else if (geometry === "roundRect") part.style.borderRadius = `${Math.min(rect.width, rect.height) / 6}px`;
  const content = child(child(wsp, "wps:txbx"), "w:txbxContent");
  if (content) {
    const body = child(wsp, "wps:bodyPr");
    const inset = (key, fallback) => emu(body?.attrs[key] ?? fallback);
    const anchor = { ctr: "center", b: "bottom" }[body?.attrs.anchor] || "top";
    part.appendChild(textBoxDom(content, doc, { left: inset("lIns", 91440), right: inset("rIns", 91440), top: inset("tIns", 45720), bottom: inset("bIns", 45720), anchor }));
  }
  return part;
};

/** wpg:wgp 묶음: 묶음 좌표(chOff·chExt) → 상자 좌표 */
const groupDom = (group, rect, doc, images) => {
  const xfrm = child(child(group, "wpg:grpSpPr"), "a:xfrm");
  const chOff = child(xfrm, "a:chOff");
  const chExt = child(xfrm, "a:chExt");
  const sx = rect.width / (emu(chExt?.attrs.cx) || rect.width || 1);
  const sy = rect.height / (emu(chExt?.attrs.cy) || rect.height || 1);
  const box = document.createElement("div");
  box.className = "hwp-shape-box";
  Object.assign(box.style, { left: `${rect.left}px`, top: `${rect.top}px`, width: `${rect.width}px`, height: `${rect.height}px` });
  for (const item of group.children) {
    if (!item.name || !/^(wps:wsp|wpg:grpSp|pic:pic)$/.test(item.name)) continue;
    const own = child(child(item, item.name === "wps:wsp" ? "wps:spPr" : item.name === "pic:pic" ? "pic:spPr" : "wpg:grpSpPr"), "a:xfrm");
    const off = child(own, "a:off");
    const ext = child(own, "a:ext");
    const local = { left: (emu(off?.attrs.x) - emu(chOff?.attrs.x)) * sx, top: (emu(off?.attrs.y) - emu(chOff?.attrs.y)) * sy, width: emu(ext?.attrs.cx) * sx, height: emu(ext?.attrs.cy) * sy };
    if (item.name === "wps:wsp") box.appendChild(wspDom(item, local, doc));
    else if (item.name === "wpg:grpSp") box.appendChild(groupDom(item, local, doc, images));
    else {
      const blip = findIn(item, "a:blip");
      const url = blip ? images.url(blip.attrs["r:embed"]) : null;
      if (!url) continue;
      const img = document.createElement("img");
      img.src = url;
      img.alt = "";
      Object.assign(img.style, { position: "absolute", left: `${local.left}px`, top: `${local.top}px`, width: `${local.width}px`, height: `${local.height}px` });
      box.appendChild(img);
    }
  }
  return box;
};

/** VML style="width:445pt;height:22pt;margin-left:…" → { 이름: px 또는 글 } */
const vmlStyle = (style) => {
  const out = {};
  for (const part of String(style || "").split(";")) {
    const at = part.indexOf(":");
    if (at < 0) continue;
    const key = part.slice(0, at).trim();
    const value = part.slice(at + 1).trim();
    const number = parseFloat(value);
    if (/pt$/.test(value)) out[key] = (number * 96) / 72;
    else if (/in$/.test(value)) out[key] = number * 96;
    else if (/cm$/.test(value)) out[key] = (number * 96) / 2.54;
    else if (/mm$/.test(value)) out[key] = (number * 96) / 25.4;
    else if (/^-?[\d.]+(px)?$/.test(value)) out[key] = number;
    else out[key] = value;
  }
  return out;
};
const length = (value, fallback = 0) => (typeof value === "number" && Number.isFinite(value) ? value : fallback);

/** VML 도형 (w:pict): 가로줄(o:hr), 글상자, 사각형·타원 */
const vmlDom = (pict, doc) => {
  const shape = pict.children.find((item) => item.name && /^v:(rect|roundrect|oval|shape)$/.test(item.name));
  if (!shape) return null;
  const style = vmlStyle(shape.attrs.style);
  const wrap = document.createElement("span");
  wrap.className = "hwp-pic hwp-shape-wrap";
  if (shape.attrs["o:hr"] === "t") {
    // 가로줄: 문단 너비 전체에 채움 색 줄
    wrap.classList.add("is-block", "docx-hr");
    wrap.style.height = `${Math.max(1, length(style.height, 2))}px`;
    wrap.style.background = cssColor(shape.attrs.fillcolor, "#a0a0a0");
    return wrap;
  }
  const width = length(style.width);
  const height = length(style.height);
  // 절대 자리 도형은 앵커 문단 기준으로 띄운다. (Word는 둘러싸기면 글을 비켜 놓지만, 그 배치를 따라 하면
  // 앵커 문단 기준 세로 자리 때문에 빈 곳이 더 크게 어긋나 띄우는 쪽이 원래 모양에 가깝다)
  if (style.position === "absolute") {
    wrap.classList.add("is-floating", length(style["z-index"]) < 0 ? "is-behind" : "is-front");
    wrap.style.left = `${length(style["margin-left"])}px`;
    wrap.style.top = `${length(style["margin-top"])}px`;
  }
  const box = document.createElement("span");
  box.className = "hwp-shape";
  // 글에 맞춰 늘어나는 글상자 (mso-fit-shape-to-text)
  const textbox = child(shape, "v:textbox");
  const grows = /mso-fit-shape-to-text:\s*t/.test(textbox?.attrs.style || "");
  Object.assign(box.style, grows ? { width: `${width}px`, minHeight: `${height}px` } : { width: `${width}px`, height: `${height}px` });
  const part = document.createElement("div");
  part.className = grows ? "hwp-shape-box is-growing" : "hwp-shape-box";
  Object.assign(part.style, { left: "0", top: "0", width: "100%", height: "100%" });
  const fill = shape.attrs.filled !== "f" ? cssColor(String(shape.attrs.fillcolor || "").split(" ")[0]) : null;
  if (fill) part.style.background = fill;
  if (shape.attrs.stroked !== "f") part.style.border = `${Math.max(0.75, length(vmlStyle(`w:${shape.attrs.strokeweight || "0.75pt"}`).w, 1))}px solid ${cssColor(String(shape.attrs.strokecolor || "").split(" ")[0], "#000000")}`;
  if (shape.name === "v:oval") part.style.borderRadius = "50%";
  else if (shape.name === "v:roundrect") part.style.borderRadius = `${Math.min(width, height) / 6}px`;
  const content = child(textbox, "w:txbxContent");
  if (content) part.appendChild(textBoxDom(content, doc, { left: 9.6, right: 9.6, top: 4.8, bottom: 4.8, anchor: "top" }));
  box.appendChild(part);
  wrap.appendChild(box);
  return wrap;
};

/** 도형 (w:drawing 속 wps·wpg, mc:AlternateContent, w:pict). 그리지 못하면 null */
const shapeDom = (el, images, doc) => {
  if (el.name === "mc:AlternateContent") {
    const choice = child(el, "mc:Choice");
    const drawing = choice && findIn(choice, "w:drawing");
    if (drawing) return shapeDom(drawing, images, doc);
    const pict = findIn(child(el, "mc:Fallback"), "w:pict");
    return pict ? vmlDom(pict, doc) : null;
  }
  if (el.name === "w:pict") return vmlDom(el, doc);
  if (el.name !== "w:drawing") return null;
  const holder = child(el, "wp:inline") || child(el, "wp:anchor");
  const extent = child(holder, "wp:extent");
  const width = emu(extent?.attrs.cx);
  const height = emu(extent?.attrs.cy);
  const data = findIn(el, "a:graphicData");
  const wsp = child(data, "wps:wsp");
  const group = child(data, "wpg:wgp");
  if (!wsp && !group) return null;
  const wrap = document.createElement("span");
  wrap.className = "hwp-pic hwp-shape-wrap";
  placeDrawing(wrap, holder, doc && pageOf(doc));
  const box = document.createElement("span");
  box.className = "hwp-shape";
  Object.assign(box.style, { width: `${width}px`, height: `${height}px` });
  const rect = { left: 0, top: 0, width, height };
  box.appendChild(wsp ? wspDom(wsp, rect, doc) : groupDom(group, rect, doc, images));
  wrap.appendChild(box);
  return wrap;
};

/** 형식이 그리는 개체 (없으면 null: 공통 표시로 그린다) */
export const renderObject = (kind, el, images, node, doc) => {
  switch (kind) {
    case "pic":
      return pictureDom(el, images, doc);
    case "shape":
      try {
        return shapeDom(el, images, doc);
      } catch {
        return null;
      }
    case "del":
      return span("docx-del", node?.attrs.label || "", "변경 내용 추적으로 지운 글 (Word에서 적용·거부할 수 있어요)");
    case "pageBreak":
      return span("docx-page-break", "", "쪽 나누기");
    case "comment":
      return span("docx-comment", "", "메모 (Word에서 볼 수 있어요)");
    case "note": {
      const dom = document.createElement("sup");
      dom.className = "hwp-note";
      // 사용자 표시(customMarkFollows)는 뒤따르는 글이 표시라서 번호를 그리지 않는다
      dom.textContent = node?.attrs.label ?? "*";
      dom.title = "각주·미주";
      return dom;
    }
    default:
      return null;
  }
};
