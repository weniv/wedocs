// MCP가 글을 채운 뒤 화면의 쪽 배치를 점검한다. 본문 내용은 결과에 싣지 않는다.
export const inspectLayout = (view, geometry, { stride, pages }) => {
  const dom = view.dom, box = dom.getBoundingClientRect();
  const scale = box.width / (parseFloat(getComputedStyle(dom).width) || box.width || 1) || 1;
  const height = geometry.height / 75;
  const top = (geometry.top + geometry.header) / 75;
  const bottom = height - (geometry.bottom + geometry.footer) / 75;
  const report = Array.from({ length: pages }, (_, i) => ({ page: i + 1, lines: new Set(), first: Infinity, last: 0, objects: 0, overflow: false }));
  const slack = new Set((dom.dataset.paginationSlack || "").split(",").filter(Boolean).map(Number));
  const extra = parseFloat(dom.dataset.paginationSlackPx) || 0;
  const collect = (rect, object = false, checkOverflow = true) => {
    if (rect.width < 0.5 || rect.height < 0.5) return;
    const y = (rect.top - box.top) / scale, end = (rect.bottom - box.top) / scale;
    const first = Math.max(0, Math.floor(y / stride)), last = Math.min(pages - 1, Math.floor((end - 0.01) / stride));
    for (let k = first; k <= last; k += 1) {
      const item = report[k];
      const a = Math.max(y - k * stride, top), b = Math.min(end - k * stride, bottom);
      item.first = Math.min(item.first, a);
      item.last = Math.max(item.last, b);
      if (object) item.objects += 1;
      else item.lines.add(Math.round(a / 2));
      if (checkOverflow && (y - k * stride < top - 3 || end - k * stride > bottom + 3 + (slack.has(k) ? extra : 0))) item.overflow = true;
    }
  };
  const walker = document.createTreeWalker(dom, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  for (let node; (node = walker.nextNode());) {
    if (!node.textContent.trim() || node.parentElement.closest(".page-gap,.page-numbers,.field-hint,.is-floating")) continue;
    range.selectNodeContents(node);
    for (const rect of range.getClientRects()) collect(rect);
  }
  for (const el of dom.querySelectorAll("img:not(.ProseMirror-separator),.hwp-shape,td")) {
    if (el.closest(".page-gap,.hwp-col-row")) continue;
    collect(el.getBoundingClientRect(), true, el.tagName !== "TD");
  }
  return report.map((item) => ({
    page: item.page,
    lines: item.lines.size,
    empty: item.lines.size === 0 && item.objects === 0,
    sparse: item.lines.size > 0 && item.lines.size <= 8 && item.last - item.first < (bottom - top) * 0.25,
    overflow: item.overflow,
  }));
};

export const describeLayout = (pages) => {
  const numbers = (key) => pages.filter((p) => p[key]).map((p) => p.page).join(", ") || "없음";
  return [
    `화면 배치: ${pages.length}쪽 (wedocs 미리보기 기준)`,
    `빈 쪽: ${numbers("empty")}`,
    `본문이 적어 큰 빈 여백을 검토할 쪽: ${numbers("sparse")}`,
    `본문 여백을 넘는 글·개체가 있는 쪽: ${numbers("overflow")}`,
    "빈 여백은 의도된 쪽 나눔·답변란일 수도 있어요. 한글·Word의 최종 조판은 별도로 확인하세요.",
  ].join("\n");
};

export const layoutInfo = async (editor) => {
  await document.fonts.ready;
  editor.remeasure();
  const deadline = Date.now() + 30000;
  while (editor.view.dom.dataset.paginationPending === "true") {
    if (Date.now() > deadline) throw new Error("화면 쪽 배치를 계산 중이에요. 잠시 후 document_info로 다시 확인해 주세요.");
    await new Promise((resolve) => setTimeout(resolve, 16));
  }
  const host = editor.view.dom.closest(".kodocs");
  const sheets = host?.querySelectorAll(".sheets > .sheet");
  const pages = sheets?.length || 1;
  const stride = pages > 1 ? parseFloat(sheets[1].style.top) : editor.page().height / 75 + 24;
  return describeLayout(inspectLayout(editor.view, editor.page(), { stride, pages }));
};
