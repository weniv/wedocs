// 앱 설정(최근 파일, 창 크기, AI가 볼 폴더)을 사용자 데이터 폴더의 settings.json에 둔다.
const fs = require("node:fs");
const path = require("node:path");
const { isAbsoluteFilePath: validPath } = require("../common/pathAccess.cjs");

const MAX_RECENT = 10;
const PATH_LISTS = new Set(["recentFiles", "openFiles", "aiFolders"]);
const pathList = (value) => Array.isArray(value) ? value.filter(validPath) : [];
const DEFAULTS = {
  recentFiles: [],
  windowBounds: null,
  // 마지막 창에 열려 있던 파일 (다음에 켤 때 탭으로 다시 연다)
  openFiles: [],
  // AI 연결(MCP)이 볼 수 있는 문서 폴더 (메뉴 AI → AI가 볼 문서 폴더…). MCP 서버도 이 파일을 읽는다
  aiFolders: [],
  // 스킬마다 쓰는 법: { 이름: "auto" | "manual" | "off" } (없으면 auto). MCP 서버도 이 값을 읽는다 (common/skills.cjs)
  skills: {},
  // 화면 배율 (%)
  zoom: 100,
  // 화면에만 보이는 쪽 여백 안내선
  showMarginGuides: true,
  // 처음 켤 때 사용 안내를 열었는지
  guideShown: false,
};

const createSettings = (dir) => {
  const file = path.join(dir, "settings.json");
  let data = { ...DEFAULTS };
  try {
    const saved = JSON.parse(fs.readFileSync(file, "utf8"));
    if (saved && typeof saved === "object" && !Array.isArray(saved)) data = { ...DEFAULTS, ...saved };
  } catch {
    // 처음 실행했거나 파일이 깨졌으면 기본값으로 시작한다
  }
  // MCP 서버와 앱이 같은 허락 목록을 사용한다. 오래된/깨진 설정의 객체·문자열을
  // 경로 배열로 다루거나 상대 경로를 현재 실행 폴더의 허락으로 해석하지 않는다.
  for (const key of PATH_LISTS) data[key] = pathList(data[key]);
  if (typeof data.showMarginGuides !== "boolean") data.showMarginGuides = true;

  const persist = () => {
    try {
      fs.mkdirSync(dir, { recursive: true });
      // 다 쓴 뒤 바꿔 넣는다 (쓰다가 꺼져도 설정이 깨지지 않게)
      fs.writeFileSync(`${file}.tmp`, JSON.stringify(data, null, 2));
      fs.renameSync(`${file}.tmp`, file);
    } catch (error) {
      console.error("[wedocs] 설정을 저장하지 못했어요.", error);
    }
  };
  const same = (a, b) => (process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b);

  return {
    get: (key) => data[key],
    set: (key, value) => {
      data[key] = PATH_LISTS.has(key) ? pathList(value) : value;
      persist();
    },
    addRecent: (filePath) => {
      if (!validPath(filePath)) return;
      data.recentFiles = [filePath, ...data.recentFiles.filter((item) => !same(item, filePath))].slice(0, MAX_RECENT);
      persist();
    },
    removeRecent: (filePath) => {
      if (!validPath(filePath)) return;
      data.recentFiles = data.recentFiles.filter((item) => !same(item, filePath));
      persist();
    },
    clearRecent: () => {
      data.recentFiles = [];
      persist();
    },
  };
};

module.exports = { createSettings };
