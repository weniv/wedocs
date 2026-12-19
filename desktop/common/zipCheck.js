// 열기 단계의 문서 속 확인: PK로 시작하는 아무 zip이나 DOCX·HWPX로 열어 빈 오류 화면이 뜨던 것을 막는다.
import { unzipSync } from "fflate";
import { unzipLimits } from "./zipLimits.js";

/** 문서 zip이 맞는지 본다. 맞으면 null, 아니면 사용자에게 보일 이유(해요체). 필요한 항목만 풀고 크기 한도도 본다. */
export const documentZipProblem = (bytes, format, label = format.toUpperCase()) => {
  const limits = unzipLimits();
  const names = new Set();
  const wanted = (name) => (format === "docx" ? name === "word/document.xml" : name === "mimetype" || name.startsWith("Contents/"));
  try {
    unzipSync(bytes, { filter: (file) => { limits.filter(file); if (wanted(file.name)) { names.add(file.name); return file.originalSize < 1024 * 1024; } return false; } });
  } catch {
    return limits.exceeded() ? "문서가 너무 커서 열 수 없어요." : `${label} 파일이 아니에요. 파일이 깨졌거나 다른 형식의 압축 파일이에요.`;
  }
  return names.size ? null : `${label} 파일이 아니에요. 문서 내용이 들어 있지 않아요.`;
};
