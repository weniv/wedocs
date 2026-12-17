import { useEffect, useRef, useState } from "react";
import { createStudio } from "../../rhwp-sdk/index.js";
import { createRhwpAdapter } from "./adapter.js";
import { confirmContentLoss } from "./confirm.js";
import "./rhwp.css";

const IS_MAC = /Mac|iPhone|iPad/.test(navigator.userAgentData?.platform || navigator.platform || "");

const deadline = (promise, ms, message) => {
  let timer;
  return Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(message)), ms); })]).finally(() => clearTimeout(timer));
};

export default function RhwpTab({ bytes, name, losses = 0, onReady, onDirty, onFallback, onCommand, onError }) {
  const host = useRef(null);
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    let cancelled = false, studio = null, adapter = null, offKeys = () => {};
    const abort = new AbortController();
    (async () => {
      try {
        // 문서 바이트는 SDK의 MessageChannel로만 넘긴다.
        const url = new URL("/rhwp-studio/index.html?chrome=embed", location.href);
        const pending = createStudio(host.current, { studioUrl: url.href, renderer: "canvas2d", chrome: { menu: false, toolbar: false, statusbar: false }, requestTimeoutMs: 240000, loadTimeoutMs: 20000, signal: abort.signal });
        pending.then((instance) => { if (cancelled) instance.destroy(); }, () => {});
        studio = await deadline(pending, 25000, "한글 문서 화면이 제때 뜨지 않았어요.");
        if (cancelled) return;
        studio.element.title = "한글 문서 편집기";
        await deadline(studio.loadFile(bytes, name || "document.hwpx", { skipUnsavedGuard: true, suppressDialogs: true }), bytes.length > 50 * 1024 * 1024 ? 240000 : 60000, "한글 문서를 여는 데 시간이 오래 걸려요.");
        if (cancelled) return;
        adapter = await createRhwpAdapter(studio, { onChange: ({ dirty }) => { if (!cancelled && (adapter || dirty)) onDirty(dirty); }, onError, importedLosses: losses, confirmLoss: confirmContentLoss });
        const win = studio.element.contentWindow;
        const keydown = (event) => {
          // 앱의 창이 떠 있는 동안(문서가 inert) 문서는 글쇠를 받지 않는다. 다시 싣는 사이 잠깐 초점이 와도 글이 들어가지 않게
          if (studio.element?.closest?.("[inert]")) { event.preventDefault(); event.stopImmediatePropagation(); return; }
          if (event.isComposing || event.keyCode === 229) return;
          // 한글의 새 문서 키 Alt+N (rhwp 자체의 새 문서 대신 wedocs의 새 문서 탭). Mac의 Option+N은 글자(ñ)를 치는 키라 받지 않는다
          if (!IS_MAC && event.key !== "Dead" && event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey && event.code === "KeyN") {
            event.preventDefault(); event.stopImmediatePropagation();
            Promise.resolve(onCommand("file:new")).catch(onError);
            return;
          }
          if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
          const key = event.key.toLowerCase();
          const target = event.target;
          if ((key === "z" || key === "y") && target?.getAttribute("aria-label") !== "문서 편집 입력") return;
          let command = null, value;
          // 한글의 스타일 단축키: Ctrl+1~9 (Ctrl+0은 두 형식 모두 배율 100%로 남긴다)
          const digit = /^Digit([1-9])$/.exec(event.code)?.[1];
          if (digit !== undefined && !event.shiftKey && target?.getAttribute("aria-label") === "문서 편집 입력") { command = "style:index"; value = Number(digit) - 1; }
          else if ((key === "h" || key === "ㅗ") && !event.shiftKey) command = "edit:replace";
          else if (key === "s" || key === "ㄴ") command = event.shiftKey ? "saveAs" : "save";
          else if (key === "o" || key === "ㅐ") command = "file:open";
          else if (key === "n" || key === "ㅜ") command = "file:new";
          else if ((key === "p" || key === "ㅔ") && !event.shiftKey) command = "print";
          // 한글의 기본 도구 상자 접기/펴기. 문서 안에서 누르면 앱 메뉴까지 가지 않으니 여기서 받는다 (Mac은 받지 않는다)
          else if (event.code === "F1" && !event.shiftKey && !IS_MAC) command = "view:toolbox";
          else if (key === "z" && !event.shiftKey) command = "edit:undo";
          else if (key === "y" || (key === "z" && event.shiftKey)) command = "edit:redo";
          if (command) { event.preventDefault(); event.stopImmediatePropagation(); Promise.resolve(onCommand(command, value)).catch(onError); }
        };
        win.addEventListener("keydown", keydown, true);
        offKeys = () => win.removeEventListener("keydown", keydown, true);
        onReady(adapter);
        setLoading(false);
      } catch (error) {
        abort.abort();
        if (!cancelled) {
          offKeys();
          adapter ? adapter.destroy() : studio?.destroy();
          host.current?.replaceChildren();
          onFallback(error);
        }
      }
    })();
    return () => { cancelled = true; abort.abort(); offKeys(); adapter ? adapter.destroy() : studio?.destroy(); host.current?.replaceChildren(); };
    // 열 문서가 달라질 때만 새 studio를 만든다.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bytes]);
  return <div className="rhwp-workspace"><div className="rhwp-mount" ref={host} />{loading && <div className="rhwp-loading" role="status">한글 문서를 여는 중…</div>}</div>;
}
