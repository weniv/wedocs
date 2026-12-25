// 설치형과 웹에서 같은 쪽을 확인한다. 화면에는 한 쪽만 만들고, 출력할 때 고른 쪽들을 만든다.
import { nextLayout, paperPoints, parsePageRange, waitForResources } from "./pages.js";
import "./preview.css";

const element = (tag, className, text) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
};

const CHANGED = "인쇄를 준비하는 동안 문서가 계속 바뀌었어요. AI 편집이 끝난 뒤 다시 눌러 주세요.";

/**
 * source: { pages: [{ width, height (pt), create: () => 요소 또는 Promise }], render?: 쪽 번호들 → 요소를 차례로 내는 생성기,
 *           changed?: () => 문서가 바뀌었는지, dispose?: () => void }
 * reload: 문서가 바뀌었을 때 source를 다시 만든다.
 */
export const showPrintPreview = ({ source, reload, title, onPrint, onExportPdf, primary = "print" }) => {
  let pages = source.pages;
  if (!pages.length) throw new Error("인쇄할 쪽이 없어요.");
  if (document.querySelector(".print-preview")) { source.dispose?.(); return Promise.resolve(null); }
  const previousFocus = document.activeElement;
  const dialog = element("dialog", "print-preview");
  dialog.setAttribute("aria-label", "인쇄 미리보기");
  const header = element("header", "print-preview-header");
  const heading = element("div", "print-preview-title");
  heading.append(element("strong", "", "인쇄 미리보기"), element("span", "", title || "문서"));
  const actions = element("div", "print-preview-actions");
  const close = element("button", "", "닫기");
  const print = element("button", primary === "print" ? "is-primary" : "", "인쇄…");
  const pdf = element("button", primary === "pdf" ? "is-primary" : "", "PDF로 저장…");
  actions.append(close);
  if (onExportPdf) actions.append(pdf);
  actions.append(print);
  header.append(heading, actions);
  const controls = element("div", "print-preview-controls");
  const prev = element("button", "", "이전 쪽");
  const next = element("button", "", "다음 쪽");
  const pageInput = element("input");
  pageInput.type = "number";
  pageInput.min = "1";
  pageInput.max = String(pages.length);
  pageInput.setAttribute("aria-label", "미리볼 쪽");
  const count = element("span", "", `/ ${pages.length}쪽`);
  const zoom = element("select");
  zoom.setAttribute("aria-label", "미리보기 배율");
  for (const [value, label] of [[0, "너비에 맞춤"], [50, "50%"], [75, "75%"], [100, "100%"], [125, "125%"], [150, "150%"]]) {
    const option = element("option", "", label);
    option.value = String(value);
    zoom.append(option);
  }
  const rangeLabel = element("label", "print-preview-range", "출력할 쪽 ");
  const range = element("input");
  range.type = "text";
  range.placeholder = "전체 (예: 1-3, 5)";
  rangeLabel.append(range);
  controls.append(prev, pageInput, count, next, zoom, rangeLabel);
  const status = element("p", "print-preview-status", "용지 크기와 쪽 나눔을 확인한 뒤 출력해 주세요.");
  status.setAttribute("role", "status");
  const viewport = element("div", "print-preview-viewport");
  const sizing = element("div", "print-preview-sizing");
  const paper = element("div", "print-preview-paper");
  sizing.append(paper);
  viewport.append(sizing);
  dialog.append(header, controls, status, viewport);
  document.body.append(dialog);
  let index = 0, running = false, disposed = false, canceled = false, shown = 0;
  const resize = () => {
    const page = pages[index];
    const scale = Number(zoom.value) / 100 || Math.min(1, Math.max(0.1, (viewport.clientWidth - 64) / (page.width * 96 / 72)));
    paper.style.transform = `scale(${scale})`;
    sizing.style.width = `${page.width * 96 / 72 * scale}px`;
    sizing.style.height = `${page.height * 96 / 72 * scale}px`;
  };
  /** 미리보기가 떠 있는 동안 AI가 고친 문서를 따라간다. 다시 읽었으면 true */
  const refresh = async () => {
    if (!reload || !await source.changed?.()) return false;
    const fresh = await reload();
    if (disposed) { fresh.dispose?.(); return false; }
    source.dispose?.();
    source = fresh;
    pages = source.pages;
    index = Math.min(index, pages.length - 1);
    pageInput.max = String(pages.length);
    count.textContent = `/ ${pages.length}쪽`;
    return true;
  };
  const buttons = () => {
    prev.disabled = running || index === 0;
    next.disabled = running || index === pages.length - 1;
  };
  const render = async () => {
    const turn = shown += 1;
    pageInput.value = String(index + 1);
    buttons();
    try {
      await refresh();
      const page = pages[index];
      const content = await page.create();
      // 쪽을 빨리 넘기면 늦게 온 앞쪽 그림은 버린다.
      if (turn !== shown || disposed) return;
      paper.style.width = `${page.width}pt`;
      paper.style.height = `${page.height}pt`;
      paper.replaceChildren(content);
      pageInput.value = String(index + 1);
      paper.dataset.page = String(index + 1);
      buttons();
      resize();
    } catch (error) {
      if (turn === shown && !disposed) status.textContent = error.message || String(error);
    }
  };
  const go = (to) => {
    const target = Math.max(0, Math.min(pages.length - 1, to));
    if (running) return;
    index = target;
    viewport.scrollTop = 0;
    render();
  };
  const observer = new ResizeObserver(resize);
  observer.observe(viewport);
  prev.onclick = () => go(index - 1);
  next.onclick = () => go(index + 1);
  pageInput.onchange = () => go(Math.round(Number(pageInput.value) || 1) - 1);
  zoom.onchange = resize;
  // 메뉴/편집기 단축키가 미리보기 뒤 문서를 바꾸지 않게 한다. Ctrl+P는 미리보기에서 인쇄한다.
  dialog.addEventListener("keydown", (event) => {
    event.stopPropagation();
    if ((event.ctrlKey || event.metaKey) && event.code === "KeyP") { event.preventDefault(); if (!running) print.click(); }
    const step = { PageDown: 1, PageUp: -1 }[event.key];
    if (step && !event.ctrlKey && !event.altKey && !event.metaKey) { event.preventDefault(); go(index + step); }
  });
  /** 고른 쪽을 모두 만든다. 100쪽이 넘으면 몇 초 걸리므로 얼마나 됐는지 보여 주고 멈출 수 있게 한다. */
  const compose = async (indices, output) => {
    const sizes = new Map(), rendered = source.render?.(indices);
    for (const [done, i] of indices.entries()) {
      const page = pages[i], paperSize = { width: paperPoints(page.width), height: paperPoints(page.height) };
      const key = `${paperSize.width}:${paperSize.height}`;
      if (!sizes.has(key)) sizes.set(key, { name: `wenotePaper${sizes.size}`, ...paperSize });
      const sheet = element("section", "print-page");
      sheet.style.cssText = `page:${sizes.get(key).name};width:${paperSize.width}pt;height:calc(${paperSize.height}pt - 0.02px)`;
      const inner = element("div");
      inner.style.cssText = `width:${page.width}pt;height:${page.height}pt`;
      inner.append(rendered ? (await rendered.next()).value : await page.create());
      if (canceled) return false;
      sheet.append(inner);
      output.append(sheet);
      if (indices.length > 5) status.textContent = `${done + 1} / ${indices.length}쪽을 준비하고 있어요…`;
      // 화면(진행 글과 취소 단추)이 멈춘 듯 보이지 않게 틈을 준다.
      if (done % 4 === 3) await new Promise((resolve) => setTimeout(resolve, 0));
    }
    const style = element("style");
    style.textContent = [...sizes.values()].map((p) => `@page ${p.name}{size:${p.width}pt ${p.height}pt;margin:0}`).join("\n");
    output.prepend(style);
    return true;
  };
  const run = async (job) => {
    if (running || disposed) return;
    let output;
    const idle = [...dialog.querySelectorAll("button,input,select")].filter((node) => node !== close);
    try {
      running = true;
      canceled = false;
      idle.forEach((node) => { node.disabled = true; });
      close.textContent = "취소";
      status.textContent = "인쇄할 쪽을 준비하고 있어요…";
      let indices;
      for (let turn = 0; ; turn += 1) {
        if (turn === 3) throw new Error(CHANGED);
        if (await refresh()) { running = false; await render(); running = true; buttons(); }
        indices = parsePageRange(range.value, pages.length);
        output?.remove();
        output = element("div", "print-output");
        if (!await compose(indices, output)) { status.textContent = "출력을 취소했어요."; return; }
        // 준비하는 사이 문서가 바뀌었으면 앞뒤 쪽이 서로 다른 때의 글이 되므로 처음부터 다시 만든다.
        if (!await source.changed?.()) break;
      }
      document.body.append(output);
      document.body.classList.add("wenote-printing");
      await waitForResources(output);
      await nextLayout();
      if (canceled) { status.textContent = "출력을 취소했어요."; return; }
      close.disabled = true;
      const result = await job(indices);
      status.textContent = result?.error || (result?.filePath ? "PDF로 저장했어요." : "출력 창을 닫았어요. 다시 확인하거나 닫기를 눌러 주세요.");
    } catch (error) {
      status.textContent = error.message || String(error);
    } finally {
      document.body.classList.remove("wenote-printing");
      output?.remove();
      running = false;
      close.textContent = "닫기";
      close.disabled = false;
      idle.forEach((node) => { node.disabled = false; });
      buttons();
    }
  };
  print.onclick = () => run(onPrint);
  pdf.onclick = () => run(onExportPdf);
  return new Promise((resolve) => {
    const cleanup = () => {
      disposed = true;
      observer.disconnect();
      dialog.remove();
      source.dispose?.();
      if (previousFocus?.isConnected) previousFocus.focus();
      resolve(null);
    };
    dialog.addEventListener("cancel", (event) => { if (running) { event.preventDefault(); canceled = true; } });
    dialog.addEventListener("close", cleanup, { once: true });
    close.onclick = () => { if (running) canceled = true; else dialog.close(); };
    dialog.showModal();
    render();
    (primary === "pdf" && onExportPdf ? pdf : print).focus();
  });
};
