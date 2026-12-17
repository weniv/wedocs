// 스킬 창(AI 패널 → 스킬 고르기)의 실제 일: 켜고 끄기, 가져오기, 지우기, 고쳐 쓰기, 스킬로 AI 터미널 열기.
// 스킬을 읽고 쓰는 규칙은 common/skills.cjs에 있고 MCP 서버와 함께 쓴다. 여기서는 사용자에게 묻고 결과를 화면에 알린다.
const fs = require("node:fs");
const path = require("node:path");
const { SKILL_STATES, createSkills, readSkillSource, writeSkill } = require("../common/skills.cjs");

/** 화면에 보낼 것만 (본문과 폴더 자리는 보내지 않는다) */
const view = ({ id, title, description, group, example, source, overrides, state, files, error }) => ({ id, title, description, group, example, source, overrides: !!overrides, state, fileCount: files.length, error: error || null });

/** 터미널에 넘기는 첫 부탁. 셸을 지나므로 스킬 글에서 온 제목·설명은 넣지 않고 id(글자·숫자·-_)만 쓴다 */
const skillPrompt = (id) => `wedocs 도구 use_skill로 ${id} 스킬을 읽고, get_open_documents로 지금 wedocs에서 보는 문서를 확인한 다음, 그 스킬로 무엇을 쓰거나 고칠지 짧게 물어봐 줘.`;

/**
 * @param {{ dialog, shell, settings, userDataDir: string, getWindow: () => any, changed: (skills: object[]) => void,
 *   showError: (win, message: string, detail?: string) => Promise<void>, openAi: { claude: (prompt: string) => Promise<void>, codex: (prompt: string) => Promise<void> } }} deps
 */
const createSkillsMain = ({ dialog, shell, settings, userDataDir, getWindow, changed, showError, openAi }) => {
  const skills = createSkills({ userDataDir });
  const list = () => skills.list().map(view);
  const refresh = () => {
    const items = list();
    changed(items);
    return items;
  };
  const known = (id) => skills.list().find((skill) => skill.id === id);
  const ask = (options) => dialog.showMessageBox(getWindow(), { type: "question", noLink: true, ...options });
  const dropFolder = async (dir) => {
    // 휴지통으로 보내 되살릴 수 있게 한다
    if (fs.existsSync(dir)) await shell.trashItem(dir);
  };
  const openFolder = async () => {
    fs.mkdirSync(skills.userDir, { recursive: true });
    await shell.openPath(skills.userDir);
  };

  return {
    list,
    setState: (id, state) => {
      if (!SKILL_STATES.includes(state) || !known(id)) return list();
      const saved = settings.get("skills");
      settings.set("skills", { ...(saved && typeof saved === "object" && !Array.isArray(saved) ? saved : {}), [id]: state });
      return refresh();
    },
    /** kind: "file"(.md·.zip·.skill) 또는 "folder" */
    importFrom: async (kind) => {
      const folder = kind === "folder";
      const { canceled, filePaths } = await dialog.showOpenDialog(getWindow(), folder
        ? { title: "스킬 폴더 가져오기", buttonLabel: "가져오기", properties: ["openDirectory"] }
        : { title: "스킬 가져오기", buttonLabel: "가져오기", properties: ["openFile"], filters: [{ name: "스킬 (.skill·.zip·.md)", extensions: ["skill", "zip", "md"] }] });
      if (canceled || !filePaths?.length) return null;
      try {
        const found = readSkillSource(filePaths[0]);
        const mine = new Set(skills.list().filter((skill) => skill.source === "user").map((skill) => skill.id));
        const repeated = found.filter((skill) => mine.has(skill.id));
        const { response } = await ask({
          message: found.length === 1 ? `'${found[0].title}' 스킬을 가져올까요?` : `스킬 ${found.length}개를 가져올까요?`,
          detail: `${found.slice(0, 8).map((skill) => `${skill.title}\n${skill.description.slice(0, 160)}`).join("\n\n")}${found.length > 8 ? `\n\n… 외 ${found.length - 8}개` : ""}\n\n` +
            "연결된 AI가 이 스킬의 글을 읽고 따라요. 믿을 수 있는 곳에서 받은 스킬만 가져와 주세요. 스킬에 든 프로그램은 wedocs가 실행하지 않아요." +
            (repeated.length ? `\n\n이미 있는 스킬은 바꿔요 (앞의 것은 휴지통으로 가요): ${repeated.map((skill) => skill.title).join(", ")}` : ""),
          buttons: ["가져오기", "취소"], defaultId: 0, cancelId: 1,
        });
        if (response !== 0) return null;
        fs.mkdirSync(skills.userDir, { recursive: true });
        for (const skill of found) {
          await dropFolder(path.join(skills.userDir, skill.id));
          writeSkill(skills.userDir, skill);
        }
        return refresh();
      } catch (error) {
        await showError(getWindow(), "스킬을 가져오지 못했어요.", error.message);
        return refresh();
      }
    },
    /** 내 스킬만 지운다. 기본 스킬을 고쳐 쓰던 것이면 원래 기본 스킬이 다시 보인다 */
    remove: async (id) => {
      const skill = known(id);
      if (skill?.source !== "user") return null;
      const { response } = await ask({
        message: `'${skill.title}' 스킬을 지울까요?`,
        detail: skill.overrides ? "휴지통으로 보내고 원래 기본 스킬로 되돌려요." : "휴지통으로 보내요.",
        buttons: ["지우기", "취소"], defaultId: 1, cancelId: 1,
      });
      if (response !== 0) return null;
      try { await dropFolder(skill.dir); } catch (error) { await showError(getWindow(), "스킬을 지우지 못했어요.", error.message); }
      return refresh();
    },
    /** 우리 기관에 맞게 고쳐 쓰기: 기본 스킬은 내 스킬로 복사한 뒤 SKILL.md를 연다 */
    edit: async (id) => {
      const skill = known(id);
      if (!skill) return null;
      try {
        let { dir } = skill;
        if (skill.source === "builtin") {
          fs.mkdirSync(skills.userDir, { recursive: true });
          dir = writeSkill(skills.userDir, { id, title: skill.title, files: new Map([["SKILL.md", fs.readFileSync(path.join(skill.dir, "SKILL.md"))]]) });
        }
        const file = path.join(dir, "SKILL.md");
        // .md를 여는 프로그램이 없는 PC에서는 파일 자리를 보여 준다
        if (!fs.existsSync(file) || (await shell.openPath(file))) shell.showItemInFolder(file);
      } catch (error) {
        await showError(getWindow(), "스킬을 열지 못했어요.", error.message);
      }
      return refresh();
    },
    openFolder,
    /** 새 터미널에 AI를 띄워 이 스킬로 시작한다 */
    start: async (id, client) => {
      const skill = skills.list().find((item) => item.id === id && !item.error);
      if (!skill || skill.state === "off" || !Object.hasOwn(openAi, client)) return;
      await openAi[client](skillPrompt(skill.id));
    },
  };
};

module.exports = { createSkillsMain, skillPrompt };
