// 실제 탭을 다루는 공통 점검 도구. 문서 글은 호출자가 단언하고 로그에 남기지 않는다.
import assert from "node:assert/strict";
export const isRhwp = (frame) => frame.evaluate(() => window.__kodocsEditor?.engine === "rhwp");
export const waitDocument = async (frame) => {
  await frame.waitForFunction(() => !!window.__kodocsEditor, null, { timeout: 120000 });
  if (await isRhwp(frame)) await frame.evaluate(() => window.__kodocsEditor.studio.kodocs("state"));
  else await frame.waitForFunction(() => document.querySelector(".kodocs-editor")?.dataset.paginationPending === "false", null, { timeout: 60000 });
};
export const typeAtStart = async (page, frame, text) => {
  if (await isRhwp(frame)) {
    await frame.evaluate(() => window.__kodocsEditor.focus());
    await page.keyboard.press(process.platform === "darwin" ? "Meta+ArrowUp" : "Control+Home");
  } else {
    await frame.locator(".kodocs-editor").focus();
    await frame.evaluate(() => {
      const e = window.__kodocsEditor;
      let pos;
      e.view.state.doc.descendants((node, at) => { if (pos === undefined && node.isText && node.text.trim()) pos = at; });
      e.view.dispatch(e.view.state.tr.setSelection(e.view.state.selection.constructor.near(e.view.state.doc.resolve(pos || 1))));
    });
  }
  await page.keyboard.insertText(text);
};
export const acceptLossIfShown = async (frame) => {
  const confirm = frame.locator(".rhwp-loss-dialog");
  // 저장 검사 뒤 대화상자 또는 다운로드가 온다. 호출부의 다운로드 대기와 함께 실행한다.
  await confirm.waitFor({ state: "visible", timeout: 3000 }).then(() => confirm.getByRole("button", { name: "확인하고 저장" }).click(), () => {});
};
export const rhwpLayout = async (frame) => frame.evaluate(async () => {
  const studio = window.__kodocsEditor.studio, pages = await studio.pageCount();
  let lines = 0;
  const texts = [];
  for (let i = 0; i < pages; i += 1) {
    const svg = new DOMParser().parseFromString(await studio.getPageSvg(i), "image/svg+xml");
    if (svg.querySelector("parsererror") || svg.documentElement.localName !== "svg") throw new Error("쪽 SVG 오류");
    lines += svg.querySelectorAll("text").length;
    texts.push([...svg.querySelectorAll("text")].map((node) => node.textContent).join("").replace(/\s+/g, ""));
  }
  return { pages, lines, texts };
});
export const assertRhwp = async (frame) => assert.equal(await isRhwp(frame), true, "HWPX는 rhwp로 연다");
