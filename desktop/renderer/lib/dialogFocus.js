// 창이 떠 있는 동안 한글 문서(rhwp iframe)가 초점을 가져가면 창 안의 쓰던 칸으로 돌려준다.
// rhwp는 문서를 읽거나 다시 실을 때 iframe 안에서 초점을 잡아, Firefox 등에서 Esc와 글쇠가 창에 닿지 않는다.
import { useEffect } from "react";

/** @param {{ current: HTMLElement | null }} ref 창 요소 */
export const useDialogFocus = (ref) => {
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return undefined;
    const first = () => dialog.querySelector("select, input, textarea, button");
    let last = first();
    last?.focus();
    const remember = (event) => { last = event.target; };
    const keep = () => {
      // 초점이 다른 칸·단추에 있거나 다른 프로그램으로 옮긴 것이면 그대로 둔다
      const now = document.activeElement;
      if (document.hasFocus() && (!now || now === document.body || now.tagName === "IFRAME")) (last?.isConnected ? last : first())?.focus();
    };
    // Firefox는 iframe이 막히면(inert) 알림 없이 초점을 body로 떨어뜨려, 창이 떠 있는 동안만 가끔 살핀다
    const timer = setInterval(keep, 300);
    dialog.addEventListener("focusin", remember);
    return () => { dialog.removeEventListener("focusin", remember); clearInterval(timer); };
  }, [ref]);
};
