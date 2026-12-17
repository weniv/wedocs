// 스킬: 문서 종류마다 쓰는 법을 적은 글. 연결된 AI 앱이 읽고 따른다 (common/skills.cjs, MCP의 use_skill).
// SkillList는 AI 패널 안의 짧은 목록(골라서 바로 시작), SkillsDialog는 켜고 끄기·가져오기 창이다.
import { useEffect, useRef, useState } from "react";
import Icon from "./Icon.jsx";

const STATES = [
  ["auto", "스스로", "AI가 알맞은 때에 스스로 써요"],
  ["manual", "부를 때만", "부탁할 때 스킬 이름을 부르거나 / 메뉴에서 고를 때만 써요"],
  ["off", "끔", "AI가 쓸 수 없어요"],
];

/** AI 앱에 붙여 넣을 부탁 글 */
export const requestText = (skill) => `wedocs의 '${skill.title}' 스킬로 해 줘. ${skill.example || "지금 보는 문서를 이 스킬에 맞게 고쳐 줘."}`;

/**
 * @param {{ skills: object[], onStart: (id, client) => void, onCopy: (text) => void, onManage: () => void }} props
 */
export const SkillList = ({ skills, onStart, onCopy, onManage }) => {
  const [open, setOpen] = useState(null);
  const enabled = skills.filter((skill) => skill.state !== "off");
  return (
    <section className="ai-skills">
      <div className="ai-skills-head">
        <h3>스킬 <span>{enabled.length}개 켜짐</span></h3>
        <button type="button" className="link-button" onClick={onManage}>켜고 끄기</button>
      </div>
      {enabled.length === 0 && <p className="ai-empty">켜 둔 스킬이 없어요. 스킬을 켜면 AI가 공문이나 보고서를 정해진 틀에 맞춰 써요.</p>}
      <ul>
        {enabled.map((skill) => {
          const shown = open === skill.id;
          return (
            <li key={skill.id} className={shown ? "is-open" : ""}>
              <button type="button" className="ai-skill-name" aria-expanded={shown} onClick={() => setOpen(shown ? null : skill.id)}>
                <span>{skill.title}</span>
                {skill.state === "manual" && <em>부를 때만</em>}
                <Icon name={shown ? "chevron-up" : "chevron-down"} size="14px" />
              </button>
              {shown && (
                <div className="ai-skill-detail">
                  <p>{skill.description}</p>
                  {skill.example && <p className="ai-skill-example">“{skill.example}”</p>}
                  <div className="ai-skill-buttons">
                    <button type="button" className="button small" onClick={() => onStart(skill.id, "claude")} title="새 터미널 창에 Claude Code를 열고 이 스킬로 시작해요">Claude Code로 시작</button>
                    <button type="button" className="button small" onClick={() => onStart(skill.id, "codex")} title="새 터미널 창에 Codex를 열고 이 스킬로 시작해요">Codex로 시작</button>
                    <button type="button" className="button small" onClick={() => onCopy(requestText(skill))} title="Claude Desktop·ChatGPT Desktop의 대화창에 붙여 넣어요">
                      <Icon name="document-duplicate" size="14px" />부탁 글 복사
                    </button>
                  </div>
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
};

/**
 * @param {{ skills: object[], onState: (id, state) => void, onImport: (kind) => void, onEdit: (id) => void, onRemove: (id) => void, onOpenFolder: () => void, onClose: () => void }} props
 */
export const SkillsDialog = ({ skills, onState, onImport, onEdit, onRemove, onOpenFolder, onClose }) => {
  const ref = useRef(null);
  useEffect(() => { ref.current?.focus(); }, []);
  const groups = [...new Set(skills.map((skill) => skill.group || "그 밖"))];
  return (
    <div className="sd-overlay" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <div ref={ref} tabIndex={-1} className="sd-dialog sk-dialog" role="dialog" aria-modal="true" aria-label="스킬"
        onKeyDown={(event) => { if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); onClose(); } }}>
        <div className="sd-title">스킬</div>
        <div className="sk-body">
          <p className="sd-note">스킬은 공문이나 보고서를 쓰는 법을 적은 글이에요. 연결된 AI가 읽고 그 틀에 맞춰 써요. 켜고 끈 것은 다음 부탁부터 들어요. AI 앱의 / 메뉴는 새 대화에서 바뀌어요.</p>
          {groups.map((group) => (
            <section key={group}>
              <h3>{group}</h3>
              <ul>
                {skills.filter((skill) => (skill.group || "그 밖") === group).map((skill) => (
                  <li key={skill.id} className={skill.state === "off" ? "is-off" : ""}>
                    <div className="sk-text">
                      <strong>{skill.title}</strong>
                      {skill.overrides && <em>기본 스킬 대신 써요</em>}
                      <p>{skill.error ? `읽지 못했어요. ${skill.error}` : skill.description}</p>
                      <div className="sk-links">
                        <button type="button" className="link-button" onClick={() => onEdit(skill.id)} title={skill.source === "builtin" ? "내 스킬로 복사한 뒤 열어요. 기본 스킬은 그대로 있어요" : "SKILL.md를 열어요"}>{skill.source === "builtin" ? "우리 기관에 맞게 고치기" : "고치기"}</button>
                        {skill.source === "user" && <button type="button" className="link-button" onClick={() => onRemove(skill.id)}>{skill.overrides ? "기본으로 되돌리기" : "지우기"}</button>}
                      </div>
                    </div>
                    {!skill.error && (
                      <div className="sk-states" role="radiogroup" aria-label={`${skill.title} 쓰는 법`}>
                        {STATES.map(([state, label, title]) => (
                          <button key={state} type="button" role="radio" aria-checked={skill.state === state} title={title} onClick={() => onState(skill.id, state)}>{label}</button>
                        ))}
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
        <div className="sd-actions sk-actions">
          <button type="button" className="sd-button" onClick={() => onImport("file")} title=".skill·.zip·.md 파일">파일에서 가져오기…</button>
          <button type="button" className="sd-button" onClick={() => onImport("folder")}>폴더에서 가져오기…</button>
          <button type="button" className="link-button" onClick={onOpenFolder}>내 스킬 폴더 열기</button>
          <span />
          <button type="button" className="sd-button is-primary" onClick={onClose}>닫기</button>
        </div>
      </div>
    </div>
  );
};
