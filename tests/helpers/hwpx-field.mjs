import { sampleDocument } from "../helpers.mjs";
import { parseXml } from "../../desktop/common/xml.js";

// 본문·필드·형광펜 범위를 XML의 별도 제어로 표현한다. 실제 사용자 문서는 포함하지 않는다.
export const documentWithHighlightedField = ({ type = "MEMO", prefix = "", markBeforeField = true } = {}) => {
  const doc = sampleDocument("첫 문단");
  const mark = '<hp:markpenBegin color="#FFFF00"/>';
  const p = parseXml(`<hp:p id="1" paraPrIDRef="0" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0"><hp:run charPrIDRef="0"><hp:t>${markBeforeField ? mark : ""}${prefix}</hp:t><hp:ctrl><hp:fieldBegin id="777" type="${type}" name="범위 검사" editable="1" dirty="0" fieldid="555"><hp:parameters cnt="2" name=""><hp:integerParam name="Prop">9</hp:integerParam><hp:stringParam name="Direction">범위 안내</hp:stringParam></hp:parameters></hp:fieldBegin></hp:ctrl><hp:t>${markBeforeField ? "" : mark}범위안쪽 </hp:t><hp:ctrl><hp:fieldEnd beginIDRef="777" fieldid="555"/></hp:ctrl><hp:t>밖글<hp:markpenEnd/></hp:t></hp:run></hp:p>`).root;
  doc.sections[0].xml.root.children.push(p);
  return doc;
};
