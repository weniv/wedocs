// 메뉴 단축키. 데스크톱은 앱 메뉴(desktop/main/menu.cjs)가 받던 것을 웹에서는 화면이 직접 받는다.
// 편집기가 원래 받는 단축키(굵게·실행 취소·정렬·쪽 나누기 등, desktop/renderer/editor/editor.js)는 여기 없다.
// 브라우저가 내주지 않는 단축키(Ctrl+N 새 창, Ctrl+W 탭 닫기, Ctrl+Tab)는 Alt+N, Alt+W로 바꿨다.

export const isMac = /Mac|iPhone|iPad/.test(navigator.userAgentData?.platform || navigator.platform || "");
export const MOD = isMac ? "Cmd" : "Ctrl";
export const TAB_KEYS = { newTab: isMac ? "Option+N" : "Alt+N", closeTab: isMac ? "Option+W" : "Alt+W" };

/** 눌린 글쇠에 맞는 명령. { command } (문서 화면에 보낼 명령) 또는 { action } (탭 틀이 하는 일), 없으면 null */
export const shortcutOf = (event) => {
  const mod = event.ctrlKey || event.metaKey;
  const { shiftKey: shift, altKey: alt, code, key } = event;
  if (alt && !mod && !shift) {
    if (code === "KeyN") return { action: "newDocument" };
    if (code === "KeyW") return { action: "closeTab" };
    return null;
  }
  if (!mod || alt) return null;
  // 한글의 기본 도구 상자 접기/펴기 (Mac의 Cmd+F1은 화면 미러링이라 받지 않는다)
  if (code === "F1" && !shift && !isMac) return { command: "view:toolbox" };
  const letter = code.startsWith("Key") ? code.slice(3).toLowerCase() : "";
  if (shift) return letter === "s" ? { command: "saveAs" } : null;
  switch (letter) {
    case "o":
      return { action: "open" };
    case "s":
      return { command: "save" };
    case "p":
      return { command: "print" };
    case "f":
      return { command: "edit:find" };
    case "h":
      return { command: "edit:replace" };
    default:
  }
  if (key === "=" || key === "+" || code === "NumpadAdd") return { command: "zoom:in" };
  if (key === "-" || code === "NumpadSubtract") return { command: "zoom:out" };
  if (code === "Digit0" || code === "Numpad0") return { command: "zoom:reset" };
  if (key === "/" || code === "Slash") return { command: "help:shortcuts" };
  return null;
};
