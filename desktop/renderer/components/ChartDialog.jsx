// 그래프 창: 종류·제목·자료(표처럼 한 줄에 항목, 값)를 적으면 차트 그림을 만들어 커서 자리에 넣는다.
// 그림은 AI의 insert_chart와 같은 SVG→PNG 길을 쓴다 (common/chart.js, lib/chartPng.js).
import { useEffect, useMemo, useRef, useState } from "react";
import { CHART_TYPES, chartSvg, parseChartTable } from "../../common/chart.js";

const SAMPLE = "항목, 값\n1월, 120\n2월, 150\n3월, 90\n4월, 180";

/** @param {{ onApply: (spec: object) => void, onClose: () => void }} props */
const ChartDialog = ({ onApply, onClose }) => {
  const [type, setType] = useState("bar");
  const [title, setTitle] = useState("");
  const [table, setTable] = useState(SAMPLE);
  const ref = useRef(null);
  useEffect(() => { ref.current?.querySelector("select")?.focus(); }, []);
  const built = useMemo(() => {
    try {
      const spec = { type, title, ...parseChartTable(table) };
      return { spec, svg: chartSvg(spec).svg };
    } catch (error) { return { error: error.message }; }
  }, [type, title, table]);
  const submit = (event) => {
    event.preventDefault();
    if (built.spec) onApply(built.spec);
  };
  return <div className="sd-overlay" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
    <form ref={ref} className="sd-dialog cd-dialog" noValidate role="dialog" aria-modal="true" aria-label="그래프 넣기" onSubmit={submit}
      onKeyDown={(event) => { if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); onClose(); } }}>
      <div className="sd-title">그래프 넣기</div>
      <div className="sd-body">
        <label className="sd-field"><span>종류</span>
          <select value={type} onChange={(event) => setType(event.target.value)}>
            {Object.entries(CHART_TYPES).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
          </select>
        </label>
        <label className="sd-field"><span>제목</span>
          <input type="text" className="cd-text" value={title} maxLength={100} onChange={(event) => setTitle(event.target.value)} />
        </label>
        <label className="cd-table"><span>자료</span>
          <textarea value={table} spellCheck={false} aria-label="자료" onChange={(event) => setTable(event.target.value)} />
        </label>
        <p className="sd-note">한 줄에 항목과 값을 쉼표나 Tab으로 나눠 적어요. 값이 둘 이상이면 여러 줄 묶음이 되고, 첫 줄이 글자면 묶음 이름으로 써요.</p>
        <div className="cd-preview" aria-label="미리보기" role="img">
          {built.svg ? <div dangerouslySetInnerHTML={{ __html: built.svg }} /> : <p className="cd-error">{built.error}</p>}
        </div>
      </div>
      <div className="sd-actions">
        <button type="button" className="sd-button" onClick={onClose}>취소</button>
        <button type="submit" className="sd-button is-primary" disabled={!built.spec}>넣기</button>
      </div>
    </form>
  </div>;
};

export default ChartDialog;
