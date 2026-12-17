// 표 칸 채우기(set_table_cells)에서 AI가 준 (행,열)을 실제 칸으로 풀기 (형식 공용).
// 합친 칸은 그 칸이 덮는 아무 (행,열)로 가리킬 수 있다. 같은 칸을 두 번 가리키면 뒤엣것이 앞엣것을 지우므로 고치기 전에 알린다.
import { OpError } from "./commands.js";

const span = (cell) => (cell.rowSpan > 1 || cell.colSpan > 1 ? `(${cell.row + 1},${cell.col + 1})~(${cell.row + cell.rowSpan},${cell.col + cell.colSpan})` : `(${cell.row + 1},${cell.col + 1})`);

const PADDING_SIDES = ["top", "bottom", "left", "right"];

/** 칸 안 여백 mm → HWPUNIT(1/100pt). 쪽마다 { top, bottom, left, right } 중 준 것만 */
export const paddingUnits = (paddingMm) => Object.fromEntries(Object.entries(paddingMm || {}).map(([side, mm]) => [side, Math.round((mm * 7200) / 25.4)]));

// ── 칸 테두리·배경 (format.border, format.background) ─────────────────
// 선 하나: "none" 또는 { type, width_mm, color } (준 것만 바꾼다). 값은 HWPX borderFill 모양 { type, width: "0.4 mm", color }으로 푼다.

export const CELL_SIDES = ["top", "bottom", "left", "right"];
const OPPOSITE = { top: "bottom", bottom: "top", left: "right", right: "left" };
const LINE_TYPES = { solid: "SOLID", dash: "DASH", dot: "DOT", dash_dot: "DASH_DOT", dash_dot_dot: "DASH_DOT_DOT", long_dash: "LONG_DASH", double: "DOUBLE_SLIM", none: "NONE" };
// 한글이 고를 수 있는 선 굵기 (OWPML LineWidth). 다른 값은 가장 가까운 것으로 맞춘다
export const LINE_WIDTHS_MM = [0.1, 0.12, 0.15, 0.2, 0.25, 0.3, 0.4, 0.5, 0.6, 0.7, 1.0, 1.5, 2.0, 3.0, 4.0, 5.0];
const widthText = (mm) => `${mm === Math.floor(mm) ? mm.toFixed(1) : String(mm)} mm`;
const COLOR = /^#[0-9a-f]{6}$/i;

/** 선 하나를 검사해 { type?, width?, color? }로 푼다 */
const lineSpec = (value, where) => {
  if (value === "none") return { type: "NONE" };
  if (!value || typeof value !== "object" || Array.isArray(value) || !Object.keys(value).length) throw new OpError(`${where}에 "none" 또는 { type, width_mm, color } 중 하나 이상을 주세요.`);
  const spec = {};
  for (const key of Object.keys(value)) if (!["type", "width_mm", "color"].includes(key)) throw new OpError(`${where}에 알 수 없는 항목: ${key} (type, width_mm, color)`);
  if (value.type !== undefined) {
    if (!LINE_TYPES[value.type]) throw new OpError(`${where}.type은 ${Object.keys(LINE_TYPES).join(", ")} 중 하나예요.`);
    spec.type = LINE_TYPES[value.type];
  }
  if (value.width_mm !== undefined) {
    if (!(typeof value.width_mm === "number" && Number.isFinite(value.width_mm) && value.width_mm > 0 && value.width_mm <= 5)) throw new OpError(`${where}.width_mm은 0보다 크고 5 이하인 mm예요 (한글 선 굵기 ${LINE_WIDTHS_MM.join("·")}).`);
    const nearest = LINE_WIDTHS_MM.reduce((best, mm) => (Math.abs(mm - value.width_mm) < Math.abs(best - value.width_mm) ? mm : best));
    spec.width = widthText(nearest);
    if (Math.abs(nearest - value.width_mm) > 1e-9) spec.snapped = `${value.width_mm}mm → ${nearest}mm`;
  }
  if (value.color !== undefined) {
    if (typeof value.color !== "string" || !COLOR.test(value.color)) throw new OpError(`${where}.color는 "#000000" 꼴의 색이에요.`);
    spec.color = value.color.toUpperCase();
  }
  return spec;
};

/** format.border 검사 → { top?, bottom?, left?, right? } (all은 네 변, 따로 준 변이 이긴다) */
const cellBorderSides = (border, where = "format.border") => {
  if (!border || typeof border !== "object" || Array.isArray(border) || !Object.keys(border).length) throw new OpError(`${where}에 all, top, bottom, left, right 중 하나 이상을 주세요.`);
  for (const key of Object.keys(border)) if (!["all", ...CELL_SIDES].includes(key)) throw new OpError(`${where}에 알 수 없는 변: ${key} (all, top, bottom, left, right. 표 바깥·안쪽 선은 format_table의 outer·inner)`);
  const sides = {};
  if (border.all !== undefined) { const spec = lineSpec(border.all, `${where}.all`); for (const side of CELL_SIDES) sides[side] = spec; }
  for (const side of CELL_SIDES) if (border[side] !== undefined) sides[side] = { ...(sides[side] || {}), ...lineSpec(border[side], `${where}.${side}`) };
  return sides;
};

const validateBackground = (value) => {
  if (value === "none") return null;
  if (typeof value !== "string" || !COLOR.test(value)) throw new OpError('format.background는 "#FFFF99" 꼴의 색 또는 "none"(배경 지우기)이에요.');
  return value.toUpperCase();
};

/**
 * 표의 모든 칸 (format_table): 표 짜임(tableGrid)의 칸마다 { row, col, format } (1부터).
 * format.border에는 all·outer(표 바깥)·inner(칸 사이)·top·bottom·left·right(표의 그 바깥 변)를 쓸 수 있고 칸마다 네 변으로 푼다.
 */
export const everyCell = (grid, format) => {
  const border = format?.border;
  let plan = null;
  if (border !== undefined) {
    if (!border || typeof border !== "object" || Array.isArray(border) || !Object.keys(border).length) throw new OpError("format.border에 all, outer, inner, top, bottom, left, right 중 하나 이상을 주세요.");
    for (const key of Object.keys(border)) if (!["all", "outer", "inner", ...CELL_SIDES].includes(key)) throw new OpError(`format.border에 알 수 없는 변: ${key} (all, outer, inner, top, bottom, left, right)`);
    plan = Object.fromEntries(Object.entries(border).map(([key, value]) => [key, lineSpec(value, `format.border.${key}`)]));
  }
  return grid.rows.flatMap((row) => row.cells.map((cell) => {
    if (!plan) return { row: cell.row + 1, col: cell.col + 1, format };
    const edge = { top: cell.row === 0, bottom: cell.row + cell.rowSpan >= grid.rowCount, left: cell.col === 0, right: cell.col + cell.colSpan >= grid.colCount };
    const sides = {};
    for (const side of CELL_SIDES) {
      // 넓은 것부터 좁은 것 차례로 덮는다: all < outer/inner < 표의 그 변
      let spec = plan.all ? { ...plan.all } : null;
      const ring = edge[side] ? plan.outer : plan.inner;
      if (ring) spec = { ...(spec || {}), ...ring };
      if (edge[side] && plan[side]) spec = { ...(spec || {}), ...plan[side] };
      if (spec) sides[side] = spec;
    }
    const { border: _border, ...rest } = format;
    const next = { ...rest, ...(Object.keys(sides).length ? { [RESOLVED_BORDER]: sides } : {}) };
    return { row: cell.row + 1, col: cell.col + 1, format: Object.keys(next).length || Object.getOwnPropertySymbols(next).length ? next : undefined };
  })).filter((cell) => cell.format !== undefined);
};

// format_table이 이미 칸마다 풀어 둔 테두리 (옆 칸으로 번지지 않는다)
const RESOLVED_BORDER = Symbol("resolvedBorder");

/** 칸을 쓰기 전에 서식도 모두 검사한다 (뒤 칸의 잘못된 서식 때문에 앞 칸만 바뀌지 않게). */
const validateFormat = (format) => {
  if (format === undefined) return;
  const resolved = format && typeof format === "object" && format[RESOLVED_BORDER];
  if (!format || typeof format !== "object" || Array.isArray(format) || (!Object.keys(format).length && !resolved)) throw new OpError("format에 바꿀 칸 서식을 주세요.");
  for (const key of Object.keys(format)) if (!["size", "bold", "align", "vertical_align", "line_spacing", "padding_mm", "border", "background", "font"].includes(key)) throw new OpError(`알 수 없는 칸 서식: ${key}`);
  if (format.border !== undefined) cellBorderSides(format.border);
  if (format.background !== undefined) validateBackground(format.background);
  if (format.font !== undefined && (typeof format.font !== "string" || !format.font.trim())) throw new OpError("format.font에 글꼴 이름을 주세요.");
  if (format.bold !== undefined && typeof format.bold !== "boolean") throw new OpError("format.bold는 true 또는 false예요.");
  if (format.padding_mm !== undefined) {
    const padding = format.padding_mm;
    if (!padding || typeof padding !== "object" || Array.isArray(padding) || !Object.keys(padding).length) throw new OpError("format.padding_mm에 { top, bottom, left, right } 중 하나 이상을 mm로 주세요.");
    for (const [side, value] of Object.entries(padding)) {
      if (!PADDING_SIDES.includes(side)) throw new OpError(`format.padding_mm에 알 수 없는 쪽: ${side} (top, bottom, left, right)`);
      if (!(typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 30)) throw new OpError(`format.padding_mm.${side}는 0~30mm 사이 숫자예요.`);
    }
  }
  if (format.size !== undefined && !(typeof format.size === "number" && Number.isFinite(format.size) && format.size >= 1 && format.size <= 200)) throw new OpError("format.size는 1~200pt 사이 숫자예요.");
  if (format.align !== undefined && !["left", "center", "right", "justify", "distribute"].includes(format.align)) throw new OpError("format.align은 left, center, right, justify, distribute 중 하나예요.");
  if (format.vertical_align !== undefined && !["top", "center", "bottom"].includes(format.vertical_align)) throw new OpError("format.vertical_align은 top, center, bottom 중 하나예요.");
  if (format.line_spacing !== undefined && !(typeof format.line_spacing === "number" && Number.isFinite(format.line_spacing) && format.line_spacing > 0 && format.line_spacing <= 1000)) throw new OpError("format.line_spacing은 0보다 크고 1000 이하인 줄 간격(%)이에요.");
};

/**
 * 칸 테두리·배경 계획. 한글·Word는 맞닿은 두 칸의 선을 칸마다 따로 적으므로, 한 칸의 아래 선을 바꾸면
 * 아래 칸의 위 선도 같게 바꾼다 (그래야 한글에서 굵기가 섞여 보이지 않는다). 직접 준 칸의 변이 옆 칸에서 번져 온 것보다 앞선다.
 * 옆 칸이 이 칸보다 넓으면(합친 칸) 그 칸의 다른 이웃 선까지 바뀌므로 건드리지 않고 알린다.
 * @param {Array<{ cell, format }>} targets resolveCells 결과
 * @param {(row: number, col: number) => object|null} cellAt 0부터 센 자리 → 칸
 * @returns {{ plans: Map<object, { cell, sides: object, fill?: string|null }>, notes: string[] }} plans의 열쇠는 칸 tc
 */
export const planCellBorders = (targets, cellAt) => {
  const plans = new Map();
  const notes = new Set();
  const planOf = (cell) => {
    if (!plans.has(cell.tc)) plans.set(cell.tc, { cell, sides: {}, explicit: new Set() });
    return plans.get(cell.tc);
  };
  const spread = [];
  for (const { cell, format } of targets) {
    if (!format) continue;
    const resolved = format[RESOLVED_BORDER];
    const sides = resolved || (format.border !== undefined ? cellBorderSides(format.border) : null);
    if (sides) {
      const plan = planOf(cell);
      for (const [side, spec] of Object.entries(sides)) {
        if (spec.snapped) notes.add(`선 굵기 ${spec.snapped}: 한글이 고를 수 있는 굵기로 맞췄어요.`);
        const { snapped: _snapped, ...clean } = spec;
        plan.sides[side] = clean;
        plan.explicit.add(side);
        if (!resolved) spread.push({ cell, side, spec: clean });
      }
    }
    if (format.background !== undefined) planOf(cell).fill = validateBackground(format.background);
  }
  for (const { cell, side, spec } of spread) {
    // 이 변에 맞닿은 칸들 (합친 칸은 한 번만)
    const along = side === "top" || side === "bottom" ? { from: cell.col, count: cell.colSpan } : { from: cell.row, count: cell.rowSpan };
    const across = { top: cell.row - 1, bottom: cell.row + cell.rowSpan, left: cell.col - 1, right: cell.col + cell.colSpan }[side];
    const seen = new Set();
    for (let i = along.from; i < along.from + along.count; i += 1) {
      const neighbor = side === "top" || side === "bottom" ? cellAt(across, i) : cellAt(i, across);
      if (!neighbor || neighbor.tc === cell.tc || seen.has(neighbor.tc)) continue;
      seen.add(neighbor.tc);
      const start = side === "top" || side === "bottom" ? neighbor.col : neighbor.row;
      const length = side === "top" || side === "bottom" ? neighbor.colSpan : neighbor.rowSpan;
      if (start < along.from || start + length > along.from + along.count) {
        notes.add(`(${neighbor.row + 1},${neighbor.col + 1}) 칸은 합친 칸이라 맞닿은 선을 그대로 두었어요. 같게 하려면 그 칸도 직접 주세요.`);
        continue;
      }
      const plan = planOf(neighbor);
      const facing = OPPOSITE[side];
      if (plan.explicit.has(facing)) continue;
      plan.sides[facing] = { ...(plan.sides[facing] || {}), ...spec };
    }
  }
  for (const plan of plans.values()) delete plan.explicit;
  return { plans, notes: [...notes] };
};

/** 칸 테두리 한 변을 읽기 좋게: "실선 0.4mm" */
export const describeLine = (line) => {
  if (!line || line.type === "NONE") return "없음";
  if (line.type === "STYLE") return "표 스타일";
  const name = { SOLID: "실선", DASH: "파선", DOT: "점선", DASH_DOT: "일점쇄선", DASH_DOT_DOT: "이점쇄선", LONG_DASH: "긴 파선", DOUBLE_SLIM: "이중선" }[line.type] || line.type.toLowerCase();
  const width = String(line.width || "").replace(/\s+/g, "");
  const color = line.color && line.color.toUpperCase() !== "#000000" ? ` ${line.color.toUpperCase()}` : "";
  return `${name} ${width}${color}`;
};

/** 네 변 + 배경을 짧게: "테두리 실선 0.12mm" / "테두리 위 실선 0.4mm, 나머지 실선 0.12mm" */
export const describeCellBorder = (fill) => {
  if (!fill) return "";
  const lines = Object.fromEntries(CELL_SIDES.map((side) => [side, describeLine(fill[side])]));
  const names = { top: "위", bottom: "아래", left: "왼쪽", right: "오른쪽" };
  const counts = new Map();
  for (const side of CELL_SIDES) counts.set(lines[side], (counts.get(lines[side]) || 0) + 1);
  const common = [...counts.entries()].sort((a, b) => b[1] - a[1])[0][0];
  const odd = CELL_SIDES.filter((side) => lines[side] !== common).map((side) => `${names[side]} ${lines[side]}`);
  const border = odd.length ? `테두리 ${odd.join(", ")}, 나머지 ${common}` : `테두리 ${common}`;
  return fill.fill ? `${border}, 배경 ${fill.fill.toUpperCase()}` : border;
};

/**
 * 표 읽기(include_format)의 테두리 표시: 표에서 가장 많은 칸 테두리를 한 번만 알리고, 그와 다른 칸에만 적는다
 * (칸마다 같은 테두리를 되풀이하면 AI가 읽을 글만 길어진다).
 * @param {Map<object, string>} looks 칸 tc → describeCellBorder 글
 * @returns {{ common: string, of: (tc) => string }}
 */
export const borderReading = (looks) => {
  const counts = new Map();
  for (const text of looks.values()) counts.set(text, (counts.get(text) || 0) + 1);
  const common = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? "";
  return { common, of: (tc) => (looks.get(tc) && looks.get(tc) !== common ? looks.get(tc) : "") };
};

/**
 * @param {Array<{ row, col, text }>} cells AI가 준 칸들 (1부터)
 * @param {(row: number, col: number) => object|null} cellAt 0부터 센 자리 → 칸 { tc, row, col, rowSpan, colSpan }
 * @param {{ number: number, rowCount: number, colCount: number }} table
 * @returns {{ targets: Array<{ cell, text }>, notes: string[] }}
 */
export const resolveCells = (cells, cellAt, { number, rowCount, colCount }) => {
  if (!Array.isArray(cells) || !cells.length) throw new OpError("고칠 칸(cells)을 주세요: [{ row, col, text }].");
  const targets = [];
  const notes = [];
  const seen = new Map();
  for (const { row, col, text, format } of cells) {
    validateFormat(format);
    if (typeof text !== "string" && !(text === undefined && format)) throw new OpError(`(${row},${col}) 칸에 넣을 text를 주세요 (칸을 비우려면 빈 글 "").`);
    const cell = cellAt(Number(row) - 1, Number(col) - 1);
    if (!cell) throw new OpError(`표 ${number}에 (${row},${col}) 칸이 없어요. 이 표는 ${rowCount}행 × ${colCount}열이에요.`);
    const earlier = seen.get(cell.tc);
    if (earlier) throw new OpError(`(${earlier.row},${earlier.col})과 (${row},${col})은 같은 ${cell.rowSpan > 1 || cell.colSpan > 1 ? "합친 칸" : "칸"} ${span(cell)}이에요. 한 번만 주세요 (뒤엣것이 앞엣것을 지워요).`);
    seen.set(cell.tc, { row, col });
    if (cell.row + 1 !== Number(row) || cell.col + 1 !== Number(col)) notes.push(`(${row},${col})은 합친 칸 ${span(cell)}이라 그 칸에 썼어요.`);
    targets.push({ cell, text, format });
  }
  return { targets, notes };
};

/** 새 표의 열 너비 비율을 확인한다 (예: [1, 4]). 열마다 하나, 가장 좁은 열도 표 폭의 2%는 되어야 글자가 들어간다 */
export const columnRatio = (widths, colCount) => {
  if (!Array.isArray(widths) || widths.length !== colCount || !widths.every((value) => Number.isFinite(value) && value > 0)) {
    throw new OpError(`widths에 열 너비 비율을 열 수(${colCount})만큼 0보다 큰 숫자로 주세요 (예: [1, 4]).`);
  }
  const total = widths.reduce((sum, value) => sum + value, 0);
  if (widths.some((value) => value / total < 0.02)) throw new OpError("widths에서 너무 좁은 열이 있어요. 가장 좁은 열도 표 폭의 2% 이상으로 주세요.");
  return widths;
};
