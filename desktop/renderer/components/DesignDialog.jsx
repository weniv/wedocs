// 디자인 조각 창: 표지·제목·요약 상자·핵심 숫자·단계·일정표를 골라 넣는다. AI의 insert_design과 같은 명령을 쓴다 (common/design.js).
import { useEffect, useMemo, useRef, useState } from "react";
import { DESIGN_FORMS, DESIGN_KINDS, designFromForm } from "../../common/design.js";
import { useDialogFocus } from "../lib/dialogFocus.js";

const valuesOf = (kind) => Object.fromEntries(DESIGN_FORMS[kind].fields.map(([key, , sample]) => [key, sample]));

/** @param {{ onPlaces: () => Promise<Array<{ block: number, text: string }>>, onApply: (spec: object) => void, onClose: () => void }} props */
const DesignDialog = ({ onPlaces, onApply, onClose }) => {
  const [kind, setKind] = useState("title");
  const [values, setValues] = useState(() => valuesOf("title"));
  const [places, setPlaces] = useState([]);
  const [place, setPlace] = useState("end");
  const ref = useRef(null);
  useDialogFocus(ref);
  useEffect(() => {
    let current = true;
    onPlaces().then((list) => current && setPlaces(list), () => {});
    return () => { current = false; };
  }, [onPlaces]);
  const choose = (next) => {
    setKind(next);
    setValues(valuesOf(next));
    if (next === "cover" || next === "title") setPlace("start");
    else if (place === "start") setPlace("end");
  };
  const built = useMemo(() => {
    try { return { spec: designFromForm(kind, values) }; } catch (error) { return { error: error.message }; }
  }, [kind, values]);
  const submit = (event) => {
    event.preventDefault();
    if (!built.spec) return;
    onApply({ ...built.spec, ...(place === "end" ? {} : { after: place === "start" ? 0 : Number(place) }) });
  };
  const form = DESIGN_FORMS[kind];
  return <div className="sd-overlay" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
    <form ref={ref} className="sd-dialog dd-dialog" noValidate role="dialog" aria-modal="true" aria-label="디자인 조각 넣기" onSubmit={submit}
      onKeyDown={(event) => { if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); onClose(); } }}>
      <div className="sd-title">디자인 조각 넣기</div>
      <div className="sd-body">
        <label className="dd-field"><span>조각</span>
          <select aria-label="조각" value={kind} onChange={(event) => choose(event.target.value)}>
            {Object.entries(DESIGN_KINDS).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
          </select>
        </label>
        <label className="dd-field"><span>넣을 자리</span>
          <select aria-label="넣을 자리" value={place} onChange={(event) => setPlace(event.target.value)}>
            <option value="end">문서 맨 끝</option>
            <option value="start">문서 맨 앞</option>
            {places.map((item) => <option key={item.block} value={item.block}>{`‘${item.text}’ 뒤`}</option>)}
          </select>
        </label>
        {form.fields.map(([key, name, , rows]) => <label key={`${kind}-${key}`} className="dd-field"><span>{name}</span>
          {rows ? <textarea aria-label={name} rows={rows} spellCheck={false} value={values[key]} onChange={(event) => setValues({ ...values, [key]: event.target.value })} />
            : <input type="text" aria-label={name} value={values[key]} onChange={(event) => setValues({ ...values, [key]: event.target.value })} />}
        </label>)}
        <p className="sd-note">{form.hint} 흑백으로 인쇄해도 보이게 회색과 선만 써요. 넣은 뒤에는 보통 표처럼 고쳐요.</p>
        {built.error && <p className="cd-error" role="alert">{built.error}</p>}
      </div>
      <div className="sd-actions">
        <button type="button" className="sd-button" onClick={onClose}>취소</button>
        <button type="submit" className="sd-button is-primary" disabled={!built.spec}>넣기</button>
      </div>
    </form>
  </div>;
};

export default DesignDialog;
