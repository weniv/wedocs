// 문서 형식과 관계없이 쓰는 도구 막대. 덜 쓰는 기능은 팝오버에 모은다.
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import Icon from "./Icon.jsx";

const SIZES = [8, 9, 10, 10.5, 11, 12, 13, 14, 15, 16, 18, 20, 22, 24, 28, 32, 36, 48];
// 앞은 한글·Windows 글꼴, 뒤(나눔명조~)는 앱에 넣은 글꼴 (lib/fonts.js, 이 PC에 없어도 그려진다)
export const COMMON_FONTS = ["함초롬바탕", "함초롬돋움", "맑은 고딕", "바탕", "돋움", "굴림", "궁서", "휴먼명조", "나눔고딕",
  "나눔명조", "리디바탕", "나눔스퀘어 네오", "페이퍼로지", "나눔손글씨 펜", "D2Coding"];
// rhwp 엔진(HWPX)은 아직 이 글꼴을 그리지 못해 맑은 고딕으로 바꿔 그리므로 목록에서 뺀다 (나눔명조·D2Coding은 rhwp에도 들어 있다)
const NOT_IN_RHWP = new Set(["리디바탕", "나눔스퀘어 네오", "페이퍼로지", "나눔손글씨 펜"]);
const LINE_SPACINGS = [100, 130, 150, 160, 180, 200, 250];
const IS_MAC = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.userAgentData?.platform || navigator.platform || "");
const ALIGNS = [["left", "왼쪽 정렬"], ["center", "가운데 정렬"], ["right", "오른쪽 정렬"], ["justify", "양쪽 정렬"]];

const ToolButton = ({ icon, label, onClick, active = false, disabled = false, wide = false, dropdown = false, expanded, buttonRef }) => (
  <button ref={buttonRef} type="button" className={`tb-button${active ? " is-active" : ""}${wide ? " is-wide" : ""}`}
    onClick={onClick} disabled={disabled} title={label} aria-label={label}
    aria-pressed={expanded === undefined ? active : undefined} aria-haspopup={dropdown ? "dialog" : undefined} aria-expanded={expanded}
    onMouseDown={(event) => event.preventDefault()}>
    <Icon name={icon} size="18px" />{wide && <span>{label}</span>}{dropdown && <Icon name="chevron-down" size="12px" />}
  </button>
);
const Divider = () => <span className="tb-divider" aria-hidden="true" />;

// 바깥 클릭(문서 iframe 포함)·Esc·스크롤로 닫고, 화면 가장자리에서 잘리지 않게 띄운다.
export const ToolPopover = ({ anchor, label, className = "", onClose, children }) => {
  const ref = useRef(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const [position, setPosition] = useState({ top: 0, left: 0 });
  useLayoutEffect(() => {
    const rect = anchor.getBoundingClientRect(), panel = ref.current.getBoundingClientRect();
    setPosition({ top: Math.max(8, Math.min(rect.bottom + 8, window.innerHeight - panel.height - 8)), left: Math.max(8, Math.min(rect.left, window.innerWidth - panel.width - 8)) });
    ref.current.querySelector("button:not(:disabled), select, input")?.focus({ preventScroll: true });
  }, [anchor]);
  useEffect(() => {
    const close = (event) => {
      if (!ref.current?.contains(event.target) && !anchor.contains(event.target)) closeRef.current();
    };
    const scroll = (event) => { if (!ref.current?.contains(event.target)) closeRef.current(); };
    const escape = (event) => {
      if (event.key !== "Escape") return;
      event.preventDefault(); event.stopPropagation(); closeRef.current(); anchor.focus();
    };
    const docs = [document];
    const collect = (doc) => {
      for (const iframe of doc.querySelectorAll("iframe")) {
        try { if (iframe.contentDocument) { docs.push(iframe.contentDocument); collect(iframe.contentDocument); } } catch { /* 같은 출처 문서만 */ }
      }
    };
    collect(document);
    try {
      let parent = window.parent;
      while (parent !== window) {
        docs.push(parent.document);
        if (parent === parent.parent) break;
        parent = parent.parent;
      }
    } catch { /* 같은 출처의 탭 틀만 */ }
    docs.forEach((doc) => { doc.addEventListener("mousedown", close); doc.addEventListener("keydown", escape, true); doc.addEventListener("scroll", scroll, true); });
    const resize = () => closeRef.current();
    window.addEventListener("resize", resize);
    window.addEventListener("scroll", scroll, true);
    return () => {
      docs.forEach((doc) => { doc.removeEventListener("mousedown", close); doc.removeEventListener("keydown", escape, true); doc.removeEventListener("scroll", scroll, true); });
      window.removeEventListener("resize", resize);
      window.removeEventListener("scroll", scroll, true);
    };
  }, [anchor]);
  return createPortal(<div ref={ref} className={`popover tb-popover ${className}`} style={position} role="dialog" aria-label={label}
    onMouseDown={(event) => { if (!event.target.closest("input, select, label")) event.preventDefault(); }}
    onKeyDown={(event) => {
      if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); onClose(); anchor.focus(); }
      if (event.target.matches("input, select")) return;
      const buttons = [...ref.current.querySelectorAll("button:not(:disabled), select, input")];
      const index = buttons.indexOf(document.activeElement);
      if (["ArrowDown", "ArrowUp", "Home", "End", "Tab"].includes(event.key)) {
        event.preventDefault();
        const next = event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1 : (index + ((event.key === "ArrowUp" || event.shiftKey) ? -1 : 1) + buttons.length) % buttons.length;
        buttons[next]?.focus();
      }
    }}>{children}</div>, document.body);
};

// onDetail이 있으면 맨 아래에 한글처럼 '표 만들기…'(줄·칸·크기를 적는 상세 창)를 둔다
export const TablePicker = ({ onPick, onDetail, disabled }) => {
  const [hover, setHover] = useState({ rows: 0, cols: 0 });
  return <div className="table-picker">
    <div className="table-picker-grid">{Array.from({ length: 8 }, (_, row) => Array.from({ length: 10 }, (_, col) => (
      <button type="button" key={`${row}-${col}`} disabled={disabled} className={row < hover.rows && col < hover.cols ? "is-on" : ""}
        onMouseEnter={() => setHover({ rows: row + 1, cols: col + 1 })} onFocus={() => setHover({ rows: row + 1, cols: col + 1 })}
        onClick={() => onPick(row + 1, col + 1)} aria-label={`${row + 1}줄 ${col + 1}칸 표`} />
    )))}</div>
    <div className="table-picker-label">{disabled ? "새 표는 표 밖에서 넣어 주세요" : hover.rows ? `${hover.rows}줄 × ${hover.cols}칸` : "표 크기를 고르세요"}</div>
    {onDetail && <button type="button" className="tb-menu-item" disabled={disabled} onClick={onDetail}><Icon name="table-cells" size="18px" /><span>표 만들기…</span></button>}
  </div>;
};

const Toolbar = ({ editor, look, onSave, onFind, aiOpen, onToggleAi, aiBusy, aiConnected, onCommand, toolboxOpen = true, onToggleToolbox }) => {
  const [popover, setPopover] = useState(null);
  const alignButton = useRef(null), tableButton = useRef(null), moreButton = useRef(null);
  const close = () => setPopover(null);
  useEffect(close, [editor]);
  const toggle = (name) => setPopover((current) => current === name ? null : name);
  const run = (name, value) => {
    close();
    Promise.resolve(onCommand(name, value)).then(() => {
      if (!["table:props", "table:split", "insert:table", "insert:image", "insert:chart", "edit:replace", "print", "exportPdf", "view:legacyHwpx", "format:charShape", "format:paraShape", "table:border-each", "edit:fillFields"].includes(name)) return editor?.focus();
    }).catch(() => {});
  };
  const apply = async (event, name, value) => {
    const control = event.currentTarget;
    await onCommand(name, value);
    if (control.isConnected) control.focus({ preventScroll: true });
  };
  const ready = !!editor && !!look;
  const state = look || {};
  const common = editor?.engine === "rhwp" ? COMMON_FONTS.filter((font) => !NOT_IN_RHWP.has(font)) : COMMON_FONTS;
  const fonts = [...new Set([state.font, ...(state.docFonts || []), ...common].filter(Boolean))];
  const sizes = [...new Set([...SIZES, state.size || 10])].sort((a, b) => a - b);
  const styles = editor?.engine === "rhwp" ? state.styles || [] : editor?.header.styles().filter((style) => style.type === "PARA" && (!style.hidden || style.id === state.style)) || [];
  const align = ALIGNS.find(([key]) => key.toUpperCase() === state.align)?.[0] || "justify";
  const item = (icon, label, command, options = {}) => <button key={command} type="button" className="tb-menu-item" disabled={options.disabled}
    aria-pressed={options.active} onClick={() => run(command, options.value)}><Icon name={icon} size="18px" /><span>{label}</span>{options.active && <Icon name="check" size="16px" />}</button>;
  const rhwp = editor?.engine === "rhwp";
  // 주 막대의 고르기 상자: 고르면 문서로 초점을 돌려 바로 이어 쓴다 (더보기 안의 상자는 초점을 남겨 여러 번 바꾼다)
  const pick = (name, value) => Promise.resolve(onCommand(name, value)).then(() => editor?.focus()).catch(() => {});
  return <div className="toolbar" role="toolbar" aria-label="문서 도구">
    <div className="tb-tools">
      <div className="tb-group">
        <ToolButton icon="arrow-down-tray" label="저장 (Ctrl+S)" onClick={onSave} disabled={!ready} />
        <ToolButton icon="arrow-uturn-left" label="실행 취소 (Ctrl+Z)" onClick={() => onCommand("edit:undo")} disabled={!ready || !state.canUndo} />
        <ToolButton icon="arrow-uturn-right" label="다시 실행 (Ctrl+Y)" onClick={() => onCommand("edit:redo")} disabled={!ready || state.canRedo === false} />
      </div>
      <Divider />
      {/* 한글·Word처럼 스타일·글꼴·크기를 주 막대 앞에 둔다. 창이 좁으면 뒤(목록)부터 접혀 더보기에만 남는다 (app.css) */}
      <div className="tb-group tb-selects">
        <select className="tb-select tb-fold-style" aria-label="문단 스타일" title={rhwp ? "문단 스타일 (Ctrl+1~9)" : "문단 스타일"} value={state.style ?? 0} disabled={!ready}
          onChange={(event) => pick("style", Number(event.target.value))}>{styles.map((style) => <option key={style.id} value={style.id}>{style.name}</option>)}</select>
        <select className="tb-select tb-fold-font" aria-label="글꼴" title="글꼴" value={state.font || ""} disabled={!ready}
          onChange={(event) => pick("font", event.target.value)}>{!state.font && <option value="">문서 글꼴</option>}{fonts.map((font) => <option key={font} value={font}>{font}</option>)}</select>
        <select className="tb-select tb-select-size tb-fold-size" aria-label="글자 크기 (pt)" title="글자 크기 (Ctrl+] · Ctrl+[)" value={state.size || 10} disabled={!ready}
          onChange={(event) => pick("size", Number(event.target.value))}>{sizes.map((size) => <option key={size} value={size}>{size}</option>)}</select>
      </div>
      <Divider />
      <div className="tb-group">
        <ToolButton icon="bold" label="굵게 (Ctrl+B)" active={state.bold} onClick={() => onCommand("format:bold")} disabled={!ready} />
        <ToolButton icon="italic" label="기울임 (Ctrl+I)" active={state.italic} onClick={() => onCommand("format:italic")} disabled={!ready} />
        <ToolButton icon="underline" label="밑줄 (Ctrl+U)" active={state.underline} onClick={() => onCommand("format:underline")} disabled={!ready} />
        <span className="tb-fold-strike"><ToolButton icon="strikethrough" label="취소선" active={state.strike} onClick={() => onCommand("format:strike")} disabled={!ready} /></span>
        <label className="tb-color" title="글자 색">
          <Icon name="text-color" size="18px" /><span className="tb-color-bar" style={{ background: state.color || "#000000" }} />
          <input type="color" value={state.color || "#000000"} disabled={!ready} onChange={(event) => onCommand("color", event.target.value)} aria-label="글자 색" />
        </label>
        <ToolButton icon="highlighter" label="형광펜" active={state.highlight} onClick={() => onCommand("format:highlight")} disabled={!ready} />
      </div>
      <Divider />
      {/* 한글의 서식 도구 상자처럼 정렬 넷을 바로 보이고, 창이 좁으면 정렬▾ 하나로 접는다 (app.css) */}
      <div className="tb-group tb-align-buttons" role="group" aria-label="정렬">
        {ALIGNS.map(([key, label]) => <ToolButton key={key} icon={`align-${key}`} label={label} active={ready && key === align} onClick={() => onCommand(`align:${key}`)} disabled={!ready} />)}
      </div>
      <span className="tb-align-compact"><ToolButton buttonRef={alignButton} icon={`align-${align}`} label="정렬" dropdown expanded={popover === "align"} onClick={() => toggle("align")} disabled={!ready} /></span>
      <select className="tb-select tb-select-spacing tb-fold-spacing" aria-label="줄 간격 (%)" title="줄 간격" value={state.lineSpacing ?? 160} disabled={!ready}
        onChange={(event) => pick("lineSpacing", Number(event.target.value))}>{[...new Set([...LINE_SPACINGS, state.lineSpacing ?? 160])].sort((a, b) => a - b).map((value) => <option key={value} value={value}>{value}%</option>)}</select>
      <div className="tb-group tb-fold-list">
        <ToolButton icon="list-bullet" label="글머리표 목록" active={state.list === "bullet"} onClick={() => onCommand("list:bullet")} disabled={!ready} />
        <ToolButton icon="numbered-list" label="번호 목록" active={state.list === "number"} onClick={() => onCommand("list:number")} disabled={!ready} />
      </div>
      <Divider />
      <div className="tb-group">
        <ToolButton buttonRef={tableButton} icon="table-cells" label="표" dropdown active={state.inTable} expanded={popover === "table"} onClick={() => toggle("table")} disabled={!ready} />
        <ToolButton icon="photo" label="그림" onClick={() => onCommand("insert:image")} disabled={!ready} />
        <ToolButton buttonRef={moreButton} icon="ellipsis-horizontal" label="더보기" wide expanded={popover === "more"} dropdown onClick={() => toggle("more")} disabled={!ready} />
      </div>
    </div>
    <div className="tb-group tb-actions">
      <ToolButton icon="magnifying-glass" label="찾기 (Ctrl+F)" onClick={onFind} disabled={!ready} />
      <button type="button" className={`tb-ai${aiOpen ? " is-open" : ""}${aiBusy ? " is-busy" : ""}${aiConnected ? " is-connected" : ""}`}
        data-state={aiBusy ? "busy" : aiConnected ? "connected" : "disconnected"} aria-label="AI 활동" aria-expanded={aiOpen}
        onClick={onToggleAi} title={aiBusy ? "AI가 문서를 편집하고 있어요" : aiConnected ? "AI 연결됨 · 활동 기록 열기" : "AI 연결하기"} onMouseDown={(event) => event.preventDefault()}>
        <Icon name="sparkles" size="18px" /><span>{aiBusy ? "AI 작업 중" : aiConnected ? "AI 연결됨" : "AI 연결"}</span>
        <span className="tb-ai-dot" aria-hidden="true" />
      </button>
      {onToggleToolbox && <ToolButton icon={toolboxOpen ? "chevron-up" : "chevron-down"} label={`기본 도구 상자 ${toolboxOpen ? "접기" : "펴기"}${IS_MAC ? "" : " (Ctrl+F1)"}`} expanded={toolboxOpen} onClick={onToggleToolbox} />}
    </div>
    {popover === "align" && <ToolPopover anchor={alignButton.current} label="정렬" onClose={close} className="tb-align-menu">
      {ALIGNS.map(([key, label]) => item(`align-${key}`, label, `align:${key}`, { active: key === align }))}
    </ToolPopover>}
    {popover === "table" && <ToolPopover anchor={tableButton.current} label="표 도구" onClose={close} className="tb-table-menu">
      <TablePicker disabled={state.inTable && editor.engine === "rhwp"} onPick={(rows, cols) => run("insert:table", { rows, cols })}
        onDetail={rhwp ? () => run("insert:table") : undefined} />
      {state.inTable && <><hr />
        {item("row-above", "위에 줄 넣기", "table:rowBefore")}{item("row-below", "아래에 줄 넣기", "table:rowAfter")}
        {item("col-left", "왼쪽에 칸 넣기", "table:colBefore")}{item("col-right", "오른쪽에 칸 넣기", "table:colAfter")}
        {item("row-delete", "줄 지우기", "table:deleteRow")}{item("col-delete", "칸 지우기", "table:deleteCol")}
        <hr />{item("cells-merge", "셀 합치기", "table:merge", { disabled: !state.cellBlock })}
        {item("cells-split", "셀 나누기", "table:split", { disabled: !state.merged })}
        {item("cog-6-tooth", "표/셀 속성…", "table:props")}{item("table-cells", "셀 테두리/배경…", "table:border-each")}{item("trash", "표 지우기", "table:delete")}
        <hr /><label className="tb-field">칸 안 여백<select aria-label="칸 안 여백" defaultValue="" onChange={(event) => run(`table:padding:${event.target.value}`)}>
          <option value="" disabled>여백 고르기</option><option value="normal">기본</option><option value="roomy">넉넉하게</option><option value="wide">아주 넉넉하게</option>
        </select></label>
      </>}
    </ToolPopover>}
    {popover === "more" && <ToolPopover anchor={moreButton.current} label="더보기" onClose={close} className="tb-more-menu">
      <div className="tb-popover-heading">글자와 문단</div>
      <label className="tb-field">문단 스타일<select aria-label="문단 스타일" value={state.style ?? 0} onChange={(event) => apply(event, "style", Number(event.target.value))}>{styles.map((style) => <option key={style.id} value={style.id}>{style.name}</option>)}</select></label>
      <label className="tb-field">글꼴<select aria-label="글꼴" value={state.font || ""} onChange={(event) => apply(event, "font", event.target.value)}>{!state.font && <option value="">문서 글꼴</option>}{fonts.map((font) => <option key={font} value={font}>{font}</option>)}</select></label>
      <div className="tb-field-pair">
        <label className="tb-field">크기<select aria-label="글자 크기 (pt)" value={state.size || 10} onChange={(event) => apply(event, "size", Number(event.target.value))}>{sizes.map((size) => <option key={size} value={size}>{size}pt</option>)}</select></label>
        <label className="tb-field">줄 간격<select aria-label="줄 간격 (%)" value={state.lineSpacing ?? 160} onChange={(event) => apply(event, "lineSpacing", Number(event.target.value))}>{[...new Set([...LINE_SPACINGS, state.lineSpacing ?? 160])].sort((a, b) => a - b).map((value) => <option key={value} value={value}>{value}%</option>)}</select></label>
      </div>
      <div className="tb-menu-grid">
        {item("plus", "글자 크게", "format:grow")}{item("minus", "글자 작게", "format:shrink")}
        {item("cog-6-tooth", "글자 모양…", "format:charShape")}{item("cog-6-tooth", "문단 모양…", "format:paraShape")}
      </div>
      <div className="tb-more-formats">
        <ToolButton icon="strikethrough" label="취소선" active={state.strike} onClick={(event) => apply(event, "format:strike")} />
        <ToolButton icon="superscript" label="위 첨자" active={state.supscript} onClick={(event) => apply(event, "format:superscript")} />
        <ToolButton icon="subscript" label="아래 첨자" active={state.subscript} onClick={(event) => apply(event, "format:subscript")} />
        <ToolButton icon="list-bullet" label="글머리표 목록" active={state.list === "bullet"} onClick={(event) => apply(event, "list:bullet")} />
        <ToolButton icon="numbered-list" label="번호 목록" active={state.list === "number"} onClick={(event) => apply(event, "list:number")} />
        <ToolButton icon="outdent" label="내어쓰기" onClick={(event) => apply(event, "format:outdent")} />
        <ToolButton icon="indent" label="들여쓰기" onClick={(event) => apply(event, "format:indent")} />
      </div>
      <hr /><div className="tb-popover-heading">넣기</div>
      <div className="tb-menu-grid">
        {item("table-cells", "표…", "insert:table")}{item("photo", "그림…", "insert:image")}{item("chart-bar", "그래프…", "insert:chart")}
        {item("page-break", "쪽 나누기", "insert:pageBreak")}{item("arrow-uturn-left", "줄 바꿈", "insert:lineBreak")}
      </div>
      <hr /><div className="tb-popover-heading">문서</div>
      <div className="tb-menu-grid">
        {item("printer", "인쇄…", "print")}{item("document-arrow-down", "PDF 내보내기…", "exportPdf")}
        {item("pencil-square", "누름틀 채우기…", "edit:fillFields")}
      </div>
      {editor.format === "hwpx" && item("arrows-right-left", "편집기 바꾸기", "view:legacyHwpx")}
      <hr />{item("magnifying-glass", "찾아 바꾸기…", "edit:replace")}
    </ToolPopover>}
  </div>;
};

export default Toolbar;
