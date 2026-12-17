// Word 문서에서 그림을 고르면 그림 위에 뜨는 그림 메뉴 (한글 문서 화면의 그림 메뉴와 같은 항목).
// 글자처럼·글 앞으로·글 뒤로, 띄운 그림의 가로·세로 자리, 폭(높이는 비율대로), 속성…, 지우기.
// 값은 편집기 API(editor.setPicture)로 넘기고, 한 번 바꿀 때마다 실행 취소 한 단계다.
import { useEffect, useLayoutEffect, useRef, useState } from "react";

export const ORDERS = [["front", "맨 앞", "맨 앞으로: 겹친 그림 가운데 가장 위로"], ["forward", "앞", "앞으로: 한 칸 위로"], ["backward", "뒤", "뒤로: 한 칸 아래로"], ["back", "맨 뒤", "맨 뒤로: 겹친 그림 가운데 가장 아래로"]];
export const LAYOUTS = [["inline", "글자처럼"], ["front", "글 앞으로"], ["behind", "글 뒤로"]];

/** Enter·초점 이동 때만 값을 넘기는 숫자 칸 (치는 동안 그림이 흔들리지 않게) */
const MmField = ({ label, title, value, disabled, onCommit }) => {
  const [text, setText] = useState(value ?? "");
  useEffect(() => setText(value ?? ""), [value]);
  const commit = () => {
    const number = Number(text);
    if (text === "" || !Number.isFinite(number) || number === value) return setText(value ?? "");
    onCommit(number);
  };
  return <label className="pb-field" title={title}>
    <span>{label}</span>
    <input type="number" value={text} disabled={disabled} onChange={(event) => setText(event.target.value)} onBlur={commit}
      onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); commit(); } }} />
    <em>mm</em>
  </label>;
};

/**
 * @param {{ editor: object, picture: { pos, layout, x, y, width, height }, onOpenDialog: () => void, onArrange: (order: string) => void }} props
 */
const PictureBar = ({ editor, picture, onOpenDialog, onArrange }) => {
  const ref = useRef(null);
  const [place, setPlace] = useState(null);
  // 고른 그림 바로 위(자리가 없으면 아래)에 둔다. 문서를 넘기면 따라간다
  useLayoutEffect(() => {
    const update = () => {
      const dom = editor.view.nodeDOM(picture.pos);
      const box = (dom?.querySelector?.("img") || dom)?.getBoundingClientRect?.();
      const bar = ref.current?.getBoundingClientRect();
      if (!box || !bar) return;
      const top = box.top - bar.height - 8 >= 60 ? box.top - bar.height - 8 : box.bottom + 8;
      setPlace({ top, left: Math.max(8, Math.min(box.left, window.innerWidth - bar.width - 8)) });
    };
    update();
    const workspace = editor.view.dom.closest(".workspace");
    workspace?.addEventListener("scroll", update, { passive: true });
    window.addEventListener("resize", update);
    return () => { workspace?.removeEventListener("scroll", update); window.removeEventListener("resize", update); };
  }, [editor, picture]);
  const set = (patch) => {
    try { editor.setPicture(patch); } catch { /* 글자 입력 중: 다음에 다시 */ }
  };
  const floating = picture.layout !== "inline";
  return <div ref={ref} className="picture-bar" role="toolbar" aria-label="그림 메뉴" style={place || { visibility: "hidden", top: 0, left: 0 }}
    onMouseDown={(event) => { if (event.target.tagName !== "INPUT") event.preventDefault(); }}>
    <div className="pb-group" role="radiogroup" aria-label="본문과의 배치">
      {LAYOUTS.map(([value, label]) =>
        <button key={value} type="button" role="radio" aria-checked={picture.layout === value} className={`pb-button${picture.layout === value ? " is-active" : ""}`}
          onClick={() => picture.layout !== value && set({ layout: value })}>{label}</button>)}
    </div>
    <span className="pb-divider" />
    <MmField label="가로" title="띄운 그림의 자리: 문단(기준) 왼쪽에서 잰 거리" value={floating ? picture.x : null} disabled={!floating} onCommit={(x) => set({ x })} />
    <MmField label="세로" title="띄운 그림의 자리: 문단(기준) 위에서 잰 거리" value={floating ? picture.y : null} disabled={!floating} onCommit={(y) => set({ y })} />
    {floating && <div className="pb-group" role="group" aria-label="겹침 순서">
      {ORDERS.map(([value, label, title]) => <button key={value} type="button" className="pb-button" title={title} onClick={() => onArrange?.(value)}>{label}</button>)}
    </div>}
    <MmField label="폭" title="높이는 비율대로 바뀌어요" value={picture.width} onCommit={(width) => width > 0 && set({ width })} />
    <span className="pb-divider" />
    <button type="button" className="pb-button" onClick={onOpenDialog}>속성…</button>
    <button type="button" className="pb-button" onClick={() => editor.deletePicture()}>지우기</button>
  </div>;
};

export default PictureBar;
