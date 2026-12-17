// Word 문서(와 이전 HWPX 편집기)의 오른쪽 클릭 메뉴. 한글 문서 화면(rhwp)은 rhwp의 메뉴를 쓴다.
// 항목은 앱 메뉴와 같은 명령(App.jsx runCommand)을 부른다.
import { useEffect, useLayoutEffect, useRef, useState } from "react";

const EditorContextMenu = ({ x, y, look, onCommand, onClose }) => {
  const ref = useRef(null);
  const [position, setPosition] = useState({ left: x, top: y });
  useLayoutEffect(() => {
    const rect = ref.current.getBoundingClientRect();
    setPosition({ left: Math.max(4, Math.min(x, window.innerWidth - rect.width - 4)), top: Math.max(4, Math.min(y, window.innerHeight - rect.height - 4)) });
    ref.current.querySelector("button:not(:disabled)")?.focus({ preventScroll: true });
  }, [x, y]);
  useEffect(() => {
    const close = (event) => { if (!ref.current?.contains(event.target)) onClose(); };
    const key = (event) => { if (event.key === "Escape") { event.preventDefault(); onClose(); } };
    document.addEventListener("mousedown", close, true);
    document.addEventListener("keydown", key, true);
    window.addEventListener("blur", onClose);
    window.addEventListener("resize", onClose);
    return () => {
      document.removeEventListener("mousedown", close, true);
      document.removeEventListener("keydown", key, true);
      window.removeEventListener("blur", onClose);
      window.removeEventListener("resize", onClose);
    };
  }, [onClose]);
  const picture = look?.picture;
  const items = [
    ["잘라내기", "edit:cut", "Ctrl+X"], ["복사", "edit:copy", "Ctrl+C"], ["붙여넣기", "edit:paste", "Ctrl+V"], null,
    // Word 문서에서 그림을 골랐을 때: 한글·Word의 그림 메뉴처럼 배치를 바로 바꾼다
    ...(picture ? [["글자처럼 취급", "picture:inline", "", picture.layout === "inline"], ["글 앞으로", "picture:front", "", picture.layout === "front"],
      ["글 뒤로", "picture:behind", "", picture.layout === "behind"],
      ...(picture.layout !== "inline" ? [["맨 앞으로", "picture:bringFront"], ["앞으로", "picture:forward"], ["뒤로", "picture:backward"], ["맨 뒤로", "picture:sendBack"]] : []),
      ["그림 속성…", "picture:props", "두 번 누르기"], null] : []),
    ["글자 모양…", "format:charShape", "Alt+L"], ["문단 모양…", "format:paraShape", "Alt+T"],
    ...(look?.inTable ? [null,
      ["위에 줄 넣기", "table:rowBefore"], ["아래에 줄 넣기", "table:rowAfter"], ["왼쪽에 칸 넣기", "table:colBefore"], ["오른쪽에 칸 넣기", "table:colAfter"],
      ["줄 지우기", "table:deleteRow"], ["칸 지우기", "table:deleteCol"], null,
      ["셀 합치기", "table:merge", "", !look.cellBlock], ["셀 나누기", "table:split", "", !look.merged], ["셀 테두리/배경…", "table:border-each"], null,
      ["표 지우기", "table:delete"]] : []),
  ];
  return <div ref={ref} className="ctx-menu" role="menu" aria-label="편집 메뉴" style={position}
    onKeyDown={(event) => {
      if (!["ArrowDown", "ArrowUp"].includes(event.key)) return;
      event.preventDefault();
      const buttons = [...ref.current.querySelectorAll("button:not(:disabled)")];
      const at = buttons.indexOf(document.activeElement);
      buttons[(at + (event.key === "ArrowDown" ? 1 : -1) + buttons.length) % buttons.length]?.focus();
    }}>
    {items.map((item, index) => item === null
      ? <div key={`sep-${index}`} className="ctx-separator" role="separator" />
      : <button key={item[1]} type="button" role="menuitem" className="ctx-item" disabled={!!item[3]}
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => { onClose(); onCommand(item[1]); }}><span>{item[0]}</span><em>{item[2] || ""}</em></button>)}
  </div>;
};

export default EditorContextMenu;
