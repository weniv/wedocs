// 시작 화면: 새 문서, 열기, 최근 문서. 파일을 끌어다 놓아도 연다.
import Icon from "./Icon.jsx";

const fileName = (filePath) => filePath.split(/[\\/]/).pop();
const folderOf = (filePath) => filePath.split(/[\\/]/).slice(0, -1).join("\\");
// 최근 문서는 경로(데스크톱) 또는 { path, name, folder }(웹: web/client/doc/bridge.js)
const recentOf = (entry) => (typeof entry === "string" ? { path: entry, name: fileName(entry), folder: folderOf(entry) } : entry);
const web = !!window.kodocs?.web;

const StartScreen = ({ recentFiles, onNew, onOpen, onOpenPath, aiConnected, onAi }) => (
  <main className="start">
    <div className="start-card">
      <h1 className="start-title">wedocs</h1>
      <p className="start-lead">
        {web
          ? "브라우저에서 HWPX·Word(DOCX) 문서를 열고 고쳐요. 문서는 서버로 보내지 않고 이 브라우저에서만 다뤄요."
          : "HWPX·Word(DOCX) 문서를 열고 고쳐요. Claude·Claude Code·ChatGPT에 연결하면 AI가 문서를 고치는 모습을 이 화면에서 바로 볼 수 있어요."}
      </p>
      <div className="start-actions">
        <button type="button" className="button primary large" onClick={() => onNew("hwpx")}>
          <Icon name="document-plus" />새 문서
        </button>
        <button type="button" className="button large" onClick={() => onNew("docx")}>
          <Icon name="document-plus" />새 Word 문서
        </button>
        <button type="button" className="button large" onClick={onOpen}>
          <Icon name="folder-open" />
          문서 열기
        </button>
        <button type="button" className="button large" onClick={onAi}>
          <Icon name="sparkles" />
          {aiConnected ? "AI 연결 상태" : "AI 연결하기"}
        </button>
      </div>
      <p className="start-drop">HWPX 파일을 이 창에 끌어다 놓아도 열려요. 옛 HWP 파일은 한글에서 HWPX로 저장한 뒤 열어 주세요.</p>
      {recentFiles?.length > 0 && (
        <section className="start-recent">
          <h2>최근 문서</h2>
          <ul>
            {recentFiles.map(recentOf).map((recent) => (
              <li key={recent.path}>
                <button type="button" onClick={() => onOpenPath(recent.path)} title={web ? recent.name : recent.path}>
                  <Icon name="document-text" size="1.1em" />
                  <span className="recent-name">{recent.name}</span>
                  <span className="recent-folder">{recent.folder}</span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  </main>
);

export default StartScreen;
