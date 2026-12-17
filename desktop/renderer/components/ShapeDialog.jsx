// Word 문서(와 이전 HWPX 편집기)의 글자 모양·문단 모양·셀 테두리/배경 창, Word 문서의 그림 속성 창(그림을 두 번 누름).
// 한글 문서 화면(rhwp)은 rhwp의 창을 쓰고, 이 창은 고른 값을 편집기 서식 명령(editor/commands.js) 한 번으로 넘긴다.
import { useEffect, useRef, useState } from "react";

const ALIGN_OPTIONS = [["LEFT", "왼쪽"], ["CENTER", "가운데"], ["RIGHT", "오른쪽"], ["JUSTIFY", "양쪽"], ["DISTRIBUTE", "배분"]];
const BORDER_OPTIONS = [["keep", "그대로"], ["thin", "실선 (가늘게)"], ["thick", "실선 (굵게)"], ["none", "없음"]];
const TITLES = { char: "글자 모양", para: "문단 모양", cell: "셀 테두리/배경", picture: "그림 속성" };
const PICTURE_LAYOUTS = [["inline", "글자처럼 취급"], ["front", "글 앞으로"], ["behind", "글 뒤로"]];

const NumberField = ({ label, value, onChange, step = 1, min, max, unit, disabled = false }) => (
  <label className="sd-field"><span>{label}</span>
    <span className="sd-input"><input type="number" value={value} step={step} min={min} max={max} disabled={disabled} onChange={(event) => onChange(event.target.value)} />{unit && <em>{unit}</em>}</span>
  </label>
);

/**
 * @param {{ kind: "char"|"para"|"cell"|"picture", initial: object, fonts?: string[], onApply: (values: object) => void, onClose: () => void }} props
 */
const ShapeDialog = ({ kind, initial, fonts = [], onApply, onClose }) => {
  const [values, setValues] = useState(initial);
  const ref = useRef(null);
  const set = (key) => (value) => setValues((current) => ({ ...current, [key]: value }));
  useEffect(() => {
    ref.current?.querySelector("input, select")?.focus();
  }, []);
  const submit = (event) => {
    event.preventDefault();
    onApply(values);
  };
  return <div className="sd-overlay" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
    <form ref={ref} className="sd-dialog" noValidate role="dialog" aria-modal="true" aria-label={TITLES[kind]} onSubmit={submit}
      onKeyDown={(event) => { if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); onClose(); } }}>
      <div className="sd-title">{TITLES[kind]}</div>
      <div className="sd-body">
        {kind === "char" && <>
          <label className="sd-field"><span>글꼴</span>
            <select value={values.font} onChange={(event) => set("font")(event.target.value)}>
              {[...new Set([values.font, ...fonts].filter(Boolean))].map((font) => <option key={font} value={font}>{font}</option>)}
            </select>
          </label>
          <NumberField label="크기" value={values.size} onChange={set("size")} step={0.5} min={1} max={200} unit="pt" />
          <div className="sd-checks">
            {[["bold", "굵게"], ["italic", "기울임"], ["underline", "밑줄"], ["strike", "취소선"]].map(([key, label]) =>
              <label key={key}><input type="checkbox" checked={!!values[key]} onChange={(event) => set(key)(event.target.checked)} />{label}</label>)}
          </div>
          <label className="sd-field"><span>글자 색</span><input type="color" value={values.color} onChange={(event) => set("color")(event.target.value)} /></label>
        </>}
        {kind === "para" && <>
          <label className="sd-field"><span>정렬</span>
            <select value={values.align} onChange={(event) => set("align")(event.target.value)}>
              {ALIGN_OPTIONS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          </label>
          <NumberField label="왼쪽 여백" value={values.left} onChange={set("left")} step={0.5} min={0} unit="pt" />
          <label className="sd-field"><span>첫 줄</span>
            <span className="sd-input">
              <select value={values.firstLine} onChange={(event) => set("firstLine")(event.target.value)} aria-label="첫 줄 모양">
                <option value="normal">보통</option><option value="indent">들여쓰기</option><option value="hanging">내어쓰기</option>
              </select>
              <input type="number" value={values.firstAmount} step={0.5} min={0} disabled={values.firstLine === "normal"} aria-label="첫 줄 간격 (pt)"
                onChange={(event) => set("firstAmount")(event.target.value)} /><em>pt</em>
            </span>
          </label>
          <NumberField label="줄 간격" value={values.lineSpacing} onChange={set("lineSpacing")} step={1} min={50} max={500} unit="%" />
          <NumberField label="문단 위" value={values.prev} onChange={set("prev")} step={1} min={0} unit="pt" />
          <NumberField label="문단 아래" value={values.next} onChange={set("next")} step={1} min={0} unit="pt" />
        </>}
        {kind === "cell" && <>
          <label className="sd-field"><span>테두리</span>
            <select value={values.border} onChange={(event) => set("border")(event.target.value)}>
              {BORDER_OPTIONS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          </label>
          <label className="sd-field"><span>배경</span>
            <span className="sd-input">
              <label className="sd-inline"><input type="checkbox" checked={values.useFill} onChange={(event) => set("useFill")(event.target.checked)} />색 채우기</label>
              <input type="color" value={values.fill} disabled={!values.useFill} onChange={(event) => set("fill")(event.target.value)} aria-label="배경 색" />
            </span>
          </label>
          <p className="sd-note">고른 칸 모두에 적용해요. 칸을 고르지 않았으면 커서가 든 칸이에요.</p>
        </>}
        {kind === "picture" && <>
          <fieldset className="sd-radios">
            <legend>본문과의 배치</legend>
            {PICTURE_LAYOUTS.map(([value, label]) =>
              <label key={value}><input type="radio" name="picture-layout" value={value} checked={values.layout === value} onChange={() => set("layout")(value)} />{label}</label>)}
            {initial.layout === "wrap" && <label><input type="radio" name="picture-layout" value="wrap" checked={values.layout === "wrap"} onChange={() => set("layout")("wrap")} />지금대로 (글 둘러싸기)</label>}
          </fieldset>
          <NumberField label="가로 자리" value={values.layout === "inline" ? "" : values.x} disabled={values.layout === "inline"} onChange={set("x")} step={0.5} unit="mm" />
          <NumberField label="세로 자리" value={values.layout === "inline" ? "" : values.y} disabled={values.layout === "inline"} onChange={set("y")} step={0.5} unit="mm" />
          <NumberField label="폭" value={values.width} onChange={(width) => setValues((current) => ({ ...current, width, ...(current.keepRatio && Number(width) > 0 ? { height: Math.round((Number(width) * initial.height / initial.width) * 10) / 10 } : {}) }))} step={0.5} min={1} unit="mm" />
          <NumberField label="높이" value={values.height} onChange={(height) => setValues((current) => ({ ...current, height, ...(current.keepRatio && Number(height) > 0 ? { width: Math.round((Number(height) * initial.width / initial.height) * 10) / 10 } : {}) }))} step={0.5} min={1} unit="mm" />
          <label className="sd-inline"><input type="checkbox" checked={!!values.keepRatio} onChange={(event) => set("keepRatio")(event.target.checked)} />크기 비율 유지</label>
          <p className="sd-note">도장·서명은 '글 앞으로'를 고른 뒤 그림을 끌어 자리를 맞추세요. 자리는 그림이 든 문단의 왼쪽 위에서 잰 거리예요.</p>
        </>}
      </div>
      <div className="sd-actions">
        <button type="button" className="sd-button" onClick={onClose}>취소</button>
        <button type="submit" className="sd-button is-primary">설정</button>
      </div>
    </form>
  </div>;
};

export default ShapeDialog;
