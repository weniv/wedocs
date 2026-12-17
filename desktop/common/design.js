// 문서 디자인 조각: 표지, 문서 제목, 띠 제목, 요약 상자, 핵심 숫자, 단계, 일정표.
// 조각마다 '표 하나 + 칸 서식'으로 풀어 형식(HWPX·DOCX)이 가진 표 명령으로 넣는다. 그래서 한글·Word에서 글을 그대로 고칠 수 있다.
// 관공서·학교 문서는 흑백으로 인쇄하는 일이 많아 회색과 선 굵기로만 위계를 준다. 왼쪽 세로 색 띠, 그러데이션, 진한 바탕은 쓰지 않는다.
import { OpError } from "./commands.js";

export const DESIGN_KINDS = { cover: "표지", title: "문서 제목", heading: "띠 제목", summary: "요약 상자", numbers: "핵심 숫자", steps: "단계", schedule: "일정표" };

const HEAD_FONT = "함초롬돋움";
const FILL = "#EFEFEF", BAR = "#BFBFBF";
const thick = { type: "solid", width_mm: 0.5, color: "#333333" }, thin = { type: "solid", width_mm: 0.12, color: "#808080" };
const twin = { type: "double", width_mm: 0.5, color: "#333333" };
const pad = (top, bottom = top, side = 2) => ({ top, bottom, left: side, right: side });

const textOf = (value, name, { required = false, max = 300 } = {}) => {
  if (value === undefined || value === null || value === "") {
    if (required) throw new OpError(`${name}을(를) 주세요.`);
    return "";
  }
  if (typeof value !== "string") throw new OpError(`${name}은(는) 글자열로 주세요.`);
  if (value.length > max) throw new OpError(`${name}이(가) 너무 길어요 (${max}자까지).`);
  // AI가 줄바꿈을 글자 \n으로 보내는 일이 있다. 조각의 글에 역슬래시 n을 쓸 일은 없으니 줄바꿈으로 읽는다
  return value.replace(/\\n/g, "\n").trim();
};
const itemsOf = (items, { min, max, what }) => {
  if (!Array.isArray(items) || items.length < min || items.length > max) throw new OpError(`items를 ${min}~${max}개 주세요 (${what}).`);
  return items.map((item, index) => ({ title: textOf(item?.title, `items[${index + 1}].title`, { required: true }), text: textOf(item?.text, `items[${index + 1}].text`) }));
};

/** 글 너비 (한글 한 자 = 1) */
const widthOf = (value) => [...value].reduce((sum, ch) => sum + (ch.charCodeAt(0) > 0x2e80 ? 1 : 0.55), 0);

/** 표지 제목은 글자가 커서 열넉 자쯤이면 줄이 넘친다. 줄을 나누지 않았으면 가운데에 가까운 띄어쓰기에서 나눈다 (한글은 낱말 가운데서 줄을 바꾼다) */
const balance = (text, max) => {
  if (text.includes("\n") || widthOf(text) <= max) return text;
  const gaps = [...text.matchAll(/ /g)].map((match) => match.index);
  if (!gaps.length) return text;
  const best = gaps.sort((a, b) => Math.abs(widthOf(text.slice(0, a)) - widthOf(text) / 2) - Math.abs(widthOf(text.slice(0, b)) - widthOf(text) / 2))[0];
  return `${text.slice(0, best)}\n${text.slice(best + 1)}`;
};

/** 한 칸짜리 줄을 쌓은 표. lines: [글, 서식] (빈 글은 뺀다) */
const stack = (lines) => {
  const kept = lines.filter(([text]) => text);
  return { rows: kept.length, widths: [1], cells: kept.map(([text, format], index) => ({ row: index + 1, col: 1, text, format })) };
};
const edges = (plan, top, bottom) => {
  plan.cells.forEach((cell, index) => {
    cell.format = { ...cell.format, border: { all: "none", ...(index === 0 && top ? { top } : {}), ...(index === plan.cells.length - 1 && bottom ? { bottom } : {}) } };
  });
  return plan;
};

const PLANS = {
  cover: ({ title, subtitle, note }) => ({
    ...edges(stack([
      [textOf(subtitle, "subtitle"), { size: 15, align: "center", font: HEAD_FONT, padding_mm: pad(30, 4) }],
      [balance(textOf(title, "title", { required: true }), 14), { size: 28, bold: true, align: "center", line_spacing: 140, font: HEAD_FONT, padding_mm: pad(subtitle ? 6 : 30, 10) }],
      [textOf(note, "note"), { size: 14, align: "center", line_spacing: 180, font: HEAD_FONT, padding_mm: pad(30, 10) }],
    ]), thick, twin),
    pageBreak: true,
  }),
  title: ({ title, subtitle, note }) => edges(stack([
    [textOf(title, "title", { required: true }), { size: 20, bold: true, align: "center", line_spacing: 130, font: HEAD_FONT, padding_mm: pad(4, subtitle ? 1.5 : 4) }],
    [textOf(subtitle, "subtitle"), { size: 12, align: "center", font: HEAD_FONT, padding_mm: pad(1, note ? 1 : 3.5) }],
    [textOf(note, "note"), { size: 10, align: "right", font: HEAD_FONT, padding_mm: pad(1, 2) }],
  ]), thick, twin),
  heading: ({ title, number }) => {
    const mark = textOf(number, "number", { max: 6 }), format = { size: 14, bold: true, font: HEAD_FONT, padding_mm: pad(1.2, 1.2, 2.5), border: { all: "none", bottom: thick } };
    const text = textOf(title, "title", { required: true });
    if (!mark) return { rows: 1, widths: [1], cells: [{ row: 1, col: 1, text, format }] };
    return { rows: 1, widths: [9, 91], cells: [
      { row: 1, col: 1, text: mark, format: { ...format, align: "center", background: "#DDDDDD", padding_mm: pad(1.2, 1.2, 0.5) } },
      { row: 1, col: 2, text, format },
    ] };
  },
  summary: ({ title, lines }) => {
    if (!Array.isArray(lines) || !lines.length || lines.length > 6) throw new OpError("lines에 요약 글을 1~6줄 주세요.");
    const text = lines.map((line, index) => textOf(line, `lines[${index + 1}]`, { required: true, max: 500 })).join("\n"), head = textOf(title, "title");
    const plan = stack([
      [head, { size: 11, bold: true, background: FILL, font: HEAD_FONT, padding_mm: pad(2.5, 0.5, 4) }],
      [text, { size: 11, background: FILL, line_spacing: 160, padding_mm: pad(head ? 1 : 2.5, 2.5, 4) }],
    ]);
    plan.cells.forEach((cell, index) => {
      cell.format.border = { all: thin, ...(head ? (index ? { top: "none" } : { bottom: "none" }) : {}) };
    });
    return plan;
  },
  numbers: ({ items }) => {
    const list = itemsOf(items, { min: 2, max: 4, what: "title은 숫자, text는 이름" });
    // 가장 긴 숫자가 칸(본문 너비 약 150mm를 나눈 것, 양옆 여백 5mm)에 한 줄로 들어가게 글자를 줄인다
    const size = Math.max(11, Math.min(20, Math.floor((150 / list.length - 5) / 0.3528 / Math.max(...list.map((item) => widthOf(item.title))))));
    const side = (index) => ({ left: "none", right: index < list.length - 1 ? thin : "none" });
    return { rows: 2, widths: list.map(() => 1), cells: list.flatMap((item, index) => [
      { row: 1, col: index + 1, text: item.title, format: { size, bold: true, align: "center", font: HEAD_FONT, padding_mm: pad(2.5, 0.5), border: { ...side(index), top: thick, bottom: "none" } } },
      { row: 2, col: index + 1, text: item.text, format: { size: 10, align: "center", padding_mm: pad(0.5, 2.5), border: { ...side(index), bottom: thick } } },
    ]) };
  },
  steps: ({ items }) => {
    const list = itemsOf(items, { min: 2, max: 5, what: "title은 단계 이름, text는 할 일" });
    const widths = [], cells = [];
    list.forEach((item, index) => {
      const col = index * 2 + 1;
      widths.push(100);
      cells.push(
        { row: 1, col, text: item.title, format: { size: 11, bold: true, align: "center", background: "#DDDDDD", font: HEAD_FONT, padding_mm: pad(1.8, 1.8, 1), border: { all: thin } } },
        { row: 2, col, text: item.text, format: { size: 10, align: "center", vertical_align: "top", line_spacing: 150, padding_mm: pad(2, 2, 1.5), border: { all: thin } } },
      );
    });
    // 화살표 칸의 선을 지우면 맞닿은 단계 칸의 선도 지워진다. 위·아래 선만 지우고 옆 선은 단계 칸의 것을 둔다
    for (let index = 0; index < list.length - 1; index += 1) {
      const col = index * 2 + 2;
      widths.push(0);
      cells.push(
        { row: 1, col, text: "▶", format: { size: 10, align: "center", padding_mm: pad(0.5, 0.5, 0), border: { top: "none", bottom: "none" } } },
        { row: 2, col, text: "", format: { border: { top: "none", bottom: "none" } } },
      );
    }
    return { rows: 2, widths: Array.from({ length: list.length * 2 - 1 }, (_, index) => (index % 2 ? 22 : 100)), cells };
  },
  schedule: ({ title, columns, rows }) => {
    if (!Array.isArray(columns) || columns.length < 2 || columns.length > 12) throw new OpError("columns에 기간 이름을 2~12개 주세요 (예: [\"1월\", \"2월\"]).");
    if (!Array.isArray(rows) || !rows.length || rows.length > 20) throw new OpError("rows에 할 일을 1~20개 주세요: [{ title, from, to }].");
    const head = { size: 10, bold: true, align: "center", background: FILL, font: HEAD_FONT, padding_mm: pad(1, 1, 0.5), border: { all: thin } };
    const cells = [{ row: 1, col: 1, text: textOf(title, "title") || "할 일", format: head },
      ...columns.map((name, index) => ({ row: 1, col: index + 2, text: textOf(name, `columns[${index + 1}]`, { required: true, max: 20 }), format: head }))];
    rows.forEach((item, index) => {
      const { from, to = from } = item || {};
      if (![from, to].every(Number.isInteger) || from < 1 || to < from || to > columns.length) throw new OpError(`rows[${index + 1}]의 from·to는 1~${columns.length} 사이 칸 번호로 주세요 (from ≤ to).`);
      cells.push({ row: index + 2, col: 1, text: textOf(item.title, `rows[${index + 1}].title`, { required: true }), format: { size: 10, padding_mm: pad(1, 1, 1.5), border: { all: thin } } });
      columns.forEach((_, at) => {
        const on = at + 1 >= from && at + 1 <= to;
        // 흑백 복사에서도 보이게 바탕과 함께 글자(●)를 둔다. AI와 화면 낭독기도 이 글자로 기간을 읽는다
        cells.push({ row: index + 2, col: at + 2, text: on ? "●" : "", format: { size: 9, align: "center", padding_mm: pad(1, 1, 0), border: { all: thin }, ...(on ? { background: BAR } : {}) } });
      });
    });
    return { rows: rows.length + 1, widths: [Math.max(24, columns.length * 3), ...columns.map(() => 8)], cells };
  },
};

/** 조각 하나의 설계: { rows, widths, cells, pageBreak } */
export const planDesign = (args) => {
  if (!Object.hasOwn(DESIGN_KINDS, args?.kind ?? "")) throw new OpError(`kind는 ${Object.keys(DESIGN_KINDS).join("·")} 중 하나로 주세요.`);
  return PLANS[args.kind](args);
};

// 글자 그대로 넣기(plain)에서 빈 문단 하나가 되는 글
const BLANK_LINE = " ";
/** 블록이 글이 있는 문단·표인가 (문서 끝이거나 빈 문단이면 사이를 띄울 까닭이 없다) */
const filled = (items) => items.some((item) => item.kind === "table" || !!item.text.trim());

/** 조각을 문서에 넣는다. 잘못된 인자는 문서를 건드리기 전에 거절한다 */
export const insertDesign = (ops, doc, args) => {
  const plan = planDesign(args), blank = Array.from({ length: plan.rows }, () => plan.widths.map(() => ""));
  const made = ops.insertTable(doc, { after: args.after, rows: blank, header: args.kind === "schedule", widths: plan.widths, first: args.after === 0 });
  const scale = ops.LINE_SPACING_SCALE ?? 1;
  const cells = plan.cells.map((cell) => (cell.format?.line_spacing ? { ...cell, format: { ...cell.format, line_spacing: Math.max(100, Math.round(cell.format.line_spacing * scale)) } } : cell));
  ops.setTableCells(doc, { table: made.table, cells });
  // 긴 일정표만 쪽 사이에서 나눈다 (제목 행이 되풀이된다)
  if (args.kind !== "schedule" || plan.rows <= 13) ops.keepTable(doc, { table: made.table, withNext: args.kind === "heading" });
  let block = made.blocks[0];
  // 글과 표가 함께 든 문단은 개요에 여러 줄로 나오니 블록 번호로 찾는다
  const around = ops.documentOutline(doc), of = (number) => around.filter((item) => item.block === number);
  const before = of(block - 1), after = of(block + 1);
  if (plan.pageBreak) {
    // 표지 다음 내용이 새 쪽에서 시작하게 한다. 문단이면 그 문단 앞에서 나눠 새 쪽이 빈 줄로 시작하지 않는다
    if (after[0]?.kind === "text") ops.formatParagraphs(doc, { from: block + 1, page_break: true });
    else ops.insertContent(doc, { after: block, markdown: "<!-- pagebreak -->" });
  } else if (args.kind !== "heading" && filled(after)) ops.insertContent(doc, { before: block + 1, markdown: BLANK_LINE, plain: true });
  // 띠 제목 바로 아래 글이 밑줄에 닿지 않게 한다
  if (args.kind === "heading") ops.spaceBelowTable(doc, { table: made.table });
  // 앞 글과 붙지 않게 빈 줄 하나를 둔다 (표에는 문단 위 간격이 없다)
  if (filled(before)) {
    ops.insertContent(doc, { before: block, markdown: BLANK_LINE, plain: true });
    block += 1;
  }
  return { ...made, blocks: [block] };
};

// ── 사람이 쓰는 창 ────────────────────────────────────────────────────

/** 창에 보일 칸과 보기 글. 여러 개를 적는 칸은 한 줄에 하나, 이름과 글은 | 로 나눈다 (쉼표는 1,200처럼 숫자에 쓴다) */
export const DESIGN_FORMS = {
  cover: { hint: "문서 맨 앞에 넣기 좋아요. 다음 내용은 새 쪽에서 시작해요.", fields: [["subtitle", "작은 제목", "2027년"], ["title", "제목", "교육 운영 계획(안)", 2], ["note", "날짜·기관", "2026. 12.\n○○기관", 2]] },
  title: { hint: "첫 쪽 위에 두는 제목이에요.", fields: [["title", "제목", "교육 운영 계획(안)"], ["subtitle", "작은 제목", ""], ["note", "날짜·부서", "2026. 12. 17. / ○○과"]] },
  heading: { hint: "장을 나누는 제목이에요.", fields: [["number", "번호", "Ⅰ"], ["title", "제목", "추진 배경"]] },
  summary: { hint: "한 줄에 한 문장씩, 여섯 줄까지 써요.", fields: [["title", "제목", "요약"], ["lines", "요약 글", "- 무엇을 한다.\n- 언제까지 한다.", 4]] },
  numbers: { hint: "한 줄에 '숫자 | 이름'을 2~4줄 써요.", fields: [["items", "숫자", "120명 | 교육 인원\n12회 | 교육 횟수\n1,200만 원 | 예산", 4]] },
  steps: { hint: "한 줄에 '단계 | 할 일'을 2~5줄 써요. 할 일을 여러 줄로 하려면 / 로 나눠요.", fields: [["items", "단계", "준비 | 업무 조사 / 대상 선정\n교육 | 기초 4회 / 실습 8회\n점검 | 결과 공유", 5]] },
  schedule: { hint: "한 줄에 '할 일 | 시작 | 끝'을 써요. 시작과 끝은 기간 이름으로 적고, 한 칸이면 끝을 빼요.", fields: [["columns", "기간", "1월, 2월, 3월, 4월"], ["rows", "할 일", "업무 조사 | 1월\n교육 | 2월 | 3월\n결과 공유 | 4월", 5]] },
};

/** 창에 적은 글 → insert_design 인자 */
export const designFromForm = (kind, values) => {
  const linesOf = (text) => String(text || "").split("\n").map((line) => line.trim()).filter(Boolean);
  const partsOf = (line) => line.split("|").map((part) => part.trim());
  const spec = { kind };
  for (const [key] of DESIGN_FORMS[kind].fields) {
    const value = values[key] ?? "";
    if (key === "lines") spec.lines = linesOf(value);
    else if (key === "items") spec.items = linesOf(value).map((line) => { const [title, ...rest] = partsOf(line), text = rest.join(" | "); return { title, text: kind === "steps" ? text.split(/\s+\/\s+/).join("\n") : text }; });
    else if (key === "columns") spec.columns = String(value).split(",").map((name) => name.trim()).filter(Boolean);
    else if (key === "rows") {
      const at = (name, line) => {
        const found = spec.columns.indexOf(name);
        if (found < 0) throw new OpError(`'${line}'의 '${name || "(빈 칸)"}'은(는) 기간에 없어요.`);
        return found + 1;
      };
      spec.rows = linesOf(value).map((line) => { const [title, from = "", to] = partsOf(line); return { title, from: at(from, line), to: to ? at(to, line) : at(from, line) }; });
    } else if (value.trim()) spec[key] = value.trim();
  }
  planDesign(spec);
  return spec;
};
