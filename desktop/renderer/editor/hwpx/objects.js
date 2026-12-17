// HWPX 개체 화면: 그림(hp:pic), 글과 같은 문단에 든 표(hp:tbl), 그리기 개체(도형·글상자, 묶음).
import { child, elements, findFirst } from "../../../common/xml.js";
import { cellParagraphs, lastCharPr, paragraphItems, tableGrid } from "../../../hwpx/text.js";
import { cssColor, pt } from "../styles.js";
import { cellPaddingStyle, signed, tabHint, tableHint } from "./layout.js";

const HWPUNIT_TO_PX = 96 / 7200;

/** 그림·도형을 문단 안에 놓는다: 글자처럼(inline), 글 앞·뒤에 뜬 것(floating), 글 위아래로 자리를 차지하는 것(block) */
const placeObject = (wrap, el) => {
  const pos = child(el, "hp:pos");
  const inline = pos?.attrs.treatAsChar === "1";
  const textWrap = el.attrs.textWrap || "TOP_AND_BOTTOM";
  if (!inline && (textWrap === "IN_FRONT_OF_TEXT" || textWrap === "BEHIND_TEXT")) {
    // 글 앞·뒤에 뜬 그림 (도장·서명 등): 자리를 차지하지 않고 문단 기준으로 놓는다
    wrap.classList.add("is-floating", textWrap === "BEHIND_TEXT" ? "is-behind" : "is-front");
    const align = (pos?.attrs.horzAlign || "LEFT").toUpperCase();
    const x = signed(pos?.attrs.horzOffset);
    const y = signed(pos?.attrs.vertOffset);
    wrap.style.top = `${y * HWPUNIT_TO_PX}px`;
    if (align === "CENTER") {
      wrap.style.left = `calc(50% + ${x * HWPUNIT_TO_PX}px)`;
      wrap.style.transform = "translateX(-50%)";
    } else if (align === "RIGHT") wrap.style.right = `${x * HWPUNIT_TO_PX}px`;
    else wrap.style.left = `${x * HWPUNIT_TO_PX}px`;
  } else if (!inline) {
    wrap.classList.add("is-block");
    if (textWrap === "SQUARE") wrap.classList.add("is-square");
    wrap.dataset.align = (pos?.attrs.horzAlign || "LEFT").toLowerCase();
    // 바깥 여백 (한글 그림 둘레 여백)
    const outer = child(el, "hp:outMargin");
    if (outer) wrap.style.margin = `${pt(Math.max(0, signed(outer.attrs.top)))} 0 ${pt(Math.max(0, signed(outer.attrs.bottom)))}`;
  }
};

const pictureDom = (el, images) => {
  const size = child(el, "hp:curSz") || child(el, "hp:sz");
  const width = Number(size?.attrs.width) || 0;
  const height = Number(size?.attrs.height) || 0;
  const img = findFirst(el, "hc:img");
  const wrap = document.createElement("span");
  wrap.className = "hwp-pic";
  placeObject(wrap, el);
  const url = img ? images.url(img.attrs.binaryItemIDRef) : null;
  if (url) {
    const image = document.createElement("img");
    image.src = url;
    image.alt = "";
    image.draggable = false;
    // 그림을 읽지 못하면 깨진 그림 표시 대신 빈 자리로 (한글도 빈 칸으로 보인다)
    image.onerror = () => {
      image.style.visibility = "hidden";
    };
    if (width) image.style.width = `${width * HWPUNIT_TO_PX}px`;
    if (height) image.style.height = `${height * HWPUNIT_TO_PX}px`;
    wrap.appendChild(image);
  } else {
    wrap.classList.add("is-missing");
    wrap.textContent = "[그림]";
  }
  return wrap;
};

/** 표 안 문단 (읽기 전용 화면: 편집기 문단과 같은 클래스로 그린다) */
const paragraphDom = (p, images) => {
  const el = document.createElement("p");
  const items = paragraphItems(p);
  const firstText = items.find((item) => item.type === "text");
  el.className = `pp pp-${p.attrs.paraPrIDRef ?? 0} cp-${firstText?.charPr ?? lastCharPr(p)}`;
  for (const item of items) {
    if (item.type === "text") {
      const span = document.createElement("span");
      span.className = `cp-${item.charPr}`;
      span.textContent = item.text;
      el.appendChild(span);
    } else if (item.type === "inline") {
      if (item.el.name === "hp:lineBreak") el.appendChild(document.createElement("br"));
      else if (item.el.name === "hp:tab") {
        const tab = document.createElement("span");
        const hint = tabHint(item.el);
        tab.className = `hwp-tab cp-${item.charPr}${hint ? ` ${hint.class}` : ""}`;
        if (hint) tab.setAttribute("style", hint.style);
        tab.textContent = "\t";
        el.appendChild(tab);
      }
    } else if (item.el.name === "hp:tbl") el.appendChild(tableDom(item.el, images));
    else if (item.el.name === "hp:pic") el.appendChild(pictureDom(item.el, images));
  }
  if (!el.childNodes.length) el.appendChild(document.createElement("br"));
  return el;
};

/** 글 문단 안에 든 표 (고칠 수는 없고 모양만 보인다). 칸 테두리·여백·글 모양은 편집기 표와 같게 그린다 */
const tableDom = (el, images) => {
  const table = document.createElement("table");
  table.className = "hwp-table hwp-inline-table";
  const size = child(el, "hp:sz");
  if (size) table.style.width = pt(Number(size.attrs.width) || 0);
  const columns = tableHint(el).columns;
  if (columns) {
    const group = document.createElement("colgroup");
    for (const width of columns) {
      const col = document.createElement("col");
      col.style.width = `${width}pt`;
      group.appendChild(col);
    }
    table.appendChild(group);
  }
  const grid = tableGrid(el);
  for (const row of grid.rows) {
    const tr = document.createElement("tr");
    for (const cell of row.cells) {
      const td = document.createElement("td");
      if (cell.colSpan > 1) td.colSpan = cell.colSpan;
      if (cell.rowSpan > 1) td.rowSpan = cell.rowSpan;
      const sub = child(cell.tc, "hp:subList");
      td.className = `bf-${cell.tc.attrs.borderFillIDRef ?? "none"} va-${String(sub?.attrs.vertAlign || "CENTER").toLowerCase()}`;
      const cellSize = child(cell.tc, "hp:cellSz");
      const styles = [];
      if (cellSize) styles.push(`width:${pt(Number(cellSize.attrs.width) || 0)}`, `height:${pt(Number(cellSize.attrs.height) || 0)}`);
      const padding = cellPaddingStyle(el, cell.tc);
      if (padding) styles.push(padding);
      td.setAttribute("style", styles.join(";"));
      for (const p of cellParagraphs(cell.tc)) td.appendChild(paragraphDom(p, images));
      tr.appendChild(td);
    }
    table.appendChild(tr);
  }
  return table;
};

const inlineTableDom = (el, images) => {
  const wrap = document.createElement("span");
  wrap.className = "hwp-inline-table-wrap";
  wrap.title = "글과 같은 줄에 있는 표예요. AI에게 부탁하거나 한글에서 고칠 수 있어요.";
  const pos = child(el, "hp:pos");
  if (pos?.attrs.treatAsChar !== "1") {
    // 문단 기준으로 놓인 표: 글 아래 따로 한 덩어리로 (convert.js가 글 뒤로 옮겨 둔다)
    wrap.classList.add("is-block");
    const outer = child(el, "hp:outMargin");
    const align = (pos?.attrs.horzAlign || "LEFT").toUpperCase();
    wrap.style.marginTop = pt(Math.max(0, signed(outer?.attrs.top)));
    wrap.style.marginBottom = pt(Math.max(0, signed(outer?.attrs.bottom)));
    if (align === "CENTER") wrap.dataset.align = "center";
    else if (align === "RIGHT") wrap.dataset.align = "right";
    else wrap.style.paddingLeft = pt(Math.max(0, signed(pos?.attrs.horzOffset)));
  }
  wrap.appendChild(tableDom(el, images));
  return wrap;
};

// ── 그리기 개체 (사각형·타원·선·다각형·묶음, 글상자) ─────────────────────
// 묶음(hp:container) 안 개체의 자리·크기는 renderingInfo의 행렬(이동 → 묶음 단계마다 크기·회전)을 차례로 곱해 구한다.
// 맨 위 개체는 hp:sz 크기의 상자에 그리고(자리는 그림과 같은 규칙), 이동 행렬은 빼고 크기·회전만 쓴다.

const SHAPE_NAMES = new Set(["hp:rect", "hp:ellipse", "hp:line", "hp:polygon", "hp:curve", "hp:arc", "hp:connectLine", "hp:container", "hp:pic", "hp:textart"]);
const SVG = "http://www.w3.org/2000/svg";

/** 행렬 [a, b, c, d, e, f]: x' = a·x + b·y + c, y' = d·x + e·y + f */
const matrixOf = (el) => ["e1", "e2", "e3", "e4", "e5", "e6"].map((key) => Number(el.attrs[key]) || 0);
const multiply = ([a1, b1, c1, d1, e1, f1], [a2, b2, c2, d2, e2, f2]) => [a1 * a2 + b1 * d2, a1 * b2 + b1 * e2, a1 * c2 + b1 * f2 + c1, d1 * a2 + e1 * d2, d1 * b2 + e1 * e2, d1 * c2 + e1 * f2 + f1];
const apply = ([a, b, c, d, e, f], [x, y]) => [a * x + b * y + c, d * x + e * y + f];
const IDENTITY = [1, 0, 0, 0, 1, 0];

/** 개체 좌표 → 맨 위 개체 상자 좌표 (top: 맨 위 개체면 이동을 빼고 크기·회전만) */
const shapeMatrix = (el, top) => {
  const list = child(el, "hp:renderingInfo")?.children.filter((item) => item.name && /Matrix$/.test(item.name)) || [];
  let matrix = IDENTITY;
  for (const item of list) {
    if (top && item.name === "hc:transMatrix") continue;
    matrix = multiply(matrix, matrixOf(item));
  }
  return matrix;
};

const LINE_DASH = { DASH: "6 3", DOT: "1.5 2", DASH_DOT: "6 2 1.5 2", DASH_DOT_DOT: "6 2 1.5 2 1.5 2", LONG_DASH: "10 4", CIRCLE: "1 2" };
/** 선 모양: { width(px), color, dash } (없으면 null) */
const strokeOf = (el) => {
  const line = child(el, "hp:lineShape");
  if (!line || !line.attrs.style || line.attrs.style === "NONE") return null;
  const color = cssColor(line.attrs.color, "#000000");
  return { width: Math.max(0.75, (Number(line.attrs.width) || 0) * HWPUNIT_TO_PX), color, dash: LINE_DASH[line.attrs.style] || null, double: /SLIM|THICK|DOUBLE/.test(line.attrs.style) };
};

/** 채움: CSS 배경 (없으면 "") */
const fillOf = (el) => {
  const brush = child(el, "hc:fillBrush");
  const win = child(brush, "hc:winBrush");
  const gradation = child(brush, "hc:gradation");
  if (gradation) {
    const colors = elements(gradation, "hc:color").map((item) => cssColor(item.attrs.value)).filter(Boolean);
    if (colors.length) {
      const list = colors.length > 1 ? colors : [colors[0], colors[0]];
      return gradation.attrs.type === "LINEAR" || !gradation.attrs.type ? `linear-gradient(${(((180 - (Number(gradation.attrs.angle) || 0)) % 360) + 360) % 360}deg, ${list.join(", ")})` : `radial-gradient(${list.join(", ")})`;
    }
  }
  const face = cssColor(win?.attrs.faceColor);
  if (!face) return "";
  // alpha: 0은 불투명, 255는 투명
  const alpha = Math.max(0, Math.min(255, Number(win.attrs.alpha) || 0));
  return alpha ? `color-mix(in srgb, ${face} ${Math.round((1 - alpha / 255) * 100)}%, transparent)` : face;
};

/** 글상자 글 (hp:drawText) */
const drawTextDom = (el, images, box) => {
  const draw = child(el, "hp:drawText");
  const sub = child(draw, "hp:subList");
  if (!sub) return null;
  const margin = child(draw, "hp:textMargin");
  const text = document.createElement("div");
  text.className = `hwp-shape-text va-${String(sub.attrs.vertAlign || "TOP").toLowerCase()}`;
  const side = (key) => Math.max(0, signed(margin?.attrs[key])) * HWPUNIT_TO_PX;
  Object.assign(text.style, { left: `${box.left}px`, top: `${box.top}px`, width: `${box.width}px`, height: `${box.height}px`, padding: `${side("top")}px ${side("right")}px ${side("bottom")}px ${side("left")}px` });
  for (const p of elements(sub, "hp:p")) text.appendChild(paragraphDom(p, images));
  return text;
};

/**
 * 개체의 자리: 맨 위 개체 상자 좌표로 옮기는 행렬과 그 상자(px). top: 맨 위 개체(상자 왼쪽 위에서 시작)
 * @returns {{ matrix: number[], ow: number, oh: number, corners: number[][], box: { left, top, width, height } }}
 */
export const shapeGeometry = (el, top) => {
  let matrix = shapeMatrix(el, top);
  const org = child(el, "hp:orgSz");
  const ow = Number(org?.attrs.width) || Number(child(el, "hp:sz")?.attrs.width) || 0;
  const oh = Number(org?.attrs.height) || Number(child(el, "hp:sz")?.attrs.height) || 0;
  if (top) {
    // 맨 위 개체는 상자 왼쪽 위에서 시작한다 (크기 행렬의 이동 몫은 자리 행렬과 짝이라 뺀 만큼 맞춘다)
    const moved = [[0, 0], [ow, 0], [ow, oh], [0, oh]].map((point) => apply(matrix, point));
    matrix = [matrix[0], matrix[1], matrix[2] - Math.min(...moved.map(([x]) => x)), matrix[3], matrix[4], matrix[5] - Math.min(...moved.map(([, y]) => y))];
  }
  const corners = [[0, 0], [ow, 0], [ow, oh], [0, oh]].map((point) => apply(matrix, point));
  const xs = corners.map(([x]) => x);
  const ys = corners.map(([, y]) => y);
  const box = { left: Math.min(...xs) * HWPUNIT_TO_PX, top: Math.min(...ys) * HWPUNIT_TO_PX, width: (Math.max(...xs) - Math.min(...xs)) * HWPUNIT_TO_PX, height: (Math.max(...ys) - Math.min(...ys)) * HWPUNIT_TO_PX };
  return { matrix, ow, oh, corners, box };
};

/** 개체 하나를 그린다. layer: { box(div), svg } */
const drawShape = (el, images, layer, top) => {
  if (el.name === "hp:container") {
    for (const item of el.children) if (item.name && SHAPE_NAMES.has(item.name)) drawShape(item, images, layer, false);
    return;
  }
  const { matrix, ow, oh, corners, box } = shapeGeometry(el, top);
  const stroke = strokeOf(el);
  const fill = fillOf(el);
  const point = ([x, y]) => `${(x * HWPUNIT_TO_PX).toFixed(2)},${(y * HWPUNIT_TO_PX).toFixed(2)}`;
  const vector = (tag, attrs) => {
    const node = document.createElementNS(SVG, tag);
    for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
    if (stroke) {
      node.setAttribute("stroke", stroke.color);
      node.setAttribute("stroke-width", String(stroke.width));
      if (stroke.dash) node.setAttribute("stroke-dasharray", stroke.dash);
    } else node.setAttribute("stroke", "none");
    layer.svg.appendChild(node);
    return node;
  };
  const rotated = Math.abs(matrix[1]) > 1e-6 || Math.abs(matrix[3]) > 1e-6;
  if (el.name === "hp:pic") {
    const img = findFirst(el, "hc:img");
    const url = img ? images.url(img.attrs.binaryItemIDRef) : null;
    if (!url) return;
    const image = document.createElement("img");
    image.src = url;
    image.alt = "";
    image.draggable = false;
    Object.assign(image.style, { position: "absolute", left: `${box.left}px`, top: `${box.top}px`, width: `${box.width}px`, height: `${box.height}px` });
    layer.box.appendChild(image);
    return;
  }
  if ((el.name === "hp:rect" || el.name === "hp:ellipse" || el.name === "hp:textart") && !rotated) {
    const div = document.createElement("div");
    div.className = "hwp-shape-box";
    Object.assign(div.style, { left: `${box.left}px`, top: `${box.top}px`, width: `${box.width}px`, height: `${box.height}px` });
    if (fill) div.style.background = fill;
    if (stroke) div.style.border = `${stroke.double ? Math.max(3, stroke.width) : stroke.width}px ${stroke.double ? "double" : stroke.dash ? (stroke.dash.startsWith("1") ? "dotted" : "dashed") : "solid"} ${stroke.color}`;
    // 둥근 모서리 (ratio: 짧은 변에 대한 % 반지름)
    if (el.name === "hp:ellipse") div.style.borderRadius = "50%";
    else if (Number(el.attrs.ratio) > 0) div.style.borderRadius = `${(Math.min(box.width, box.height) * Number(el.attrs.ratio)) / 200}px`;
    layer.box.appendChild(div);
  } else if (el.name === "hp:rect" || el.name === "hp:ellipse") {
    vector("polygon", { points: corners.map(point).join(" "), fill: fill && !fill.includes("gradient") ? fill : "none" });
  } else if (el.name === "hp:line" || el.name === "hp:connectLine") {
    const start = child(el, "hp:startPt") || child(el, "hc:startPt");
    const end = child(el, "hp:endPt") || child(el, "hc:endPt");
    const a = apply(matrix, [Number(start?.attrs.x) || 0, Number(start?.attrs.y) || 0]);
    const b = apply(matrix, [Number(end?.attrs.x) || ow, Number(end?.attrs.y) || oh]);
    vector("line", { x1: (a[0] * HWPUNIT_TO_PX).toFixed(2), y1: (a[1] * HWPUNIT_TO_PX).toFixed(2), x2: (b[0] * HWPUNIT_TO_PX).toFixed(2), y2: (b[1] * HWPUNIT_TO_PX).toFixed(2) });
  } else if (el.name === "hp:polygon" || el.name === "hp:curve" || el.name === "hp:arc") {
    const points = elements(el, "hc:pt").map((item) => apply(matrix, [Number(item.attrs.x) || 0, Number(item.attrs.y) || 0]));
    if (points.length > 1) vector(el.name === "hp:polygon" ? "polygon" : "polyline", { points: points.map(point).join(" "), fill: el.name === "hp:polygon" && fill && !fill.includes("gradient") ? fill : "none" });
  }
  const text = drawTextDom(el, images, box);
  if (text) layer.box.appendChild(text);
};

/** 그리기 개체(맨 위): hp:sz 크기의 상자에 그린다 */
const shapeDom = (el, images) => {
  const size = child(el, "hp:sz");
  const width = (Number(size?.attrs.width) || 0) * HWPUNIT_TO_PX;
  const height = (Number(size?.attrs.height) || 0) * HWPUNIT_TO_PX;
  const wrap = document.createElement("span");
  wrap.className = "hwp-pic hwp-shape-wrap";
  placeObject(wrap, el);
  const box = document.createElement("span");
  box.className = "hwp-shape";
  Object.assign(box.style, { width: `${width}px`, height: `${height}px` });
  const svg = document.createElementNS(SVG, "svg");
  svg.setAttribute("class", "hwp-shape-svg");
  svg.setAttribute("width", String(Math.max(1, width)));
  svg.setAttribute("height", String(Math.max(1, height)));
  svg.setAttribute("overflow", "visible");
  box.appendChild(svg);
  try {
    drawShape(el, images, { box, svg }, true);
  } catch {
    // 그리지 못한 개체는 빈 상자로 둔다 (저장은 그대로)
  }
  wrap.appendChild(box);
  return wrap;
};

/** 형식이 그리는 개체 (없으면 null: 공통 표시로 그린다) */
export const renderObject = (kind, el, images) => {
  if (kind === "pic") return pictureDom(el, images);
  if (kind === "shape" && child(el, "hp:sz")) return shapeDom(el, images);
  if (kind === "tbl") return inlineTableDom(el, images);
  return null;
};
