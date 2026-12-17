// 찾기·바꾸기 막대 (Ctrl+F, Ctrl+H)
import { useEffect, useRef, useState } from "react";
import Icon from "./Icon.jsx";

const FindBar = ({ editor, replace: showReplace, onClose }) => {
  const [query, setQuery] = useState("");
  const [replacement, setReplacement] = useState("");
  const [result, setResult] = useState({ count: 0, index: 0 });
  const [replaceOpen, setReplaceOpen] = useState(showReplace);
  const input = useRef(null);

  useEffect(() => {
    input.current?.focus();
    input.current?.select();
  }, []);
  useEffect(() => setReplaceOpen((open) => open || showReplace), [showReplace]);
  useEffect(() => () => editor?.find(""), [editor]);

  const search = (text, index = 0) => setResult(editor.find(text, index));
  const move = (step) => {
    if (!result.count) return;
    search(query, (result.index + step + result.count) % result.count);
  };

  return (
    <div className="findbar" role="search">
      <div className="findbar-row">
        <Icon name="magnifying-glass" size="16px" />
        <input
          ref={input}
          value={query}
          placeholder="찾을 글"
          onChange={(event) => {
            setQuery(event.target.value);
            search(event.target.value);
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter") move(event.shiftKey ? -1 : 1);
            if (event.key === "Escape") onClose();
          }}
        />
        <span className="findbar-count">{query ? (result.count ? `${result.index + 1}/${result.count}` : "없음") : ""}</span>
        <button type="button" className="icon-button" onClick={() => move(-1)} disabled={!result.count} title="이전 (Shift+Enter)" aria-label="이전">
          <Icon name="chevron-up" size="16px" />
        </button>
        <button type="button" className="icon-button" onClick={() => move(1)} disabled={!result.count} title="다음 (Enter)" aria-label="다음">
          <Icon name="chevron-down" size="16px" />
        </button>
        <button type="button" className="link-button" onClick={() => setReplaceOpen((open) => !open)}>
          바꾸기
        </button>
        <button type="button" className="icon-button" onClick={onClose} title="닫기 (Esc)" aria-label="닫기">
          <Icon name="x-mark" size="16px" />
        </button>
      </div>
      {replaceOpen && (
        <div className="findbar-row">
          <Icon name="arrows-right-left" size="16px" />
          <input
            value={replacement}
            placeholder="바꿀 글"
            onChange={(event) => setReplacement(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape") onClose();
            }}
          />
          <button
            type="button"
            className="button small"
            disabled={!result.count}
            onClick={() => {
              editor.replaceCurrent(replacement);
              search(query, result.index);
            }}
          >
            바꾸기
          </button>
          <button
            type="button"
            className="button small"
            disabled={!result.count}
            onClick={() => {
              editor.replaceAll(replacement);
              search(query);
            }}
          >
            모두 바꾸기
          </button>
        </div>
      )}
    </div>
  );
};

export default FindBar;
