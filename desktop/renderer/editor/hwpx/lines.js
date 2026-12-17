// 한글이 저장한 줄 나눔을 따르는 화면 (고치지 않은 HWPX 문단만).
//
// 한글은 문서를 열 때 줄 배치(hp:lineseg)를 다시 계산하지 않고 저장한 대로 그린다. 브라우저 글꼴은 한글보다 조금 넓거나
// 좁아서, 한글에서 한 줄에 꼭 맞던 칸·문단이 두 줄로 접히고 표 행이 커져 쪽이 밀린다 (실제 문서에서 쪽 수가 늘어난 주된 까닭).
// 그래서 고치지 않은 문단은 한글이 줄을 바꾼 글자 앞에서 줄을 바꾸고(<br> 표시), 그 밖에서는 접지 않는다(white-space: pre).
//   - 양쪽 정렬: 줄 바꿈 앞 줄은 text-align-last로 양쪽에 맞추고, 끝 줄은 보이지 않는 채움 요소로 왼쪽에 둔다 (한글처럼)
//   - 넘치는 문단: 브라우저 글이 줄 너비를 넘으면 글자 사이를 조금 좁힌다(--fit-ls). 그래도 넘치면(다른 프로그램이 쓴
//     엉터리 줄 배치 등) 이 문단은 보통 문단처럼 접는다.
//   - 문단을 고치면(노드가 바뀌면) 바로 보통 문단이 된다. 저장할 XML에는 손대지 않는다.
// lineseg textpos는 한글 글자 자리: 글자 1, 줄 바꿈·고정폭 빈칸 1, 탭·조판 부호(구역·단 설정, 표, 그림, 필드 …) 8, 형광펜·변경 추적 표시 0.
import { Plugin, PluginKey } from "prosemirror-state";
import { Decoration, DecorationSet } from "prosemirror-view";
import { child, elements } from "../../../common/xml.js";
import { nodeHints } from "../plugins.js";

export const linesKey = new PluginKey("hwpx-lines");

const ZERO_WIDTH = new Set(["hp:markpenBegin", "hp:markpenEnd", "hp:insertBegin", "hp:insertEnd", "hp:deleteBegin", "hp:deleteEnd"]);
const ONE_WIDTH = new Set(["hp:lineBreak", "hp:fwSpace", "hp:nbSpace", "hp:hyphen"]);

/** 항목 하나가 한글 글자 자리 몇 개인지 */
const units = (item) => {
  if (item.type === "text") return item.text.length;
  if (item.type === "inline") return ZERO_WIDTH.has(item.el.name) ? 0 : ONE_WIDTH.has(item.el.name) ? 1 : 8;
  return 8;
};

/**
 * 한글 줄 배치 → 편집기 문단 안 자리(줄 첫 글자 앞). 문단 항목(paragraphItems)이 편집기 내용과 같은 차례일 때만.
 * 맞지 않으면(자리가 개체 가운데에 떨어지는 등) null
 * @returns {{ breaks: number[], count: number, lengths: number[] } | null}
 */
export const lineBreaks = (p, items) => {
  const segs = elements(child(p, "hp:linesegarray"), "hp:lineseg");
  if (!segs.length) return null;
  const starts = segs.map((seg) => Number(seg.attrs.textpos));
  if (starts[0] !== 0 || starts.some((value, i) => !Number.isInteger(value) || (i > 0 && value <= starts[i - 1]))) return null;
  // 한글 자리 → 편집기 자리
  const breaks = [];
  let unit = 0;
  let offset = 0;
  let next = 1;
  for (const item of items) {
    const size = item.type === "text" ? item.text.length : 1;
    const width = units(item);
    while (next < starts.length && starts[next] < unit + width) {
      // 줄이 이 항목 안에서 시작한다: 글이면 그 글자 앞, 개체면 어긋난 것
      if (item.type !== "text" || starts[next] < unit) return null;
      breaks.push(offset + (starts[next] - unit));
      next += 1;
    }
    if (next < starts.length && starts[next] === unit + width) {
      // 줄 바꿈(hp:lineBreak) 뒤 줄은 이미 그 자리에서 바뀐다
      if (!(item.type === "inline" && item.el.name === "hp:lineBreak")) breaks.push(offset + size);
      next += 1;
    }
    unit += width;
    offset += size;
  }
  if (next < starts.length) return null;
  // 같은 자리에 두 번(빈 줄) 또는 문단 끝의 줄 바꿈은 쓰지 않는다
  const unique = [...new Set(breaks)].filter((value) => value > 0 && value < offset);
  const edges = [0, ...unique, offset];
  return { breaks: unique, count: segs.length, lengths: edges.slice(1).map((value, i) => value - edges[i]) };
};

const ALIGN_JUSTIFY = new Set(["JUSTIFY"]);
const ALIGN_DISTRIBUTE = new Set(["DISTRIBUTE", "DISTRIBUTE_SPACE"]);

const brDom = () => {
  const br = document.createElement("br");
  br.className = "hwp-fit-br";
  return br;
};
const fillDom = () => {
  const span = document.createElement("span");
  span.className = "hwp-fit-fill";
  return span;
};

/**
 * @param {{ header: { paraPr(id): { align?: string } | null } }} hdoc
 */
export const linesPlugin = (hdoc) => {
  // 따르지 않기로 한 문단(노드)과 좁힌 글자 사이(px)
  const rejected = new WeakSet();
  const squeezed = new WeakMap();

  const decorate = (node, pos, out) => {
    const lines = nodeHints.get(node)?.lines;
    if (!lines || rejected.has(node)) return;
    const align = hdoc.header.paraPr(node.attrs.paraPr)?.align || "JUSTIFY";
    const classes = ["hwp-fit"];
    if (lines.breaks.length && (ALIGN_JUSTIFY.has(align) || ALIGN_DISTRIBUTE.has(align))) classes.push("hwp-fit-justify");
    const attrs = { class: classes.join(" ") };
    const squeeze = squeezed.get(node);
    if (squeeze) attrs.style = `--fit-ls:${-squeeze.toFixed(2)}px`;
    out.push(Decoration.node(pos, pos + node.nodeSize, attrs, { fit: node }));
    for (const at of lines.breaks) out.push(Decoration.widget(pos + 1 + at, brDom, { side: -2, key: "fit-br", ignoreSelection: true, marks: [] }));
    // 양쪽 정렬의 끝 줄은 늘이지 않는다 (배분 정렬은 끝 줄도 늘인다)
    if (classes.length > 1 && ALIGN_JUSTIFY.has(align)) out.push(Decoration.widget(pos + node.nodeSize - 1, fillDom, { side: 2, key: "fit-fill", ignoreSelection: true, marks: [] }));
  };

  const build = (doc, from = 0, to = doc.content.size) => {
    const out = [];
    doc.nodesBetween(from, to, (node, pos) => {
      if (node.isTextblock) {
        if (pos >= from && pos + node.nodeSize <= to) decorate(node, pos, out);
        return false;
      }
      return true;
    });
    return out;
  };

  /** 바뀐 곳을 품은 문단들의 범위 */
  const touched = (tr) => {
    const ranges = [];
    tr.mapping.maps.forEach((map, index) => {
      const rest = tr.mapping.slice(index + 1);
      map.forEach((_a, _b, start, end) => ranges.push([rest.map(start, -1), rest.map(end, 1)]));
    });
    const doc = tr.doc;
    return ranges.map(([a, b]) => {
      let from = Math.max(0, Math.min(a, doc.content.size));
      let to = Math.max(from, Math.min(b, doc.content.size));
      const $from = doc.resolve(from);
      const $to = doc.resolve(to);
      // 바뀐 곳이 든 맨 안쪽 글 블록까지 넓힌다
      for (let d = $from.depth; d > 0; d -= 1) if ($from.node(d).isTextblock) from = $from.before(d);
      for (let d = $to.depth; d > 0; d -= 1) if ($to.node(d).isTextblock) to = $to.after(d);
      return [from, to];
    });
  };

  const plugin = new Plugin({
    key: linesKey,
    state: {
      init: (_config, state) => DecorationSet.create(state.doc, build(state.doc)),
      apply(tr, set) {
        const meta = tr.getMeta(linesKey);
        if (meta?.rebuild) return DecorationSet.create(tr.doc, build(tr.doc));
        if (!tr.docChanged) return set;
        let next = set.map(tr.mapping, tr.doc);
        for (const [from, to] of touched(tr)) {
          const stale = next.find(from, to);
          if (stale.length) next = next.remove(stale);
          const fresh = build(tr.doc, from, to);
          if (fresh.length) next = next.add(tr.doc, fresh);
        }
        return next;
      },
    },
    props: { decorations: (state) => linesKey.getState(state) },
  });

  // 잰 문단 (노드 → 잰 때의 글꼴 차례). 글꼴이 새로 오면 너비가 바뀌어 다시 잰다
  const checked = new WeakMap();
  let epoch = 0;
  const bump = () => (epoch += 1);
  if (typeof document !== "undefined") document.fonts?.addEventListener?.("loadingdone", bump);

  /**
   * 화면에 그린 뒤 넘치는 문단을 고른다 (쪽 나누기가 재기 전에 부른다). 고친 것이 있으면 true
   * @param {import("prosemirror-view").EditorView} view
   */
  plugin.check = (view) => {
    const set = linesKey.getState(view.state);
    if (!set) return false;
    let changed = false;
    const range = document.createRange();
    for (const deco of set.find(undefined, undefined, (spec) => !!spec.fit)) {
      const node = deco.spec.fit;
      const el = view.nodeDOM(deco.from);
      if (!el || el.nodeType !== 1 || !el.isConnected) continue;
      const box = el.getBoundingClientRect();
      const stamp = `${epoch}:${Math.round(box.width)}`;
      if (!box.width || checked.get(node) === stamp) continue;
      const cs = getComputedStyle(el);
      // 화면 CSS가 아직 붙지 않았으면(접히는 모양) 다음에 잰다
      if (cs.whiteSpace !== "pre") continue;
      checked.set(node, stamp);
      const right = box.right - (parseFloat(cs.paddingRight) || 0) - (parseFloat(cs.borderRightWidth) || 0);
      // 문단 안 글 상자들의 오른쪽 끝 (높이 없는 채움 요소·줄 바꿈은 빼고)
      range.selectNodeContents(el);
      let worst = 0;
      for (const r of range.getClientRects()) if (r.height > 0.5 && r.width > 0.5) worst = Math.max(worst, r.right - right);
      const scale = box.width / (el.offsetWidth || box.width) || 1;
      const over = worst / scale;
      if (over <= 1) continue;
      // 넘친 만큼을 가장 긴 줄의 글자 수로 나눠 좁힌다 (글자 크기의 12%까지). 그보다 넘치면 보통 문단으로
      const chars = Math.max(1, ...(nodeHints.get(node)?.lines.lengths || [node.textContent.length]));
      const size = parseFloat(cs.fontSize) || 13;
      const need = (squeezed.get(node) || 0) + over / chars + 0.05;
      if (need <= size * 0.12) squeezed.set(node, need);
      else rejected.add(node);
      checked.delete(node);
      changed = true;
    }
    if (changed) view.dispatch(view.state.tr.setMeta(linesKey, { rebuild: true }).setMeta("addToHistory", false));
    return changed;
  };
  return plugin;
};
