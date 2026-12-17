// XML 1.0 Char: https://www.w3.org/TR/REC-xml/#charsets
import { markdownInline, markdownToBlocks } from "./markdown.js";

// The Unicode flag treats a valid surrogate pair as one supplementary character.
// Unpaired surrogates must be rejected before TextEncoder replaces them with U+FFFD.
const invalidCharacter = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uD800-\uDFFF\uFFFE\uFFFF]/u;

/** Validate incoming text only. Untouched source XML retains its original bytes. */
export const assertXmlTextInput = (value, ErrorType = TypeError) => {
  const pending = [value], seen = new WeakSet();
  while (pending.length) {
    const item = pending.pop();
    if (typeof item === "string") {
      const match = invalidCharacter.exec(item);
      if (match) {
        const code = match[0].codePointAt(0).toString(16).toUpperCase().padStart(4, "0");
        throw new ErrorType(`문서에 넣을 글에 XML로 저장할 수 없는 문자(U+${code})가 있어요. 해당 문자를 바꿔 다시 시도해 주세요.`);
      }
    } else if (item && typeof item === "object" && !ArrayBuffer.isView(item) && !(item instanceof ArrayBuffer) && !seen.has(item)) {
      seen.add(item);
      for (const child of Object.values(item)) pending.push(child);
    }
  }
};

/** Check the actual output: Markdown may decode ASCII entities into controls. */
export const assertXmlMarkdownInput = (markdown, ErrorType, options) => assertXmlTextInput(markdownToBlocks(markdown, options), ErrorType);

/** Binary data and the file locator do not become document XML. */
export const assertXmlCommandInput = (command, args, ErrorType) => {
  const value = args && typeof args === "object" ? { ...args, path: undefined, ...(command === "insert_image" ? { data: undefined } : {}) } : args;
  assertXmlTextInput(value, ErrorType);
  // Only these inputs use Markdown. Cell updates, inserted rows, replacements
  // and field values are plain text, where an entity spelling stays literal.
  if (command === "set_paragraph_text") assertXmlTextInput(markdownInline(args?.text ?? ""), ErrorType);
  else if (command === "insert_content") assertXmlMarkdownInput(args?.markdown, ErrorType, { plain: !!args?.plain });
  else if (command === "insert_table" && Array.isArray(args?.rows)) {
    for (const row of args.rows) if (Array.isArray(row)) for (const cell of row) {
      assertXmlTextInput(markdownInline(String(cell ?? "")), ErrorType);
    }
  }
};
