// 앱에 넣은 글꼴 (desktop/fonts, app-fonts/ 주소로 읽는다). 모두 SIL OFL 1.1 (desktop/licenses).
// 한컴 글꼴(함초롬바탕·함초롬돋움 등)이 없는 컴퓨터에서 문서 글을 비슷하게 보이려고 쓴다:
//   KodocsSerif = 마루 부리(명조), KodocsSans = 본고딕(Noto Sans KR), Pretendard = 화면 글꼴
// 나머지는 글꼴 목록에서 고르는 글꼴이다. 문서가 한글 이름·영문 이름 어느 쪽으로 적어도 그려지게
// 두 이름(한글·Word가 쓰는 이름)을 모두 같은 파일에 잇는다. 글꼴은 그 이름을 쓰는 글이 있을 때만 읽는다.
const BUNDLED = [
  { families: ["KodocsSerif"], files: [["MaruBuri-Regular.ttf", "400"], ["MaruBuri-Bold.ttf", "700"]] },
  { families: ["KodocsSans"], files: [["NotoSansKR-VF.ttf", "100 900"]] },
  { families: ["Pretendard"], files: [["PretendardVariable.ttf", "45 920"]] },
  { families: ["나눔명조", "NanumMyeongjo"], files: [["NanumMyeongjo-Regular.ttf", "400"], ["NanumMyeongjo-Bold.ttf", "700"]] },
  { families: ["리디바탕", "RIDIBatang"], files: [["RIDIBatang.otf", "400"]] },
  // 나눔스퀘어 네오는 가변 글꼴(NanumSquareNeo-Variable.ttf)을 Chromium이 읽지 못해(OTS) 보통·굵게 두 파일을 쓴다
  { families: ["나눔스퀘어 네오", "NanumSquare Neo", "NanumSquareNeo"], files: [["NanumSquareNeo-bRg.ttf", "400"], ["NanumSquareNeo-cBd.ttf", "700"]] },
  { families: ["페이퍼로지", "Paperlogy"], files: [["Paperlogy-4Regular.ttf", "400"], ["Paperlogy-7Bold.ttf", "700"]] },
  // 이 글꼴을 깐 PC의 한글·Word는 굵기마다 다른 글꼴 이름을 쓴다
  { families: ["나눔스퀘어 네오 Regular", "NanumSquare Neo Regular"], files: [["NanumSquareNeo-bRg.ttf", "400"]] },
  { families: ["나눔스퀘어 네오 Bold", "NanumSquare Neo Bold"], files: [["NanumSquareNeo-cBd.ttf", "700"]] },
  { families: ["페이퍼로지 4 Regular", "Paperlogy 4 Regular"], files: [["Paperlogy-4Regular.ttf", "400"]] },
  { families: ["페이퍼로지 7 Bold", "Paperlogy 7 Bold"], files: [["Paperlogy-7Bold.ttf", "700"]] },
  { families: ["나눔손글씨 펜", "Nanum Pen", "Nanum Pen Script", "NanumPen"], files: [["NanumPenScript-Regular.ttf", "400"]] },
  { families: ["D2Coding"], files: [["D2Coding-Regular.ttf", "400"]] },
];

const format = (file) => (file.endsWith(".otf") ? "opentype" : "truetype");
export const FACES = BUNDLED.flatMap(({ families, files }) => families.flatMap((family) => files.map(([file, weight]) => ({ family, file, weight }))));

export const fontFaceCss = () => FACES.map(
  (face) => `@font-face{font-family:"${face.family}";src:url("app-fonts/${face.file}") format("${format(face.file)}");font-weight:${face.weight};font-display:swap}`
).join("\n");

export const installFonts = () => {
  const style = document.createElement("style");
  style.textContent = fontFaceCss();
  document.head.appendChild(style);
  // 화면 글꼴만 먼저 기다린다 (문서 글꼴은 쓸 때 읽는다)
  return Promise.race([document.fonts.load('13px "Pretendard"'), new Promise((resolve) => setTimeout(resolve, 800))]).catch(() => {});
};
