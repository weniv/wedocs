// 문서 점검 창: AI의 check_document와 같은 규칙(common/docRules.js)으로 지금 문서를 보고 결과를 보인다. 문서는 바꾸지 않는다.
import { useEffect, useRef, useState } from "react";
import { CHECK_STYLES } from "../../common/docRules.js";
import { useDialogFocus } from "../lib/dialogFocus.js";

// 블록 번호는 AI가 자리를 짚을 때 쓰는 값이라 사람에게는 보이지 않는다 (따온 글로 자리를 찾는다)
const forPeople = (text) => text.replace(/^(?:블록 \d+|문서)( [^·]*?)? · /, "").replace(/ \(같은 것 (\d+)곳 더: [^)]*\)/, " (같은 것 $1곳 더)");

/** @param {{ onCheck: (style: string) => Promise<string>, onClose: () => void }} props onCheck은 점검 결과 글을 돌려준다 */
const CheckDialog = ({ onCheck, onClose }) => {
  const [style, setStyle] = useState("general");
  const [result, setResult] = useState(null);
  const ref = useRef(null);
  useDialogFocus(ref);
  useEffect(() => {
    let current = true;
    setResult(null);
    onCheck(style).then((text) => current && setResult(text), (error) => current && setResult(error.message));
    return () => { current = false; };
  }, [style, onCheck]);
  const [summary, ...lines] = (result || "").split("\n");
  return <div className="sd-overlay" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
    <div ref={ref} className="sd-dialog ck-dialog" role="dialog" aria-modal="true" aria-label="문서 점검"
      onKeyDown={(event) => { if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); onClose(); } }}>
      <div className="sd-title">문서 점검</div>
      <div className="ck-body">
        <label className="sd-field"><span>문서 종류</span>
          <select value={style} onChange={(event) => setStyle(event.target.value)}>
            {Object.entries(CHECK_STYLES).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
          </select>
        </label>
        <div className="ck-result" role="status" aria-busy={result === null}>
          {result === null ? <p>점검하는 중이에요.</p> : <>
            <p><strong>{summary}</strong></p>
            {lines.map((line, index) => {
              const match = /^\[(틀림|확인)\] ([\s\S]*)$/.exec(line);
              return match ? <div key={index} className={`ck-item${match[1] === "틀림" ? " is-error" : ""}`}><em>{match[1]}</em><span>{forPeople(match[2])}</span></div> : <p key={index} className="sd-note">{line}</p>;
            })}
          </>}
        </div>
      </div>
      <div className="sd-actions"><button type="button" className="sd-button is-primary" onClick={onClose}>닫기</button></div>
    </div>
  </div>;
};

export default CheckDialog;
