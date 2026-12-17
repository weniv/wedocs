/** 옮기지 못한 내용을 확인한 뒤에만 저장한다. */
export const confirmContentLoss = (count, purpose = "save", { signal } = {}) => new Promise((resolve) => {
  if (signal?.aborted) { resolve(false); return; }
  const dialog = document.createElement("dialog");
  dialog.className = "rhwp-loss-dialog";
  dialog.setAttribute("aria-label", "옮기지 못한 내용 확인");
  const text = document.createElement("p");
  text.textContent = `한글 문서 엔진이 ${count}군데를 그대로 옮기지 못했다고 알려 왔어요. 원본의 그림·개체·정보가 빠질 수 있어요. ${purpose === "switch" ? "이 내용으로 이전 편집기를 열까요?" : "이 내용으로 저장할까요?"}`;
  const cancel = document.createElement("button"), save = document.createElement("button");
  cancel.textContent = "취소";
  save.textContent = purpose === "switch" ? "확인하고 열기" : "확인하고 저장";
  cancel.onclick = () => dialog.close("cancel");
  save.onclick = () => dialog.close("save");
  const previous = document.activeElement;
  dialog.append(text, cancel, save);
  document.body.append(dialog);
  const abort = () => dialog.close("cancel");
  dialog.addEventListener("close", () => { signal?.removeEventListener("abort", abort); const accepted = dialog.returnValue === "save"; dialog.remove(); previous?.focus(); resolve(accepted); }, { once: true });
  dialog.showModal();
  signal?.addEventListener("abort", abort, { once: true });
  cancel.focus();
});
