// 편집기 덧붙이기(plugin): 쪽 나누어 보기(형식이 노드에 붙인 화면 정보 포함), AI가 고친 곳 표시, 빈 누름틀 안내, 찾기 표시.
import { Plugin, PluginKey } from "prosemirror-state";
import { Decoration, DecorationSet } from "prosemirror-view";
import { emptyFields } from "./objectView.js";

// ── 쪽 나누어 보기 ─────────────────────────────────────────────────────
//
// 편집기는 한 줄로 이어진 글이다. 쪽 경계를 넘는 줄 앞에 빈 칸(위젯)을 넣어 다음 쪽 본문 첫머리로 민다.
// 종이(.sheet)는 그 뒤에 쪽 수만큼 그린다.
//   - 문단은 줄 단위로 나눈다 (첫 줄이 넘으면 문단 앞에, 아니면 그 줄 앞에 넣는다).
//   - 표는 행 묶음(세로로 합친 칸으로 이어진 행들) 단위로 다음 쪽으로 넘긴다. 한 쪽보다 큰 행과 칸 안에서 나누는 표는
//     칸마다 넘는 줄 앞에 빈 칸을 넣어 행을 쪽 사이로 나누고, 쪽 사이(아래·위 여백과 틈)에는 칸 테두리가 보이지 않게 덮는다.
//     제목 행을 되풀이하는 표는 다음 쪽 첫머리에 제목 행을 다시 그린다.
//   - 형식 변환기가 노드에 붙인 정보(nodeHints)로 표 문단의 쪽 나눔, 원래 프로그램이 쪽을 나눈 자리를 따른다.
//   - 쪽 번호 설정(nodeHints의 pageNumber 등)이 있으면 쪽마다 번호를 그린다.
// 재는 동안에는 넣어 둔 빈 칸을 숨겨(.kodocs-measuring) 빈 칸이 없는 모양을 재고, 그린 뒤 맨 위 블록 자리가 어림과 다르면
// 고쳐서 다시 나눈다. 한글과 글자 너비가 조금 달라 쪽이 똑같이 나뉘지는 않는다 (저장한 파일은 한글이 다시 나눈다).

export const paginationKey = new PluginKey("pagination");

const PT_TO_PX = 96 / 72;
const MAX_PAGES = 5000;
// 쪽 나누기 뒤에 있어도 글이 아닌 것 (끝의 쪽 나누기인지 볼 때)
const QUIET_KINDS = new Set(["fieldBegin", "fieldEnd", "hidden", "comment", "pageBreak"]);

/**
 * 형식 변환기(hwpx/convert.js 등)가 노드에 붙이는 화면 정보. 스키마 속성으로 들고 다니지 않는 것들이다.
 *   style, class: 노드 화면에 더할 속성 (표 바깥 여백·자리, 칸 안 여백, 탭 너비 등)
 *   pageBreak: 이 맨 위 블록 앞에서 쪽을 나눈다
 *   pageStart: 원래 프로그램이 이 맨 위 블록에서 새 쪽을 시작했다 (앞에서 이미 넘쳐 쪽이 밀리지 않았으면 따른다)
 *   split: 표가 쪽 경계에서 나뉘는 방식 "cell"(행 단위) | "table"(칸 안에서) | "none"(나누지 않음)
 *   repeatHeader: 다음 쪽 첫머리에 제목 행(header 칸만 있는 앞쪽 행)을 다시 그린다
 *   columns: 표 열 너비 목록(pt). 고정 표 배치가 첫 행으로 열을 나누므로 이 너비의 보이지 않는 첫 행을 그린다
 *   pageNumber, pageNumberStart, hidePageNumber: 이 블록이 놓인 쪽부터의 쪽 번호 자리·모양, 새 번호, 이 쪽 번호 감추기
 *   spaceBefore: 표 위 여백 가운데 쪽 첫머리에서는 두지 않는 몫(pt: 문단 위 간격, 앞 표 아래 여백). 문단은 padding-top을 쓴다
 * 노드를 고쳐 새 노드가 되어도 자리를 따라 남는다 (decoration).
 */
export const nodeHints = new WeakMap();

/** 열 너비 행: 표 맨 앞에 높이 없는 행으로 넣는다 */
const columnsDom = (columns) => {
  const tr = document.createElement("tr");
  tr.className = "hwp-col-row";
  tr.contentEditable = "false";
  for (const width of columns) {
    const td = document.createElement("td");
    td.style.width = `${width}pt`;
    tr.appendChild(td);
  }
  return tr;
};

const hintDecorations = (node, pos, hint, out) => {
  const attrs = {};
  if (hint.style) attrs.style = hint.style;
  if (hint.class) attrs.class = hint.class;
  out.push(Decoration.node(pos, pos + node.nodeSize, attrs, { hint }));
  if (hint.columns && node.type.name === "table") {
    out.push(Decoration.widget(pos + 1, () => columnsDom(hint.columns), { side: -1, key: `cols-${hint.columns.join(":")}`, ignoreSelection: true, hint: { columnsRow: true } }));
  }
};

/** from~to 안에 통째로 든 노드의 정보 */
const scanHints = (doc, from = 0, to = doc.content.size) => {
  const found = [];
  doc.nodesBetween(from, to, (node, pos) => {
    if (pos >= from && pos + node.nodeSize <= to) {
      const hint = nodeHints.get(node);
      if (hint) hintDecorations(node, pos, hint, found);
    }
    return !node.isText;
  });
  return found;
};

/** 문서가 바뀌면 자리를 옮기고, 새로 들어온 노드(AI가 갈아 끼운 블록 등)의 정보를 더한다 */
const mapHints = (hints, tr) => {
  let set = hints.map(tr.mapping, tr.doc);
  const ranges = [];
  tr.mapping.maps.forEach((map, index) => {
    const rest = tr.mapping.slice(index + 1);
    map.forEach((_oldStart, _oldEnd, newStart, newEnd) => ranges.push([rest.map(newStart, -1), rest.map(newEnd, 1)]));
  });
  for (const [from, to] of ranges) {
    if (to <= from) continue;
    const stale = set.find(from, to, (spec) => !!spec.hint).filter((deco) => deco.from >= from && deco.to <= to);
    if (stale.length) set = set.remove(stale);
    const fresh = scanHints(tr.doc, from, to);
    if (fresh.length) set = set.add(tr.doc, fresh);
  }
  return set;
};

/** 고칠 높이(문서 자리 → 높이)를 문서 변경을 따라 옮긴다 (지워진 자리는 버린다) */
const mapCorrections = (corrections, mapping) => {
  const next = new Map();
  for (const [pos, value] of corrections) {
    const result = mapping.mapResult(pos, 1);
    if (!result.deleted) next.set(result.pos, value);
  }
  return next;
};

const withGaps = (doc, hints, gaps) => (gaps === DecorationSet.empty ? hints : hints.add(doc, gaps.find()));

// 빈 칸 화면. spec: { type: "block" | "row" | "inline", height, cols?, header?, headTop?, lead? }
// lead: 쪽 사이를 덮는 판(mask)과 되풀이할 제목 행. 빈 칸 위치를 기준으로 놓는다
const maskDom = ({ top, height, left, width, bottom, gap }) => {
  const mask = document.createElement("span");
  mask.className = "page-gap-mask";
  mask.style.top = `${top}px`;
  mask.style.height = `${height}px`;
  mask.style.left = `${left - 2}px`;
  mask.style.width = `${width + 4}px`;
  mask.style.setProperty("--gap-bottom", `${bottom}px`);
  mask.style.setProperty("--gap-desk", `${bottom + gap}px`);
  return mask;
};

const gapDom = (spec) => {
  let el;
  let holder;
  if (spec.type === "row") {
    el = document.createElement("tr");
    el.className = "page-gap page-gap-row";
    holder = document.createElement("td");
    holder.colSpan = spec.cols;
    holder.style.height = `${spec.height}px`;
    el.appendChild(holder);
  } else {
    el = document.createElement(spec.type === "inline" ? "span" : "div");
    el.className = spec.type === "inline" ? "page-gap page-gap-inline" : "page-gap";
    el.style.height = `${spec.height}px`;
    holder = el;
  }
  el.contentEditable = "false";
  if (spec.lead) holder.appendChild(maskDom(spec.lead.mask));
  const header = spec.header || spec.lead?.header;
  if (header) {
    const copy = header.template.cloneNode(true);
    copy.style.top = `${spec.lead ? spec.lead.headTop : spec.headTop}px`;
    copy.style.left = `${spec.lead ? spec.lead.mask.left : 0}px`;
    holder.appendChild(copy);
  }
  return el;
};

/** 제목 행 복사본 (쪽 첫머리에 다시 그린다) */
const headerTemplate = (rows, width) => {
  const table = document.createElement("table");
  table.className = "hwp-table page-gap-header";
  table.style.width = `${width}px`;
  const body = document.createElement("tbody");
  const first = rows[0]?.previousElementSibling;
  for (const row of first?.classList.contains("hwp-col-row") ? [first, ...rows] : rows) {
    const copy = row.cloneNode(true);
    copy.querySelectorAll(".page-gap").forEach((item) => item.remove());
    copy.querySelectorAll("[contenteditable]").forEach((item) => item.removeAttribute("contenteditable"));
    body.appendChild(copy);
  }
  table.appendChild(body);
  return table;
};

const specKey = (spec) =>
  `gap-${spec.type}-${spec.pos}-${Math.round(spec.height)}-${spec.cols || 0}-${spec.lead ? `${Math.round(spec.lead.mask.top)}:${Math.round(spec.lead.mask.left)}:${spec.lead.header ? spec.lead.header.id : ""}` : ""}-${spec.header ? spec.header.id : ""}`;

// 쪽 번호: 쪽 번호 자리(pageNumber)가 나온 쪽부터 그린다. 새 번호(pageNumberStart)는 그 쪽을 그 번호로, 감추기는 그 쪽만
const ROMAN = [[1000, "M"], [900, "CM"], [500, "D"], [400, "CD"], [100, "C"], [90, "XC"], [50, "L"], [40, "XL"], [10, "X"], [9, "IX"], [5, "V"], [4, "IV"], [1, "I"]];
const roman = (value) => {
  let rest = value;
  let text = "";
  for (const [size, letter] of ROMAN) {
    while (rest >= size) {
      text += letter;
      rest -= size;
    }
  }
  return text;
};
const numberText = (value, format) => (format === "ROMAN_CAPITAL" ? roman(value) : format === "ROMAN_SMALL" ? roman(value).toLowerCase() : String(value));

const pageNumbers = (marks, pages, { geometry, stride, H }) => {
  const labels = [];
  let setting = null;
  let delta = 0;
  for (let k = 0; k < pages; k += 1) {
    let hidden = false;
    for (const mark of marks) {
      if (mark.k !== k) continue;
      if (mark.hint.pageNumber) setting = mark.hint.pageNumber;
      if (mark.hint.pageNumberStart) delta = mark.hint.pageNumberStart - (k + 1);
      if (mark.hint.hidePageNumber) hidden = true;
    }
    if (!setting || hidden) continue;
    const value = numberText(k + 1 + delta, setting.format);
    const pos = setting.pos.toUpperCase();
    const top = pos.startsWith("TOP");
    labels.push({
      k,
      text: setting.side ? `${setting.side} ${value} ${setting.side}` : value,
      align: pos.endsWith("LEFT") || pos.endsWith("INSIDE") ? "left" : pos.endsWith("RIGHT") || pos.endsWith("OUTSIDE") ? "right" : "center",
      top: top ? k * stride + (geometry.top / 100) * PT_TO_PX : null,
      bottom: top ? null : k * stride + H - (geometry.bottom / 100) * PT_TO_PX,
      left: ((geometry.left + (geometry.gutter || 0)) / 100) * PT_TO_PX,
      right: (geometry.right / 100) * PT_TO_PX,
    });
  }
  return labels;
};

const pageNumbersDom = (labels) => {
  const layer = document.createElement("div");
  layer.className = "page-numbers";
  layer.contentEditable = "false";
  for (const label of labels) {
    const item = document.createElement("span");
    item.className = "page-number";
    item.textContent = label.text;
    item.style.left = `${label.left}px`;
    item.style.right = `${label.right}px`;
    item.style.textAlign = label.align;
    if (label.top !== null) item.style.top = `${label.top}px`;
    else item.style.top = `calc(${label.bottom}px - 1.6em)`;
    layer.appendChild(item);
  }
  return layer;
};

/**
 * @param {{ page: () => { width, height, left, right, top, bottom, header, footer }, gap: () => number, onPages: (info) => void, prepare?: (view) => boolean }} options
 *   prepare: 재기 전에 형식이 화면을 맞춘다 (HWPX 줄 나눔 따르기). 바꾼 것이 있으면 true
 */
export const paginationPlugin = ({ page, gap = () => 24, onPages, prepare }) =>
  new Plugin({
    key: paginationKey,
    state: {
      init: (_config, state) => {
        const hints = DecorationSet.create(state.doc, scanHints(state.doc));
        return { hints, gaps: DecorationSet.empty, decorations: hints, pages: 1, breaks: "", corrections: new Map() };
      },
      apply(tr, value) {
        const meta = tr.getMeta(paginationKey);
        if (!meta && !tr.docChanged) return value;
        const hints = tr.docChanged ? mapHints(value.hints, tr) : value.hints;
        const gaps = meta?.gaps ?? (tr.docChanged ? value.gaps.map(tr.mapping, tr.doc) : value.gaps);
        return {
          hints,
          gaps,
          decorations: withGaps(tr.doc, hints, gaps),
          pages: meta?.pages ?? value.pages,
          breaks: meta ? meta.breaks : value.breaks,
          corrections: meta?.corrections ?? (tr.docChanged ? mapCorrections(value.corrections, tr.mapping) : value.corrections),
        };
      },
    },
    props: {
      decorations: (state) => paginationKey.getState(state).decorations,
    },
    view(view) {
      let frame = 0;
      let disposed = false;
      let correctionPass = 0;
      // 칸 안에서 나눈 행 묶음은 늘어난 높이를 어림으로 셈한다. 그려 본 자리가 어림과 다르면 그 블록·행 묶음 앞에서
      // 어긋난 만큼 더해 다시 나눈다 (문서 자리 → 더할 높이. 상태에 두고 문서가 바뀌면 자리를 옮긴다)
      let corrections = new Map();
      // 마지막으로 나눈 판에서 맨 위 블록·맨 위 표 행 묶음이 놓일 자리 (어림)
      let expects = [];
      const layoutOnce = () => {
        const geometry = page();
        const H = (geometry.height / 100) * PT_TO_PX;
        const T = ((geometry.top + geometry.header) / 100) * PT_TO_PX;
        const B = ((geometry.bottom + geometry.footer) / 100) * PT_TO_PX;
        const G = gap();
        const stride = H + G;
        const bodyTop = (k) => k * stride + T;
        const bodyBottom = (k) => k * stride + H - B;
        const bodyHeight = H - T - B;
        const pageOf = (y) => Math.max(0, Math.floor(y / stride));
        const state = view.state;
        const plugin = paginationKey.getState(state);
        const hintAt = new Map();
        for (const deco of plugin.hints.find(undefined, undefined, (spec) => !!spec.hint && !spec.hint.columnsRow)) hintAt.set(deco.from, deco.spec.hint);

        // 재는 동안은 넣어 둔 빈 칸을 숨긴다 (빈 칸이 없는 모양)
        const host = view.dom.parentElement || view.dom;
        host.classList.add("kodocs-measuring");
        const box = view.dom.getBoundingClientRect();
        // 배율(transform)과 상관없이 편집기 기준 좌표로 잰다
        // offsetWidth는 정수라 A4의 소수점 너비를 잃는다. 그 오차로 수백
        // 쪽 아래의 좌표를 나누면 본문이 쪽 여백 안으로 수십 px 밀린다.
        const scale = box.width / (parseFloat(getComputedStyle(view.dom).width) || box.width || 1) || 1;
        const rectOf = (el) => {
          const r = el.getBoundingClientRect();
          return { top: (r.top - box.top) / scale, bottom: (r.bottom - box.top) / scale, left: (r.left - box.left) / scale, right: (r.right - box.left) / scale };
        };
        const px = (value) => parseFloat(value) || 0;
        const specs = [];
        expects = [];
        const expect = (pos, top) => {
          const item = { pos, top };
          expects.push(item);
          return item;
        };
        // 원래 프로그램이 나눈 쪽을 마지막으로 맞춘 쪽 (그 뒤로 넘쳐 쪽이 밀렸으면 다음 나눔 자리는 건너뛴다)
        let sync = 0;
        // 한글 쪽 경계 지키기: 원래 프로그램이 바로 다음 블록에서 새 쪽을 시작했으면(또는 문서 끝), 이 블록은 그 쪽에 다 들어간
        // 것이다. 글꼴 차이로 조금(본문 높이의 3.5%, 아래 여백 안) 넘치는 블록을 다음 쪽으로 넘기면 뒤의 쪽이 모두 하나씩
        // 밀리므로 그 쪽에 둔다. 넘침을 둔 쪽은 view.dom.dataset.paginationSlack에 적는다 (점검용)
        const SLACK = Math.max(0, Math.min(bodyHeight * 0.035, B - 8));
        const slackPages = new Set();
        const topNodes = [];
        state.doc.forEach((node, offset) => topNodes.push({ node, pos: offset }));
        // 문단 가운데·끝의 쪽 나누기 개체(DOCX w:br type=page): 끝이면 다음 맨 위 블록 앞에서, 가운데면 그 뒤 글을 다음 쪽으로
        const breakAfter = new Set(); // 이 맨 위 블록 앞에서 쪽을 나눈다 (앞 문단이 쪽 나누기로 끝남)
        const innerBreaks = new Map(); // 맨 위 문단 자리 → [{ after: 나누기 바로 뒤 자리, el }]
        topNodes.forEach(({ node, pos }, index) => {
          if (!node.isTextblock) return;
          const found = [];
          node.forEach((item, offset) => {
            if (item.type.name === "object" && item.attrs.kind === "pageBreak") found.push({ after: pos + 1 + offset + item.nodeSize, el: view.nodeDOM(pos + 1 + offset), tail: true });
            else if (item.isText || !(item.type.name === "object" && QUIET_KINDS.has(item.attrs.kind))) for (const b of found) b.tail = false;
          });
          if (!found.length) return;
          const mid = found.filter((b) => !b.tail && b.el?.nodeType === 1);
          for (const b of found) b.el?.classList?.toggle("is-mid", !b.tail);
          if (mid.length) innerBreaks.set(pos, mid);
          if (found.some((b) => b.tail) && topNodes[index + 1]) breakAfter.add(topNodes[index + 1].pos);
        });
        // 문서 끝의 빈 문단들은 문서 끝으로 본다 (글꼴 차이로 조금 넘친 빈 줄 때문에 빈 쪽을 하나 더 만들지 않는다)
        let tailFrom = topNodes.length;
        while (tailFrom > 0 && topNodes[tailFrom - 1].node.isTextblock && topNodes[tailFrom - 1].node.content.size === 0) tailFrom -= 1;
        const startsNext = (index) => {
          for (let i = index + 1; i < tailFrom; i += 1) {
            const next = topNodes[i];
            const hint = hintAt.get(next.pos);
            if (next.node.attrs.pageBreak || hint?.pageBreak || hint?.pageStart || breakAfter.has(next.pos)) return true;
            if (!next.node.isTextblock || next.node.content.size !== 0) return false;
          }
          return true;
        };
        /** 맨 위 블록(index)이 쪽 k에서 bottom까지 들어가는가 (넘침 여유 포함) */
        const fitsPage = (ctx, index, k, bottom) => {
          if (bottom <= bodyBottom(k) + 0.5) return true;
          if (!ctx.top || !startsNext(index) || bottom > bodyBottom(k) + SLACK) return false;
          slackPages.add(k);
          return true;
        };

        /** 문단의 줄들: 글자 상자를 줄로 묶고, 줄 사이 경계는 위아래 글자 상자의 가운데로 본다 */
        const lineBoxes = (p) => {
          const rects = [];
          const collect = (parent) => {
            for (let item = parent.firstChild; item; item = item.nextSibling) {
              if (item.nodeType === 3) {
                if (!item.nodeValue) continue;
                const range = document.createRange();
                range.selectNodeContents(item);
                for (const r of range.getClientRects()) rects.push({ r, node: item });
                continue;
              }
              if (item.nodeType !== 1) continue;
              const list = item.classList;
              if (list.contains("page-gap") || list.contains("is-floating") || list.contains("ProseMirror-separator") || list.contains("hwp-fit-fill") || item.tagName === "BR") continue;
              if (item.contentEditable === "false" || item.tagName === "IMG") {
                rects.push({ r: item.getBoundingClientRect(), node: item });
                continue;
              }
              collect(item);
            }
          };
          collect(p);
          const lines = [];
          for (const item of rects.filter(({ r }) => r.height > 0.5).sort((a, b) => a.r.top - b.r.top)) {
            const top = (item.r.top - box.top) / scale;
            const bottom = (item.r.bottom - box.top) / scale;
            const last = lines[lines.length - 1];
            if (last && top < last.bottom - 1) {
              last.bottom = Math.max(last.bottom, bottom);
              if (item.r.left < last.anchor.r.left) last.anchor = item;
            } else lines.push({ top, bottom, anchor: item });
          }
          const pr = rectOf(p);
          const cs = getComputedStyle(p);
          const contentTop = pr.top + px(cs.borderTopWidth) + px(cs.paddingTop);
          if (!lines.length) return [{ top: contentTop, glyph: pr.bottom }];
          return lines.map((line, i) => ({ top: i === 0 ? contentTop : (lines[i - 1].bottom + line.top) / 2, glyphTop: line.top, glyph: line.bottom, anchor: line.anchor }));
        };

        /** 줄 첫 글자의 문서 자리 (그 앞에 빈 칸을 넣는다). 화면 좌표 대신 글 노드 안에서 그 줄에 놓인 첫 글자를 찾는다 */
        const lineStart = (node, pos, line) => {
          const { r, node: dom } = line.anchor;
          let at = null;
          try {
            if (dom.nodeType === 3) {
              // 글 노드 안에서 줄 윗변이 이 줄에 닿는 첫 글자 (줄은 차례로 내려가므로 반으로 나누어 찾는다)
              const range = document.createRange();
              const topOf = (offset) => {
                range.setStart(dom, offset);
                range.setEnd(dom, offset + 1);
                const rect = range.getClientRects()[0];
                return rect ? rect.top : -Infinity;
              };
              let low = 0;
              let high = dom.nodeValue.length - 1;
              while (low < high) {
                const mid = (low + high) >> 1;
                if (topOf(mid) >= r.top - 1) high = mid;
                else low = mid + 1;
              }
              at = view.posAtDOM(dom, low);
            } else at = view.posAtDOM(dom.parentNode, Array.prototype.indexOf.call(dom.parentNode.childNodes, dom));
          } catch {
            return null;
          }
          return at > pos + 1 && at < pos + node.nodeSize - 1 ? at : null;
        };

        /** 쪽 사이 판과 제목 행: 표마다, 경계마다 한 번 (빈 칸 기준 자리 top·left) */
        const leadOf = (ctx, k, top, left) => {
          const table = ctx.table;
          if (!table || table.leads.has(k)) return null;
          table.leads.add(k);
          return {
            mask: { top: bodyBottom(k) - top, height: bodyTop(k + 1) - bodyBottom(k), left: table.left - left, width: table.width, bottom: B, gap: G },
            header: ctx.head ? table.header : null,
            headTop: bodyTop(k + 1) - top,
          };
        };

        // 블록 앞 빈 칸 (블록을 다음 쪽 첫머리로). 돌려주는 값: 뒤 내용이 밀린 높이
        //   - 문단의 padding-top은 첫 글자 앞의 간격이므로 덜 민다.
        //     표는 이미 표의 윗변을 기준으로 옮긴다. 바깥 여백을 또 빼면
        //     첫 행이 다음 쪽의 머리말 여백 안에 남는다.
        //   - 재는 동안(빈 칸이 없을 때)은 앞 블록 아래 여백과 이 블록 위 여백이 겹쳐 있었으나 빈 칸이 들어가면 겹치지 않는다
        const pushBlock = (el, spec) => {
          const firstGlyph = el.tagName === "P" ? lineBoxes(el)[0]?.glyphTop : undefined;
          const inset = firstGlyph === undefined ? 0 : Math.max(0, firstGlyph - rectOf(el).top);
          const skip = Math.min(spec.height, el.tagName === "TABLE" ? 0 : Math.min(px(getComputedStyle(el).paddingTop), inset));
          spec.height -= skip;
          const shift = spec.height;
          let prev = el.previousElementSibling;
          while (prev && prev.classList.contains("page-gap")) prev = prev.previousElementSibling;
          // 글자처럼 줄 안에 놓인 것(나란히 놓인 표)은 앞 블록과 여백이 겹치지 않는다
          if (prev && !spec.inline) {
            const below = px(getComputedStyle(prev).marginBottom);
            const above = px(getComputedStyle(el).marginTop);
            if (below > 0 && above > 0) spec.height -= Math.min(below, above);
          }
          if (spec.height > 0.5) specs.push(spec);
          return shift;
        };

        // 쪽 번호 설정이 든 맨 위 블록이 놓인 쪽
        const pageMarks = [];
        const notePage = (pos, top) => {
          const hint = hintAt.get(pos);
          if (hint && (hint.pageNumber || hint.pageNumberStart || hint.hidePageNumber)) pageMarks.push({ k: pageOf(top), hint });
        };

        /** 맨 위 블록 앞의 쪽 나눔 (나눌 높이, 아니면 0) */
        const forcedGap = (node, pos, top, index) => {
          const hint = hintAt.get(pos);
          const k = pageOf(top);
          const atTop = top <= bodyTop(k) + 0.5;
          if (index > 0 && (node.attrs.pageBreak || hint?.pageBreak || breakAfter.has(pos))) {
            sync = atTop ? k : k + 1;
            return atTop ? 0 : bodyTop(k + 1) - top;
          }
          if (index > 0 && hint?.pageStart) {
            if (k === sync && !atTop) {
              sync = k + 1;
              return bodyTop(k + 1) - top;
            }
            sync = k;
          }
          return 0;
        };

        // 흐름(문서 맨 위 또는 칸 안)의 블록들을 차례로 놓는다. dy: 앞에서 민 높이. 돌려주는 값: 이 흐름 안에서 더 민 높이
        const flow = (parent, start, dy, ctx) => {
          let extra = 0;
          const items = [];
          parent.forEach((node, offset, index) => items.push({ node, pos: start + offset, index }));
          for (let i = 0; i < items.length; i += 1) {
            const { node, pos, index } = items[i];
            const el = view.nodeDOM(pos);
            if (!el || el.nodeType !== 1) continue;
            if (ctx.top) extra += corrections.get(pos) || 0;
            // 한 줄에 나란히 놓인 표들은 한 덩어리로 (줄을 통째로 다음 쪽으로)
            if (hintAt.get(pos)?.side?.first) {
              let end = i + 1;
              while (end < items.length && hintAt.get(items[end].pos)?.side && !hintAt.get(items[end].pos).side.first) end += 1;
              const added = sideFlow(items.slice(i, end), dy + extra, ctx);
              if (added !== null) {
                extra += added;
                i = end - 1;
                continue;
              }
            }
            extra += node.type.name === "table" ? tableFlow(node, pos, el, dy + extra, ctx, index) : blockFlow(node, pos, el, dy + extra, ctx, index);
          }
          return extra;
        };

        /** 나란히 놓인 표들 (한 줄). 한 쪽보다 크면 null (표마다 따로 나눈다) */
        const sideFlow = (group, dy, ctx) => {
          const tables = group.map(({ pos }) => {
            const el = view.nodeDOM(pos);
            return el && el.nodeType === 1 ? (el.tagName === "TABLE" ? el : el.querySelector("table")) : null;
          });
          if (tables.some((table) => !table)) return null;
          const rects = tables.map(rectOf);
          const margin = Math.max(...tables.map((table) => px(getComputedStyle(table).marginTop)));
          const top = Math.min(...rects.map((r) => r.top));
          const bottom = Math.max(...rects.map((r) => r.bottom));
          const first = group[0];
          if (bottom - top > bodyHeight - ctx.head) return null;
          let added = 0;
          if (ctx.top) {
            const forced = forcedGap(first.node, first.pos, top - margin + dy, first.index);
            if (forced > 0.5) added += pushBlock(tables[0], { type: "block", pos: first.pos, height: forced, inline: true });
            notePage(first.pos, top + dy + added);
          }
          const seen = ctx.top ? expect(first.pos, rects[0].top + dy + added) : null;
          const k = pageOf(top + dy + added);
          if (fitsPage(ctx, first.index, k, bottom + dy + added)) return added;
          if (top + dy + added <= bodyTop(k) + ctx.head + margin + 2) return added;
          const height = bodyTop(k + 1) + ctx.head - (top + dy + added);
          const shift = pushBlock(tables[0], { type: "block", pos: first.pos, height, inline: true, lead: leadOf(ctx, k, top + dy + added - margin, ctx.left) });
          if (seen) seen.top += shift;
          return added + shift;
        };

        const blockFlow = (node, pos, el, dy, ctx, index) => {
          const r = rectOf(el);
          let added = 0;
          if (ctx.top) {
            const forced = forcedGap(node, pos, r.top + dy, index);
            if (forced > 0.5) {
              added += pushBlock(el, { type: "block", pos, height: forced });
            }
          }
          if (ctx.top) notePage(pos, r.top + dy + added);
          const seen = ctx.top ? expect(pos, r.top + dy + added) : null;
          const k = pageOf(r.top + dy + added);
          const breaks = ctx.top ? innerBreaks.get(pos) : null;
          if (breaks) return added + breakFlow(node, pos, el, breaks, dy + added, ctx, seen);
          // 쪽 나누기 직전의 빈 줄은 글을 담지 않는다. 그 줄만 다음 쪽으로
          // 넘기면 뒤 제목의 강제 쪽 나누기가 빈 쪽을 하나 더 만든다.
          if (ctx.top && node.isTextblock && node.content.size === 0 && startsNext(index)) return added;
          if (fitsPage(ctx, index, k, r.bottom + dy + added)) return added;
          const margin = px(getComputedStyle(el).marginTop);
          if (!node.isTextblock) {
            const top = r.top + dy + added;
            if (top <= bodyTop(k) + ctx.head + 0.5) return added;
            const height = bodyTop(k + 1) + ctx.head - top;
            return added + pushBlock(el, { type: "block", pos, height, lead: leadOf(ctx, k, top - margin, ctx.left) });
          }
          const lines = lineBoxes(el);
          let pLeft = null;
          lines.forEach((line, i) => {
            // 줄 간격보다 큰 글꼴은 문단/줄 상자 위로 올라올 수 있다.
            // 실제 글자 윗변까지 다음 쪽 본문 안으로 옮긴다.
            const top = Math.min(i === 0 ? r.top : line.top, line.glyphTop ?? Infinity) + dy + added;
            const lk = pageOf(top);
            if (line.glyph + dy + added <= bodyBottom(lk) + 0.5 || top <= bodyTop(lk) + ctx.head + 0.5) return;
            const height = bodyTop(lk + 1) + ctx.head - top;
            if (i === 0) {
              const shift = pushBlock(el, { type: "block", pos, height, lead: leadOf(ctx, lk, top - margin, ctx.left) });
              added += shift;
              if (seen) seen.top += shift;
              return;
            }
            const at = lineStart(node, pos, line);
            if (at === null) return;
            if (pLeft === null) {
              const cs = getComputedStyle(el);
              pLeft = r.left + px(cs.borderLeftWidth) + px(cs.paddingLeft);
            }
            specs.push({ type: "inline", pos: at, height, lead: leadOf(ctx, lk, top, pLeft) });
            added += height;
          });
          return added;
        };

        /**
         * 쪽 나누기 개체가 가운데 든 문단: 나누기 뒤 글을 다음 쪽 첫머리로 민다 (나누기는 is-mid로 줄을 끊는다).
         * 나누기 앞뒤 부분이 각각 쪽보다 길면 보통 문단처럼 줄 사이에서 나눈다.
         */
        const breakFlow = (node, pos, el, breaks, dy, ctx, seen) => {
          let added = 0;
          let pLeft = null;
          let next = 0;
          const r = rectOf(el);
          const lines = lineBoxes(el);
          const margin = px(getComputedStyle(el).marginTop);
          lines.forEach((line, i) => {
            const top = Math.min(i === 0 ? r.top : line.top, line.glyphTop ?? Infinity) + dy + added;
            const lk = pageOf(top);
            let forced = null;
            while (next < breaks.length && rectOf(breaks[next].el).top <= line.top + 1) {
              if (i > 0) forced = breaks[next];
              next += 1;
            }
            const atTop = top <= bodyTop(lk) + ctx.head + 0.5;
            if (!forced && (line.glyph + dy + added <= bodyBottom(lk) + 0.5 || atTop)) return;
            if (forced && atTop) return;
            const height = bodyTop(lk + 1) + ctx.head - top;
            if (i === 0) {
              const shift = pushBlock(el, { type: "block", pos, height, lead: leadOf(ctx, lk, top - margin, ctx.left) });
              added += shift;
              if (seen) seen.top += shift;
              return;
            }
            const at = forced ? forced.after : lineStart(node, pos, line);
            if (at === null) return;
            if (pLeft === null) {
              const cs = getComputedStyle(el);
              pLeft = r.left + px(cs.borderLeftWidth) + px(cs.paddingLeft);
            }
            specs.push({ type: "inline", pos: at, height, lead: leadOf(ctx, lk, top, pLeft) });
            added += height;
          });
          return added;
        };

        const tableFlow = (node, pos, el, dy, ctx, index) => {
          const tableEl = el.tagName === "TABLE" ? el : el.querySelector("table");
          if (!tableEl) return blockFlow(node, pos, el, dy, ctx, index);
          const tr0 = rectOf(tableEl);
          const margin = px(getComputedStyle(tableEl).marginTop);
          let added = 0;
          if (ctx.top) {
            const forced = forcedGap(node, pos, tr0.top - margin + dy, index);
            if (forced > 0.5) {
              added += pushBlock(el, { type: "block", pos, height: forced });
            }
          }
          const hint = hintAt.get(pos) || {};
          if (ctx.top) notePage(pos, tr0.top + dy + added);
          const seen = ctx.top ? expect(pos, tr0.top + dy + added) : null;
          const k0 = pageOf(tr0.top + dy + added);
          if (fitsPage(ctx, index, k0, tr0.bottom + dy + added)) return added;
          const rows = [];
          node.forEach((row, offset) => rows.push({ node: row, pos: pos + 1 + offset, el: view.nodeDOM(pos + 1 + offset) }));
          if (rows.some((row) => !row.el || row.el.nodeType !== 1)) return added;
          let cols = 1;
          for (const row of rows) {
            let count = 0;
            row.node.forEach((cell) => (count += cell.attrs.colspan));
            cols = Math.max(cols, count);
          }
          // 행 묶음: 앞 행의 세로로 합친 칸이 걸치지 않는 행에서만 나눌 수 있다
          const groups = [];
          let reach = 0;
          let start = 0;
          rows.forEach((row, i) => {
            if (i > 0 && reach <= i) {
              groups.push([start, i - 1]);
              start = i;
            }
            row.node.forEach((cell) => (reach = Math.max(reach, i + cell.attrs.rowspan)));
          });
          groups.push([start, rows.length - 1]);
          // 표 문맥: 맨 위 표만 만든다 (칸 안 표는 바깥 표의 판·제목 행을 쓴다)
          let table = ctx.table;
          let headerEnd = 0;
          if (!table) {
            const allHeader = (row) => {
              let all = row.childCount > 0;
              row.forEach((cell) => (all &&= !!cell.attrs.header));
              return all;
            };
            while (headerEnd < rows.length && allHeader(rows[headerEnd].node)) headerEnd += 1;
            if (headerEnd >= rows.length || !groups.some(([a]) => a === headerEnd)) headerEnd = 0;
            table = { left: tr0.left, width: tr0.right - tr0.left, leads: new Set(), header: null };
            if (hint.repeatHeader && headerEnd > 0) {
              const first = rectOf(rows[0].el);
              const last = rectOf(rows[headerEnd - 1].el);
              const height = last.bottom - first.top + 2;
              table.header = { template: headerTemplate(rows.slice(0, headerEnd).map((row) => row.el), table.width), height, id: `${pos}:${Math.round(height)}:${Math.round(table.width)}` };
            }
          }
          const inner = (a) => ({ top: false, table, head: ctx.table ? ctx.head : table.header && a >= headerEnd ? table.header.height : 0 });
          // 나누지 않는 표: 한 쪽에 들어가면 통째로 넘긴다
          const whole = tr0.bottom - tr0.top;
          const wholeTop = tr0.top + dy + added;
          // 쪽 첫머리에 이미 있으면(표 위 여백만큼 아래) 넘겨도 나아지지 않는다
          const lead = Math.max(0, margin) + 2;
          if (hint.split === "none" && whole <= bodyHeight - ctx.head && wholeTop > bodyTop(k0) + ctx.head + lead) {
            const height = bodyTop(k0 + 1) + ctx.head - wholeTop;
            const shift = pushBlock(el, { type: "block", pos, height, lead: leadOf(ctx, k0, wholeTop - margin, ctx.left) });
            if (seen) seen.top += shift;
            return added + shift;
          }
          for (const [a, b] of groups) {
            if (seen && a > 0) added += corrections.get(rows[a].pos) || 0;
            const top = rectOf(rows[a].el).top + dy + added;
            const mark = seen && a > 0 ? expect(rows[a].pos, top) : null;
            const bottom = rectOf(rows[b].el).bottom + dy + added;
            const k = pageOf(top);
            if (bottom <= bodyBottom(k) + 0.5) continue;
            const head = inner(a).head;
            const room = bodyHeight - (a === 0 ? ctx.head : head);
            const atTop = top <= bodyTop(k) + (a === 0 ? ctx.head + lead : head + 0.5);
            if (hint.split !== "table" && !atTop && bottom - top <= room + 0.5) {
              // 행 묶음을 통째로 다음 쪽으로
              if (a === 0) {
                const height = bodyTop(k + 1) + ctx.head - top;
                const shift = pushBlock(el, { type: "block", pos, height, lead: leadOf(ctx, k, top - margin, ctx.left) });
                added += shift;
                if (seen) seen.top += shift;
              } else {
                const height = bodyTop(k + 1) + head - top;
                const own = !ctx.table && table.header && head ? table.header : null;
                if (own) table.leads.add(k);
                specs.push({ type: "row", pos: rows[a].pos, height, cols, header: own, headTop: bodyTop(k + 1) - top, lead: ctx.table ? leadOf(ctx, k, top, tr0.left) : null });
                added += height;
                if (mark) mark.top += height;
              }
              continue;
            }
            added += splitGroup(rows, a, b, dy + added, inner(a));
          }
          return added;
        };

        /** 행 묶음을 칸 안에서 나눈다. 돌려주는 값: 묶음이 늘어난 높이 */
        const splitGroup = (rows, a, b, dy, ctx) => {
          let grown = 0;
          const spans = [];
          for (let r = a; r <= b; r += 1) {
            const rowBottom = rectOf(rows[r].el).bottom + dy + grown;
            let bottom = rowBottom;
            rows[r].node.forEach((cell, offset) => {
              const cellPos = rows[r].pos + 1 + offset;
              const td = view.nodeDOM(cellPos);
              if (!td || td.nodeType !== 1) return;
              const cellBottom = splitCell(cell, cellPos, td, dy + grown, ctx);
              if (cell.attrs.rowspan > 1) spans.push({ end: r + cell.attrs.rowspan - 1, bottom: cellBottom });
              else bottom = Math.max(bottom, cellBottom);
            });
            for (const span of spans) if (span.end === r) bottom = Math.max(bottom, span.bottom);
            grown += bottom - rowBottom;
          }
          return grown;
        };

        /** 칸 하나를 나눈다. 돌려주는 값: 칸의 새 아래 끝 */
        const splitCell = (cell, cellPos, td, dy, ctx) => {
          const r = rectOf(td);
          const k = pageOf(r.top + dy);
          if (r.bottom + dy <= bodyBottom(k) + 0.5 || !cell.childCount) return r.bottom + dy;
          const cs = getComputedStyle(td);
          const padTop = px(cs.paddingTop);
          const below = px(cs.paddingBottom) + px(cs.borderBottomWidth);
          const firstEl = view.nodeDOM(cellPos + 1);
          const lastEl = view.nodeDOM(cellPos + cell.nodeSize - 1 - cell.lastChild.nodeSize);
          if (!firstEl || !lastEl || firstEl.nodeType !== 1 || lastEl.nodeType !== 1) return r.bottom + dy;
          const contentTop = rectOf(firstEl).top - px(getComputedStyle(firstEl).marginTop);
          const contentBottom = rectOf(lastEl).bottom + px(getComputedStyle(lastEl).marginBottom);
          // 가운데·아래 맞춤 칸은 첫 쪽 조각 안에서 맞추고 위 맞춤으로 둔다 (행이 쪽 사이로 늘어나도 그 자리에 있게)
          let shift = 0;
          const align = String(cell.attrs.vertAlign || "CENTER").toUpperCase();
          if (align !== "TOP") {
            const innerTop = r.top + dy + px(cs.borderTopWidth) + padTop;
            const room = bodyBottom(k) - innerTop;
            const height = contentBottom - contentTop;
            const offset = height <= room ? Math.max(0, align === "BOTTOM" ? room - height : (room - height) / 2) : 0;
            shift = innerTop + offset - (contentTop + dy);
            specs.push({ type: "cell", from: cellPos, to: cellPos + cell.nodeSize, pad: padTop + offset });
          }
          const left = r.left + px(cs.borderLeftWidth) + px(cs.paddingLeft);
          const extra = flow(cell, cellPos + 1, dy + shift, { ...ctx, left });
          return contentBottom + dy + shift + extra + below;
        };

        let total = 0;
        let lastBottom = T;
        try {
          total = flow(state.doc, 0, 0, { top: true, table: null, head: 0, left: 0 });
          const lastEl = state.doc.lastChild && view.nodeDOM(state.doc.content.size - state.doc.lastChild.nodeSize);
          if (lastEl && lastEl.nodeType === 1) lastBottom = rectOf(lastEl).bottom + total;
        } finally {
          host.classList.remove("kodocs-measuring");
        }
        // 잘못 잰 값(어긋난 개체 크기 등)으로 화면이 멈추지 않게 쪽 수에 한계를 둔다
        // 끝 블록이 넘침 여유로 아래 여백에 들어갔으면 쪽을 더 세지 않는다
        const lastPage = pageOf(Math.max(T, lastBottom - 1));
        const pages = Math.min(MAX_PAGES, Math.max(1, (lastPage > 0 && slackPages.has(lastPage - 1) && lastBottom <= bodyBottom(lastPage - 1) + SLACK ? lastPage - 1 : lastPage) + 1));
        view.dom.dataset.paginationSlack = [...slackPages].join(",");
        view.dom.dataset.paginationSlackPx = SLACK.toFixed(1);
        const numbers = pageNumbers(pageMarks, pages, { geometry, stride, H });
        const signature = `${pages}|${stride}|${specs.map((spec) => (spec.type === "cell" ? `c${spec.from}:${spec.pad.toFixed(1)}` : specKey(spec))).join(",")}|${numbers.map((item) => `${item.k}:${item.text}`).join(",")}`;
        const current = paginationKey.getState(state);
        if (current.breaks === signature) {
          onPages?.({ pages, stride, height: H });
          return false;
        }
        const decorations = specs.map((spec) =>
          spec.type === "cell"
            ? Decoration.node(spec.from, spec.to, { class: "page-split-cell", style: `--split-pad:${spec.pad.toFixed(2)}px` })
            : Decoration.widget(spec.pos, () => gapDom(spec), { side: -1, key: specKey(spec), ignoreSelection: true })
        );
        if (numbers.length) decorations.push(Decoration.widget(state.doc.content.size, () => pageNumbersDom(numbers), { side: 1, key: `page-numbers-${numbers.map((item) => `${item.k}:${item.text}`).join(",")}-${Math.round(stride)}`, ignoreSelection: true }));
        const gaps = DecorationSet.create(state.doc, decorations);
        view.dispatch(view.state.tr.setMeta(paginationKey, { gaps, pages, breaks: signature, corrections: new Map(corrections) }).setMeta("addToHistory", false));
        onPages?.({ pages, stride, height: H });
        return true;
      };
      /** 그린 자리와 어림을 견주어 어긋난 곳을 고칠 값에 더한다. 고칠 곳이 있으면 true */
      const verify = () => {
        const box = view.dom.getBoundingClientRect();
        const scale = box.width / (parseFloat(getComputedStyle(view.dom).width) || box.width || 1) || 1;
        let fixed = 0;
        let changed = false;
        for (const item of expects) {
          const el = view.nodeDOM(item.pos);
          if (!el || el.nodeType !== 1) continue;
          const drift = (el.getBoundingClientRect().top - box.top) / scale - item.top;
          // 반 픽셀 이하의 차이는 두고, 어림이 빗나간 만큼만 고친다.
          if (Math.abs(drift - fixed) <= 0.5) continue;
          corrections.set(item.pos, (corrections.get(item.pos) || 0) + drift - fixed);
          fixed = drift;
          changed = true;
        }
        return changed;
      };
      const measure = () => {
        frame = 0;
        if (disposed) return;
        // 형식이 화면을 맞추면(넘치는 문단을 보통 문단으로 등) 그 모양으로 잰다. 바뀐 것이 없을 때까지 (몇 번만)
        for (let round = 0; round < 3 && prepare?.(view); round += 1);
        corrections = new Map(paginationKey.getState(view.state).corrections);
        for (let round = 0; round < 3; round += 1) {
          layoutOnce();
          if (!verify()) {
            view.dom.dataset.paginationPending = "false";
            return;
          }
        }
        // 마지막에 찾은 고칠 값도 남겨 다음에 쓴다
        const current = paginationKey.getState(view.state);
        view.dispatch(view.state.tr.setMeta(paginationKey, { gaps: current.gaps, pages: current.pages, breaks: current.breaks, corrections: new Map(corrections) }).setMeta("addToHistory", false));
        // 복잡한 표는 세 번으로 수렴하지 않을 수 있다. 다음 프레임에서 이어
        // 맞추되 무한 재측정을 막고, 긴 문서가 한 프레임을 독점하지 않게 한다.
        if (++correctionPass < 3) frame = requestAnimationFrame(measure);
        else view.dom.dataset.paginationPending = "false";
      };
      const schedule = () => {
        if (!frame) {
          correctionPass = 0;
          view.dom.dataset.paginationPending = "true";
          frame = requestAnimationFrame(measure);
        }
      };
      const onLoad = () => schedule();
      view.dom.addEventListener("load", onLoad, true);
      document.fonts?.ready.then(schedule);
      // ready는 편집기를 만든 시점의 로딩만 기다린다. 문서를 바꾸거나
      // 뒤늦게 사용하는 글꼴이 도착해도 줄 높이·너비를 다시 잰다.
      document.fonts?.addEventListener("loadingdone", onLoad);
      window.addEventListener("resize", schedule);
      schedule();
      return {
        update: (_view, previous) => {
          if (previous.doc !== view.state.doc || previous.storedMarks !== view.state.storedMarks || paginationKey.getState(view.state).breaks === "") schedule();
        },
        destroy() {
          disposed = true;
          cancelAnimationFrame(frame);
          view.dom.removeEventListener("load", onLoad, true);
          document.fonts?.removeEventListener("loadingdone", onLoad);
          window.removeEventListener("resize", schedule);
        },
        schedule,
      };
    },
  });

/** 쪽 나누기를 다시 재게 한다 (글꼴을 읽은 뒤, 머리글 모양이 바뀐 뒤) */
export const remeasure = (view) => {
  const current = paginationKey.getState(view.state);
  if (current) view.dispatch(view.state.tr.setMeta(paginationKey, { gaps: current.gaps, pages: current.pages, breaks: "" }).setMeta("addToHistory", false));
};

// ── AI가 고친 곳 ──────────────────────────────────────────────────────

export const aiFlashKey = new PluginKey("aiFlash");

/** AI가 고친 범위를 잠시 칠한다. tr.setMeta(aiFlashKey, { ranges: [{ from, to }] }) 또는 { clear: true } */
export const aiFlashPlugin = () =>
  new Plugin({
    key: aiFlashKey,
    state: {
      init: () => DecorationSet.empty,
      apply(tr, set) {
        const meta = tr.getMeta(aiFlashKey);
        if (meta?.clear) return DecorationSet.empty;
        if (meta?.ranges?.length) {
          const decorations = [];
          for (const { from, to } of meta.ranges) {
            tr.doc.nodesBetween(from, to, (node, pos) => {
              const inside = pos >= from && pos + node.nodeSize <= to;
              if (node.type.name === "table_cell" && inside) {
                decorations.push(Decoration.node(pos, pos + node.nodeSize, { class: "ai-flash" }));
                return false;
              }
              if (node.type.name === "table" && inside) decorations.push(Decoration.node(pos, pos + node.nodeSize, { class: "ai-flash-table" }));
              if (node.isTextblock) {
                decorations.push(Decoration.node(pos, pos + node.nodeSize, { class: "ai-flash" }));
                return false;
              }
              return true;
            });
          }
          return DecorationSet.create(tr.doc, decorations);
        }
        return tr.docChanged ? set.map(tr.mapping, tr.doc) : set;
      },
    },
    props: { decorations: (state) => aiFlashKey.getState(state) },
  });

// ── 빈 누름틀 안내 ─────────────────────────────────────────────────────

const fieldKey = new PluginKey("fieldHints");

export const fieldHintPlugin = () =>
  new Plugin({
    key: fieldKey,
    state: {
      init: (_config, state) => buildFieldHints(state.doc),
      apply: (tr, set) => (tr.docChanged ? buildFieldHints(tr.doc) : set),
    },
    props: { decorations: (state) => fieldKey.getState(state) },
  });

const buildFieldHints = (doc) =>
  DecorationSet.create(
    doc,
    emptyFields(doc).map(({ pos, label }) =>
      Decoration.widget(
        pos,
        () => {
          const span = document.createElement("span");
          span.className = "field-hint";
          span.textContent = label;
          return span;
        },
        { side: -1, key: `field-${pos}-${label}`, ignoreSelection: true }
      )
    )
  );

// ── 찾기 ──────────────────────────────────────────────────────────────

export const findKey = new PluginKey("find");

/** 글을 찾는다: [{ from, to }] (문단 안에서만, 대소문자 구분 없음) */
export const findMatches = (doc, query) => {
  const matches = [];
  if (!query) return matches;
  const needle = query.toLowerCase();
  doc.descendants((node, pos) => {
    if (!node.isTextblock) return true;
    let text = "";
    const offsets = [];
    node.forEach((child, offset) => {
      if (child.isText) {
        for (let i = 0; i < child.text.length; i += 1) offsets.push(pos + 1 + offset + i);
        text += child.text;
      } else {
        offsets.push(pos + 1 + offset);
        text += child.type.name === "tab" ? "\t" : child.type.name === "br" ? "\n" : "\u0000";
      }
    });
    const hay = text.toLowerCase();
    let at = hay.indexOf(needle);
    while (at >= 0) {
      matches.push({ from: offsets[at], to: offsets[at + needle.length - 1] + 1 });
      at = hay.indexOf(needle, at + needle.length);
    }
    return false;
  });
  return matches;
};

export const findPlugin = () =>
  new Plugin({
    key: findKey,
    state: {
      init: () => ({ query: "", index: 0, matches: [], decorations: DecorationSet.empty }),
      apply(tr, value) {
        const meta = tr.getMeta(findKey);
        if (!meta && !tr.docChanged) return value;
        const query = meta?.query ?? value.query;
        const matches = findMatches(tr.doc, query);
        const index = Math.min(Math.max(0, meta?.index ?? value.index), Math.max(0, matches.length - 1));
        const decorations = DecorationSet.create(
          tr.doc,
          matches.map((match, i) => Decoration.inline(match.from, match.to, { class: i === index ? "find-hit is-current" : "find-hit" }))
        );
        return { query, index, matches, decorations };
      },
    },
    props: { decorations: (state) => findKey.getState(state).decorations },
  });
