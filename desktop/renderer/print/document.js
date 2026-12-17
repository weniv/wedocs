import { nextLayout, waitForResources } from "./pages.js";
import { rhwpPages } from "../rhwp/print.js";

/** 화면의 배치가 끝난 뒤 쪽별로 보이는 블록만 복사한다. 원본 편집기·선택·배율은 건드리지 않는다. */
export const documentPages = async (editor) => {
  if (editor?.engine === "rhwp") return rhwpPages(editor.studio);
  const host = editor?.view.dom.closest(".kodocs");
  if (!host) throw new Error("인쇄할 문서가 없어요.");
  await waitForResources(host);
  editor.remeasure();
  const deadline = Date.now() + 30000;
  while (editor.view.dom.dataset.paginationPending === "true") {
    if (Date.now() > deadline) throw new Error("쪽 나눔을 준비하는 데 시간이 오래 걸려요. 잠시 후 다시 시도해 주세요.");
    await new Promise((resolve) => setTimeout(resolve, 16));
  }
  await nextLayout();
  const geometry = editor.page();
  const width = geometry.width / 100, height = geometry.height / 100;
  const sheets = [...host.querySelectorAll(".sheets > .sheet")];
  const stride = sheets.length > 1 ? parseFloat(sheets[1].style.top) : height * 96 / 72 + 24;
  const source = editor.view.dom, rect = source.getBoundingClientRect();
  const scale = rect.width / parseFloat(getComputedStyle(source).width);
  const root = host.cloneNode(false), mount = host.querySelector(".mount").cloneNode(false), body = source.cloneNode(false);
  root.style.transform = "none";
  root.style.position = "absolute";
  root.style.left = "0";
  root.style.setProperty("--desk", "#fff");
  body.contentEditable = "false";
  body.classList.remove("is-reveal", "is-reveal-done");
  body.style.caretColor = "transparent";
  // 긴 문서의 각 쪽에 본문 전체를 복제하지 않는다. 표 내부는 셀 병합·반복 제목의 배치를 유지한다.
  const blocks = [...source.children].map((node) => {
    const box = node.getBoundingClientRect();
    // 글 뒤·앞에 얹은 그림과 도형은 문단의 상자 밖까지 보일 수 있다.
    const visual = [box, ...[...node.querySelectorAll(".is-floating")].map((el) => el.getBoundingClientRect())];
    const copy = node.cloneNode(true);
    const top = (box.top - rect.top) / scale;
    if (!node.classList.contains("page-numbers")) {
      copy.style.setProperty("position", "absolute", "important");
      copy.style.setProperty("top", `${top}px`, "important");
      copy.style.setProperty("left", `${(box.left - rect.left) / scale}px`, "important");
      copy.style.setProperty("width", `${box.width / scale}px`, "important");
      copy.style.setProperty("margin", "0", "important");
      copy.style.boxSizing = "border-box";
    }
    copy.querySelectorAll("[id]").forEach((el) => el.removeAttribute("id"));
    copy.querySelectorAll("[contenteditable]").forEach((el) => el.setAttribute("contenteditable", "false"));
    copy.querySelectorAll(".field-hint").forEach((el) => el.remove());
    copy.querySelectorAll(".selectedCell,.find-hit,.is-current,.ai-flash,.ai-flash-table").forEach((el) => el.classList.remove("selectedCell", "find-hit", "is-current", "ai-flash", "ai-flash-table"));
    return { copy, top: (Math.min(...visual.map((r) => r.top)) - rect.top) / scale, bottom: (Math.max(...visual.map((r) => r.bottom)) - rect.top) / scale, numbers: node.classList.contains("page-numbers") };
  });
  return Array.from({ length: Math.max(1, sheets.length) }, (_, index) => ({
    width, height,
    create: () => {
      const page = root.cloneNode(false), holder = mount.cloneNode(false), content = body.cloneNode(false);
      const top = index * stride, bottom = top + height * 96 / 72;
      page.style.top = `${-top}px`;
      for (const block of blocks) if (block.numbers || (block.bottom > top && block.top < bottom)) content.append(block.copy.cloneNode(true));
      holder.append(content);
      page.append(holder);
      return page;
    },
  }));
};
