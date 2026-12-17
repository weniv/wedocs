// 누름틀 채우기 창: 문서의 누름틀을 목록으로 보여 주고 Tab으로 옮겨 가며 채운다.
// 목록은 AI의 list_fields와 같은 것이고, 채우기는 AI의 fill_fields를 그대로 한 번 부른다 (실행 취소 한 단계).
import { useEffect, useRef, useState } from "react";

const labelOf = (field, index) => field.name || field.direction || field.tag || `누름틀 ${index + 1}`;
// 여러 문단으로 된 칸은 한 줄 입력으로 고치면 문단이 합쳐진다. 창에서는 고치지 않는다
const MULTI_PARAGRAPH = "여러 문단으로 된 칸이라 여기서는 고치지 않아요. 문서에서 직접 고쳐 주세요.";
const lockedReason = (field) => (field.readOnly ? field.readOnlyReason || "읽기 전용 누름틀이에요." : /\r|\n/.test(field.text || "") ? MULTI_PARAGRAPH : "");

/**
 * @param {{ entries: Array<{ index: number, field: { name?: string, direction?: string, tag?: string, text?: string, readOnly?: boolean, readOnlyReason?: string, where?: string } }>,
 *   onApply: (values: Record<string, string>) => void, onClose: () => void }} props
 *   index는 문서 전체 필드 목록(list_fields)의 차례다. 채울 때 "#index+1"로 가리킨다.
 */
const FieldsDialog = ({ entries, onApply, onClose }) => {
  const [values, setValues] = useState(() => entries.map(({ field }) => field.text || ""));
  const ref = useRef(null);
  useEffect(() => { ref.current?.querySelector("input:not(:disabled)")?.focus(); }, []);
  const submit = (event) => {
    event.preventDefault();
    const changed = {};
    entries.forEach(({ field, index }, at) => {
      if (!lockedReason(field) && values[at] !== (field.text || "")) changed[`#${index + 1}`] = values[at];
    });
    onApply(changed);
  };
  return <div className="sd-overlay" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
    <form ref={ref} className="sd-dialog fd-dialog" noValidate role="dialog" aria-modal="true" aria-label="누름틀 채우기" onSubmit={submit}
      onKeyDown={(event) => { if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); onClose(); } }}>
      <div className="sd-title">누름틀 채우기</div>
      <div className="sd-body fd-body">
        <p className="sd-note">Tab으로 다음 칸, Enter로 모두 채워요. 한 번 채운 것은 Ctrl+Z 한 번으로 되돌려요.</p>
        {entries.map(({ field, index }, at) => {
          const locked = lockedReason(field);
          return <label key={index} className="fd-row" title={locked || field.where || ""}>
            <span className="fd-label">{labelOf(field, index)}</span>
            <input type="text" value={values[at]} disabled={!!locked} placeholder={field.direction || ""}
              onChange={(event) => setValues((current) => current.map((value, i) => (i === at ? event.target.value : value)))} />
            {locked && <span className="fd-locked">{locked}</span>}
          </label>;
        })}
      </div>
      <div className="sd-actions">
        <button type="button" className="sd-button" onClick={onClose}>취소</button>
        <button type="submit" className="sd-button is-primary">채우기</button>
      </div>
    </form>
  </div>;
};

export default FieldsDialog;
