// 시험용 문서 만들기. 실제 사용자 문서 대신 엔진으로 만든 문서와, 한글 문서의 짜임을 본뜬 조각(표·누름틀)을 쓴다.
import { createBlankDocument } from "../desktop/hwpx/blank.js";
import { fillBlankDocument } from "../desktop/hwpx/ops.js";
import { HwpxDocument } from "../desktop/hwpx/package.js";
import { parseXml } from "../desktop/common/xml.js";

export const SAMPLE_MARKDOWN = `# 2026년 교육 운영 계획

## 1. 추진 배경

- 생성형 AI 활용 역량 강화 필요
- 지역 **청년·소상공인** 대상 *실습 중심* 교육

## 2. 일정

| 구분 | 기간 | 비고 |
| --- | --- | --- |
| 기초 과정 | 10월 | 온라인 |
| 심화 과정 | 11월 | 대면 |

담당: 홍길동 (010-0000-0000)
`;

/** 마크다운으로 만든 문서 (다시 읽은 상태) */
export const sampleDocument = (markdown = SAMPLE_MARKDOWN) => {
  const doc = createBlankDocument({ title: "시험 문서" });
  fillBlankDocument(doc, markdown);
  return HwpxDocument.load(doc.toBytes());
};

/** 누름틀(필드)이 든 문단을 덧붙인 문서. 한글이 쓰는 hp:ctrl/fieldBegin·fieldEnd 짜임을 그대로 따른다 */
export const documentWithField = () => {
  const doc = sampleDocument("# 신청서\n\n성명: \n\n끝");
  const root = doc.sections[0].xml.root;
  const p = parseXml(
    '<hp:p id="0" paraPrIDRef="0" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0">' +
      '<hp:run charPrIDRef="0"><hp:t>성명: </hp:t></hp:run>' +
      '<hp:run charPrIDRef="0"><hp:ctrl><hp:fieldBegin id="777" type="CLICK_HERE" name="" editable="1" dirty="0" zorder="-1" fieldid="555" metaTag="">' +
      '<hp:parameters cnt="2" name=""><hp:integerParam name="Prop">9</hp:integerParam><hp:stringParam name="Direction">이름을 쓰세요</hp:stringParam></hp:parameters>' +
      "</hp:fieldBegin></hp:ctrl></hp:run>" +
      '<hp:run charPrIDRef="0"><hp:ctrl><hp:fieldEnd beginIDRef="777" fieldid="555"/></hp:ctrl><hp:t/></hp:run></hp:p>'
  ).root;
  root.children.push(p);
  return HwpxDocument.load(doc.toBytes());
};

/** 1×1 투명 PNG */
export const TINY_PNG = Uint8Array.from(
  atob("iVBORw0KGgoAAAANSUhEUgAAAAIAAAADCAYAAAC56t6BAAAAEklEQVR4nGNgYGD4z4AKGMgSBAA3jgF/2mGBagAAAABJRU5ErkJggg=="),
  (ch) => ch.charCodeAt(0)
);
