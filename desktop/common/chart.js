// 차트 그리기: 항목·값 → SVG 글. 앱 화면이 이 SVG를 캔버스에서 PNG로 바꿔 그림으로 넣는다
// (사람의 '그래프' 창과 AI의 insert_chart가 같은 길을 쓴다). 순수 함수라 Node 시험에서도 돌 수 있다.
// 흑백 인쇄에서도 구분되게 색의 밝기를 서로 다르게 고르고, 막대·점에는 얇은 진한 테두리를 둔다.

export const CHART_TYPES = { bar: "세로 막대", barh: "가로 막대", line: "꺾은선", pie: "원형" };
export const MAX_CHART_LABELS = 60;
export const MAX_CHART_SERIES = 8;
const FONT = "'Malgun Gothic','Apple SD Gothic Neo','Noto Sans CJK KR','Noto Sans KR',sans-serif";
// 채도를 낮추고 밝기를 번갈아 둔 여덟 색 (흑백으로 찍어도 갈린다)
const COLORS = ["#4f6f95", "#c98f4a", "#7a9a6a", "#9a6a8a", "#b8b8b8", "#8a7a5a", "#6a9aa0", "#d0b060"];
const INK = "#333333";
const GRID = "#d8d8d8";

const text = (value, max, label) => {
  const result = String(value ?? "").trim();
  if (result.length > max) throw new Error(`${label}은(는) ${max}자까지만 쓸 수 있어요.`);
  return result;
};

/** 부른 쪽이 준 값 → 검사를 마친 차트 정의. 틀리면 이유를 알리는 Error */
export const normalizeChart = (spec) => {
  if (!spec || typeof spec !== "object") throw new Error("차트 정보가 비었어요.");
  const type = spec.type ?? "bar";
  if (!Object.hasOwn(CHART_TYPES, type)) throw new Error(`차트 종류는 ${Object.keys(CHART_TYPES).join("·")} 가운데 하나로 주세요.`);
  if (!Array.isArray(spec.labels) || !spec.labels.length) throw new Error("labels에 항목 이름을 하나 이상 주세요.");
  if (spec.labels.length > MAX_CHART_LABELS) throw new Error(`항목은 ${MAX_CHART_LABELS}개까지만 그릴 수 있어요.`);
  const labels = spec.labels.map((item) => text(item, 40, "항목 이름"));
  if (!Array.isArray(spec.series) || !spec.series.length) throw new Error("series에 값 묶음을 하나 이상 주세요 (예: [{ name: '매출', values: [1, 2, 3] }]).");
  if (spec.series.length > MAX_CHART_SERIES) throw new Error(`값 묶음은 ${MAX_CHART_SERIES}개까지만 그릴 수 있어요.`);
  const series = spec.series.map((item, index) => {
    if (!item || !Array.isArray(item.values)) throw new Error(`series[${index}]에 values 배열을 주세요.`);
    if (item.values.length !== labels.length) throw new Error(`series[${index}]의 값이 ${item.values.length}개예요. 항목(${labels.length}개)과 같은 수로 주세요.`);
    const values = item.values.map((value) => {
      const number = typeof value === "string" && value.trim() ? Number(value.replace(/,/g, "")) : value;
      if (typeof number !== "number" || !Number.isFinite(number)) throw new Error(`series[${index}]의 값에 숫자가 아닌 것이 있어요: ${JSON.stringify(value)}`);
      return number;
    });
    return { name: text(item.name ?? "", 40, "값 묶음 이름"), values };
  });
  if (type === "pie") {
    if (series[0].values.some((value) => value < 0)) throw new Error("원형 차트의 값은 0 이상이어야 해요.");
    if (!series[0].values.some((value) => value > 0)) throw new Error("원형 차트는 0보다 큰 값이 하나는 있어야 해요.");
  }
  const size = (value, fallback) => {
    if (value === undefined || value === null || value === "") return fallback;
    const number = Number(value);
    if (!Number.isFinite(number) || number < 240 || number > 2000) throw new Error("차트 크기는 240~2000 사이로 주세요.");
    return Math.round(number);
  };
  return { type, title: text(spec.title ?? "", 100, "제목"), labels, series, width: size(spec.width, 640), height: size(spec.height, 400) };
};

/**
 * 표처럼 적은 글 → { labels, series }. 한 줄에 `항목, 값, 값…` (쉼표·탭·공백 여러 칸으로 나눈다).
 * 첫 줄의 값 칸이 숫자가 아니면 머리 줄로 보고 값 묶음 이름으로 쓴다. 숫자 안의 쉼표(1,200)는 따옴표로 묶거나 쓰지 않는다.
 */
export const parseChartTable = (input) => {
  const lines = String(input ?? "").split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  if (!lines.length) throw new Error("항목과 값을 한 줄에 하나씩 적어 주세요. 예: 1월, 120");
  const split = (line) => (line.includes("\t") ? line.split("\t") : line.includes(",") ? line.split(",") : line.split(/\s{2,}|\s(?=[-+]?[\d.]+(?:\s|$))/)).map((cell) => cell.trim());
  const rows = lines.map(split);
  const numeric = (cell) => cell !== "" && Number.isFinite(Number(cell.replace(/,/g, "")));
  const hasHeader = rows.length > 1 && rows[0].slice(1).some((cell) => !numeric(cell)) && rows[0].length > 1;
  const header = hasHeader ? rows.shift() : null;
  const width = Math.max(...rows.map((row) => row.length));
  if (width < 2) throw new Error("각 줄에 항목과 값을 쉼표나 탭으로 나눠 적어 주세요. 예: 1월, 120");
  const labels = rows.map((row) => row[0]);
  const series = [];
  for (let col = 1; col < width; col += 1) {
    series.push({
      name: header?.[col] || (width > 2 ? `값 ${col}` : ""),
      values: rows.map((row, index) => {
        const cell = row[col] ?? "";
        if (!numeric(cell)) throw new Error(`${index + 1}번째 줄 '${row[0]}'의 ${col}번째 값이 숫자가 아니에요: ${cell || "(빈칸)"}`);
        return Number(cell.replace(/,/g, ""));
      }),
    });
  }
  return { labels, series };
};

const esc = (value) => String(value).replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
const num = (value) => Math.round(value * 100) / 100;
/** 값을 그대로 적는다. 금액이 반올림되어 보이면 안 되므로 큰 수도 자릿수를 줄이지 않는다 (123,456을 123500으로 적던 것) */
const fmt = (value) => {
  if (Math.abs(value) >= 1e15 || (value !== 0 && Math.abs(value) < 0.01)) return String(Number(value.toPrecision(4)));
  return Number(value.toFixed(2)).toLocaleString("en-US");
};
/** 글의 대략 너비 (글자 크기 1 기준: 한글 1, 숫자·영문 0.56, 쉼표·점·빈칸 0.3) */
const widthOf = (text) => [...text].reduce((sum, char) => sum + (/[,.\s]/.test(char) ? 0.3 : char.charCodeAt(0) < 0x250 ? 0.56 : 1), 0);
/** 항목 이름을 낱말 사이에서 두 줄까지 나눈다. 들어가지 않으면 null */
const twoLines = (label, room, size) => {
  if (widthOf(label) * size <= room) return [label];
  const words = label.split(/\s+/);
  const ways = words.slice(1).map((_, index) => [words.slice(0, index + 1).join(" "), words.slice(index + 1).join(" ")]);
  const longer = (lines) => Math.max(...lines.map(widthOf));
  const best = ways.sort((a, b) => longer(a) - longer(b))[0];
  return best && longer(best) * size <= room ? best : null;
};
/** 눈금 간격을 1·2·5 × 10^n으로 고른다 */
const niceScale = (min, max, count = 5) => {
  if (min === max) { if (max === 0) max = 1; else if (max > 0) min = 0; else max = 0; }
  const span = max - min;
  const raw = span / count;
  const power = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 5, 10].map((mult) => mult * power).find((value) => value >= raw);
  const low = Math.floor(min / step) * step, high = Math.ceil(max / step) * step;
  const ticks = [];
  for (let value = low; value <= high + step / 2; value += step) ticks.push(num(value));
  return { low: ticks[0], high: ticks.at(-1), ticks };
};
const clip = (label, limit) => (label.length > limit ? `${label.slice(0, Math.max(1, limit - 1))}…` : label);

/** 정의(normalizeChart를 거친 것) → { svg, width, height } */
export const chartSvg = (spec) => {
  const chart = normalizeChart(spec);
  const { type, title, labels, series, width, height } = chart;
  const out = [];
  const T = (x, y, body, { anchor = "start", size = 12, weight = "normal", fill = INK, rotate = 0 } = {}) =>
    out.push(`<text x="${num(x)}" y="${num(y)}" text-anchor="${anchor}" font-size="${size}" font-weight="${weight}" fill="${fill}"${rotate ? ` transform="rotate(${rotate} ${num(x)} ${num(y)})"` : ""}>${esc(body)}</text>`);
  const showLegend = type === "pie" || series.length > 1;
  const top = title ? 44 : 16;
  let legendBottom = 0;
  if (title) T(width / 2, 28, clip(title, Math.floor(width / 14)), { anchor: "middle", size: 18, weight: "bold" });

  // 범례는 아래쪽에 가로로 (넘치면 줄바꿈)
  const legendItems = type === "pie" ? labels : series.map((item, index) => item.name || `값 ${index + 1}`);
  const legend = () => {
    let x = 16, y = height - 14;
    const rows = [[]];
    const widths = legendItems.map((name) => 28 + Math.min(name.length, 16) * 12);
    legendItems.forEach((name, index) => {
      if (x + widths[index] > width - 12 && rows.at(-1).length) { rows.push([]); x = 16; }
      rows.at(-1).push({ name, index, x });
      x += widths[index] + 8;
    });
    const rowHeight = 20, startY = height - 10 - (rows.length - 1) * rowHeight;
    rows.forEach((row, rowIndex) => row.forEach(({ name, index, x: left }) => {
      const cy = startY + rowIndex * rowHeight;
      out.push(`<rect x="${left}" y="${cy - 10}" width="12" height="12" fill="${COLORS[index % COLORS.length]}" stroke="${INK}" stroke-width="0.6"/>`);
      T(left + 17, cy, clip(name, 16), { size: 12 });
    }));
    legendBottom = rows.length * rowHeight + 8;
  };
  if (showLegend) legend();
  const bottom = height - 10 - legendBottom;

  if (type === "pie") {
    const values = series[0].values, total = values.reduce((sum, value) => sum + value, 0);
    const radius = Math.max(40, Math.min((bottom - top) / 2 - 8, width / 2 - 70));
    const cx = width / 2, cy = top + (bottom - top) / 2;
    let angle = -Math.PI / 2;
    values.forEach((value, index) => {
      if (value <= 0) return;
      const sweep = (value / total) * Math.PI * 2;
      const mid = angle + sweep / 2;
      const color = COLORS[index % COLORS.length];
      if (sweep >= Math.PI * 2 - 1e-9) out.push(`<circle cx="${num(cx)}" cy="${num(cy)}" r="${num(radius)}" fill="${color}" stroke="#fff" stroke-width="1.5"/>`);
      else {
        const x1 = cx + radius * Math.cos(angle), y1 = cy + radius * Math.sin(angle);
        const x2 = cx + radius * Math.cos(angle + sweep), y2 = cy + radius * Math.sin(angle + sweep);
        out.push(`<path d="M${num(cx)} ${num(cy)} L${num(x1)} ${num(y1)} A${num(radius)} ${num(radius)} 0 ${sweep > Math.PI ? 1 : 0} 1 ${num(x2)} ${num(y2)} Z" fill="${color}" stroke="#fff" stroke-width="1.5"/>`);
      }
      const percent = (value / total) * 100;
      if (percent >= 4) T(cx + radius * 0.62 * Math.cos(mid), cy + radius * 0.62 * Math.sin(mid) + 4, `${Number(percent.toFixed(1))}%`, { anchor: "middle", size: 12, weight: "bold", fill: "#111" });
      angle += sweep;
    });
  } else {
    const horizontal = type === "barh";
    const all = series.flatMap((item) => item.values);
    const stackMin = Math.min(0, ...all), stackMax = Math.max(0, ...all);
    const scale = niceScale(stackMin, stackMax);
    const longest = Math.max(...labels.map(widthOf));
    const tickRoom = Math.max(...scale.ticks.map((tick) => widthOf(fmt(tick)))) * 11;
    const left = horizontal ? Math.min(200, 20 + Math.ceil(longest * 12)) : Math.max(56, Math.ceil(tickRoom) + 14);
    const right = horizontal ? Math.max(20, Math.ceil(tickRoom / 2) + 4) : 20;
    const plotLeft = left, plotRight = width - right, plotTop = top + 8;
    // 세로 막대의 항목 이름: 한두 줄로 다 들어가면 똑바로 쓰고, 아니면 기울인다
    const lines = horizontal ? [] : labels.map((label) => twoLines(label, (plotRight - plotLeft) / labels.length - 6, 12));
    const rotate = !horizontal && lines.some((item) => !item);
    const labelRoom = horizontal ? 22 : rotate ? 52 : lines.some((item) => item.length > 1) ? 40 : 26;
    const plotBottom = bottom - labelRoom;
    const plotWidth = plotRight - plotLeft, plotHeight = plotBottom - plotTop;
    const toValue = (value) => (horizontal
      ? plotLeft + ((value - scale.low) / (scale.high - scale.low)) * plotWidth
      : plotBottom - ((value - scale.low) / (scale.high - scale.low)) * plotHeight);
    for (const tick of scale.ticks) {
      const at = toValue(tick);
      if (horizontal) {
        out.push(`<line x1="${num(at)}" y1="${plotTop}" x2="${num(at)}" y2="${plotBottom}" stroke="${GRID}" stroke-width="1"/>`);
        T(at, plotBottom + 16, fmt(tick), { anchor: "middle", size: 11 });
      } else {
        out.push(`<line x1="${plotLeft}" y1="${num(at)}" x2="${plotRight}" y2="${num(at)}" stroke="${GRID}" stroke-width="1"/>`);
        T(plotLeft - 6, at + 4, fmt(tick), { anchor: "end", size: 11 });
      }
    }
    const zero = toValue(0);
    out.push(horizontal
      ? `<line x1="${num(zero)}" y1="${plotTop}" x2="${num(zero)}" y2="${plotBottom}" stroke="${INK}" stroke-width="1.2"/>`
      : `<line x1="${plotLeft}" y1="${num(zero)}" x2="${plotRight}" y2="${num(zero)}" stroke="${INK}" stroke-width="1.2"/>`);
    const slot = (horizontal ? plotHeight : plotWidth) / labels.length;
    labels.forEach((label, index) => {
      const mid = (horizontal ? plotTop : plotLeft) + slot * (index + 0.5);
      if (horizontal) T(plotLeft - 6, mid + 4, widthOf(label) * 12 <= left - 12 ? label : clip(label, Math.floor((left - 12) / 12)), { anchor: "end", size: 12 });
      else if (rotate) T(mid, plotBottom + 14, clip(label, 10), { anchor: "end", size: 11, rotate: -35 });
      else lines[index].forEach((line, row) => T(mid, plotBottom + 18 + row * 15, line, { anchor: "middle", size: 12 }));
    });
    if (type === "line") {
      series.forEach((item, s) => {
        const color = COLORS[s % COLORS.length];
        const points = item.values.map((value, index) => `${num(plotLeft + slot * (index + 0.5))},${num(toValue(value))}`);
        out.push(`<polyline points="${points.join(" ")}" fill="none" stroke="${color}" stroke-width="2.5" stroke-linejoin="round"/>`);
        item.values.forEach((value, index) => {
          const x = plotLeft + slot * (index + 0.5), y = toValue(value);
          out.push(`<circle cx="${num(x)}" cy="${num(y)}" r="3.5" fill="${color}" stroke="${INK}" stroke-width="0.6"/>`);
          if (labels.length <= 12 && series.length <= 3) T(x, y - 8, fmt(value), { anchor: "middle", size: 10 });
        });
      });
    } else {
      const group = slot * 0.7, each = group / series.length;
      series.forEach((item, s) => {
        const color = COLORS[s % COLORS.length];
        item.values.forEach((value, index) => {
          const start = (horizontal ? plotTop : plotLeft) + slot * index + (slot - group) / 2 + each * s;
          const a = toValue(Math.min(value, 0)), b = toValue(Math.max(value, 0));
          const lo = Math.min(a, b), size = Math.max(Math.abs(b - a), 0.5);
          out.push(horizontal
            ? `<rect x="${num(lo)}" y="${num(start)}" width="${num(size)}" height="${num(each * 0.92)}" fill="${color}" stroke="${INK}" stroke-width="0.6"/>`
            : `<rect x="${num(start)}" y="${num(lo)}" width="${num(each * 0.92)}" height="${num(size)}" fill="${color}" stroke="${INK}" stroke-width="0.6"/>`);
          if (labels.length * series.length <= 24) {
            if (horizontal) T(value >= 0 ? lo + size + 4 : lo - 4, start + each * 0.46 + 4, fmt(value), { anchor: value >= 0 ? "start" : "end", size: 10 });
            else T(start + each * 0.46, value >= 0 ? lo - 4 : lo + size + 12, fmt(value), { anchor: "middle", size: 10 });
          }
        });
      });
    }
  }
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" font-family="${FONT}"><rect width="${width}" height="${height}" fill="#ffffff"/>${out.join("")}</svg>`;
  return { svg, width, height };
};
