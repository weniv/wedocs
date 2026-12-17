// 화면 CSS에 함께 쓰는 것: 글꼴 이름 → font-family, 용지 → CSS 변수.
// 문서 모양(header) → CSS는 형식마다 따로 있다 (hwpx/css.js, docx/css.js). 길이는 모두 HWPUNIT(1/7200인치 = 1/100 pt)로 다룬다.

export const pt = (unit) => `${Math.round(unit) / 100}pt`;

// 한컴 글꼴이 없는 컴퓨터에서 쓸 비슷한 글꼴 (앱에 넣은 바탕 글꼴: 마루 부리, 본고딕, 프리텐다드)
const SERIF_HINTS = /바탕|명조|궁서|batang|myeongjo|serif|신명조|견명조|중명조|순명조|문체부 바탕|한컴바탕|함초롬바탕|HCR Batang|Times|Georgia|굴림체|바탕체/i;
const MONO_HINTS = /체$|Mono|Courier|Consolas|D2Coding/i;
const ALIASES = {
  함초롬바탕: ['"함초롬바탕"', '"HCR Batang"'],
  함초롬돋움: ['"함초롬돋움"', '"HCR Dotum"'],
  "맑은 고딕": ['"맑은 고딕"', '"Malgun Gothic"'],
  바탕: ['"바탕"', '"Batang"'],
  바탕체: ['"바탕체"', '"BatangChe"'],
  돋움: ['"돋움"', '"Dotum"'],
  돋움체: ['"돋움체"', '"DotumChe"'],
  굴림: ['"굴림"', '"Gulim"'],
  굴림체: ['"굴림체"', '"GulimChe"'],
  궁서: ['"궁서"', '"Gungsuh"'],
  // 한컴 오피스와 함께 깔리는 HY 글꼴은 영문 이름으로만 찾히기도 한다. 한컴 전용 글꼴(한양·신명 글꼴, 브라우저가 쓸 수 없음)은
  // 모양이 가까운 글꼴로 잇는다 (머리 글꼴 → 굵은 고딕, 명조 → 함초롬바탕, 고딕 → 함초롬돋움)
  한컴바탕: ['"한컴바탕"', '"Haansoft Batang"', '"함초롬바탕"', '"HCR Batang"'],
  한컴돋움: ['"한컴돋움"', '"Haansoft Dotum"', '"함초롬돋움"', '"HCR Dotum"'],
  HY헤드라인M: ['"HY헤드라인M"', '"HYHeadLine-Medium"', '"HY견고딕"', '"HYGothic-Extra"'],
  HY견고딕: ['"HY견고딕"', '"HYGothic-Extra"'],
  HY견명조: ['"HY견명조"', '"HYMyeongJo-Extra"'],
  HY중고딕: ['"HY중고딕"', '"HYGothic-Medium"', '"함초롬돋움"', '"HCR Dotum"'],
  HY신명조: ['"HY신명조"', '"HYSinMyeongJo-Medium"', '"함초롬바탕"', '"HCR Batang"'],
  HY그래픽M: ['"HY그래픽M"', '"HYGraphic-Medium"'],
  HY울릉도M: ['"HY울릉도M"', '"HYwulM"'],
  휴먼둥근헤드라인: ['"휴먼둥근헤드라인"', '"HY견고딕"', '"HYGothic-Extra"'],
  한양신명조: ['"한양신명조"', '"함초롬바탕"', '"HCR Batang"', '"바탕"', '"Batang"'],
  한양중고딕: ['"한양중고딕"', '"함초롬돋움"', '"HCR Dotum"', '"돋움"', '"Dotum"'],
  한양견명조: ['"한양견명조"', '"HY견명조"', '"HYMyeongJo-Extra"'],
  한양견고딕: ['"한양견고딕"', '"HY견고딕"', '"HYGothic-Extra"'],
  "신명 신명조": ['"신명 신명조"', '"함초롬바탕"', '"HCR Batang"'],
  "신명 신문명조": ['"신명 신문명조"', '"함초롬바탕"', '"HCR Batang"'],
  "신명 견명조": ['"신명 견명조"', '"HY견명조"', '"HYMyeongJo-Extra"'],
  "신명 태고딕": ['"신명 태고딕"', '"HY견고딕"', '"HYGothic-Extra"'],
  나눔고딕: ['"나눔고딕"', '"NanumGothic"', '"NanumGothicOTF"', '"NanumBarunGothic"'],
  // 앱에 넣은 글꼴 (lib/fonts.js가 한글 이름·영문 이름 모두 앱 글꼴 파일에 잇는다)
  나눔명조: ['"나눔명조"', '"NanumMyeongjo"'],
  리디바탕: ['"리디바탕"', '"RIDIBatang"'],
  "나눔스퀘어 네오": ['"나눔스퀘어 네오"', '"NanumSquare Neo"'],
  페이퍼로지: ['"페이퍼로지"', '"Paperlogy"'],
  "나눔손글씨 펜": ['"나눔손글씨 펜"', '"Nanum Pen"'],
};

// 문서에서 온 값은 CSS 글로 그대로 넣지 않는다: 따옴표·역빗금·제어 문자(줄 바꿈은 CSS 글을 끝내 뒤 규칙을 지어낼 수 있다)를 뺀다
const quote = (name) => `"${String(name).replace(/["\\\u0000-\u001f\u007f]/g, "")}"`;

/** 문서의 색 값 → CSS 색. #RGB(A)·#RRGGBB(AA)·이름 색(red)·rgb(…)만 받고, 아니면 fallback (CSS 주입·바깥 주소 막기) */
export const cssColor = (value, fallback = null) => {
  const text = String(value ?? "").trim();
  if (/^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(text) || /^[a-z]{3,20}$/i.test(text) || /^rgba?\(\s*[\d.]+%?\s*(?:,\s*[\d.]+%?\s*){2,3}\)$/i.test(text)) return text;
  return fallback;
};

/** 글꼴 이름 → CSS font-family 목록 */
export const fontStack = (hangul, latin) => {
  const names = [];
  for (const face of [hangul, latin]) {
    if (!face) continue;
    for (const item of ALIASES[face] || [quote(face)]) if (!names.includes(item)) names.push(item);
  }
  const sample = `${hangul || ""} ${latin || ""}`;
  if (MONO_HINTS.test(hangul || "") && /굴림체|돋움체|바탕체|궁서체/.test(hangul || "")) names.push('"D2Coding"', "monospace");
  // 기호 글꼴 자리 글자(U+F020~F0FF, 한글·Word 문서의 ❍·● 같은 글머리)는 한글처럼 Wingdings로 그린다.
  // 다른 글자는 Wingdings에 없어 앞의 글꼴로 그려진다
  if (SERIF_HINTS.test(sample)) names.push('"KodocsSerif"', '"Wingdings"', "serif");
  else names.push('"KodocsSans"', '"Pretendard"', '"Wingdings"', "sans-serif");
  return names.join(", ");
};

/** 용지 → CSS 변수 (pt) */
export const pageVars = (page) => ({
  "--page-width": pt(page.width),
  "--page-height": pt(page.height),
  "--margin-left": pt(page.left + page.gutter),
  "--margin-right": pt(page.right),
  "--margin-top": pt(page.top + page.header),
  "--margin-bottom": pt(page.bottom + page.footer),
});
