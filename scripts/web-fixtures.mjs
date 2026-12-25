// 공개 CI에는 실제 업무 문서 대신, 문제를 재현하는 합성 문서만 쓴다.
import fs from 'node:fs';
import path from 'node:path';
import { sampleDocument } from '../tests/helpers.mjs';
import { child, cloneNode, elements, findAll, parseXml } from '../desktop/common/xml.js';
import { makePicture } from '../desktop/hwpx/picture.js';
import { makeParagraph, textToItems } from '../desktop/hwpx/text.js';
import { FORMATS } from '../desktop/formats.js';
import { createBlankDocument } from '../desktop/docx/blank.js';

const DocxDocumentOf = (doc) => FORMATS.docx.load(doc.toBytes());

export function createWebFixtures(dir) {
  const files = [];
  const save = (name, doc, expected = {}) => {
    const file = path.join(dir, name);
    fs.writeFileSync(file, doc.toBytes());
    files.push({ file, ...expected });
  };
  const compact = sampleDocument('시작\n\n끝');
  const paragraphs = elements(compact.sections[0].xml.root, 'hp:p');
  const cp = compact.header.ensureCharPr(0, { size: 22 });
  const pp = compact.header.ensureParaPr(0, { lineSpacing: 50 });
  compact.sections[0].xml.root.children = [paragraphs[0], ...Array.from({ length: 40 }, () => makeParagraph({ paraPr: pp, charPr: cp })), paragraphs.at(-1)];
  save('좁은 줄 간격.hwpx', compact, { pages: 1, compact: true, rhwpPages: 1 });

  // 답변란 뒤 빈 문단들이 넘쳐도 바로 뒤 쪽 나누기 앞에 빈 쪽을 만들지 않는다.
  const form = sampleDocument('표 앞\n\n| 답변 |\n| --- |\n|  |');
  const formRoot = form.sections[0].xml.root;
  const formTableP = elements(formRoot, 'hp:p').find(p => findAll(p, 'hp:tbl').length);
  const formTable = findAll(formTableP, 'hp:tbl')[0];
  Object.assign(child(formTable, 'hp:pos').attrs, { treatAsChar: '0', vertRelTo: 'PARA', vertOffset: '0' });
  formTableP.attrs.paraPrIDRef = String(form.header.ensureParaPr(formTableP.attrs.paraPrIDRef, { prev: 3000, next: 2000 }));
  const formRows = elements(formTable, 'hp:tr');
  for (const tc of elements(formRows[0], 'hp:tc')) child(tc, 'hp:cellSz').attrs.height = '3000';
  for (const tc of elements(formRows[1], 'hp:tc')) child(tc, 'hp:cellSz').attrs.height = '58000';
  formRoot.children.push(...Array.from({ length: 3 }, () => makeParagraph()), makeParagraph({ pageBreak: true, items: textToItems('다음 쪽 제목', '0') }));
  save('답변란 뒤 쪽 나눔.hwpx', form, { pages: 2, rhwpPages: 3, rhwpOnPage: [{ text: '다음 쪽 제목', page: 3 }], onPage: [{ text: '다음 쪽 제목', page: 2, atTop: true }] });

  const long = sampleDocument('첫 쪽\n\n| 항목 | 내용 |\n| --- | --- |\n| 값 | 검증 |');
  const source = elements(long.sections[0].xml.root, 'hp:p');
  const tableP = source.find(p => findAll(p, 'hp:tbl').length);
  const table = findAll(tableP, 'hp:tbl')[0];
  const spacing = long.header.ensureParaPr(0, { prev: 1800, next: 1200 });
  tableP.attrs.paraPrIDRef = String(spacing);
  child(table, 'hp:pos').attrs.treatAsChar = '1';
  // A4 너비 소수점 반올림 오차, 표 바깥 여백 중복 차감, 확대·축소를 함께 검사한다.
  const blocks = [source[0]];
  for (let i = 1; i <= 210; i++) {
    const p = cloneNode(tableP); p.attrs.pageBreak = '1';
    blocks.push(p, makeParagraph({ items: textToItems(`쪽 ${i}의 마지막 문장`, '0') }));
  }
  long.sections[0].xml.root.children = blocks;
  save('긴 표 문서.hwpx', long, { minPages: 210, rhwpPages: 211 });

  const split = sampleDocument('나뉘는 표\n\n| 구분 | 내용 |\n| --- | --- |\n| 의견 | 내용 |');
  const tbl = findAll(split.sections[0].xml.root, 'hp:tbl')[0];
  tbl.attrs.pageBreak = 'TABLE'; tbl.attrs.repeatHeader = '1';
  const rows = elements(tbl, 'hp:tr');
  for (const tc of elements(rows[0], 'hp:tc')) tc.attrs.header = '1';
  const sub = child(elements(rows[1], 'hp:tc')[1], 'hp:subList');
  sub.children = Array.from({ length: 100 }, (_, i) => makeParagraph({ items: textToItems(`의견 ${i}: 표의 내용과 줄을 다음 쪽에도 보존합니다.`, '0') }));
  // 한글처럼 긴 줄을 새 쪽에서 시작한다(0.9.3). 한글은 넘친 글을 잘라 버리지만 우리는 다음 쪽으로 이어 보존한다.
  save('여러 쪽에 걸친 의견.hwpx', split, { minPages: 2, rhwpPages: 7 });
  // 한글이 저장한 줄 나눔(lineseg)을 따른다: 한 줄에 들어갈 글도 한글이 바꾼 자리에서 바꾸고,
  // 한글이 한 줄로 둔 글은 브라우저 글꼴이 조금 넓어도 접지 않는다 (표 행이 커져 쪽이 밀리던 문제)
  const lined = sampleDocument('제목\n\n줄 나눔 문단\n\n한 줄 문단');
  const [first, second] = elements(lined.sections[0].xml.root, 'hp:p').slice(-2);
  const seg = (textpos, vertpos) => `<hp:lineseg textpos="${textpos}" vertpos="${vertpos}" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="42520" flags="393216"/>`;
  // 세로 자리는 앞 문단에 이어서 (0이면 한글이 새 쪽을 시작한 것으로 본다)
  const setLines = (p, text, starts, base) => {
    findAll(p, 'hp:t')[0].children = [text];
    p.children = [...p.children.filter(item => item.name !== 'hp:linesegarray'), parseXml(`<hp:linesegarray>${starts.map((s, i) => seg(s, base + i * 1600)).join('')}</hp:linesegarray>`).root];
  };
  setLines(first, '가나다라 마바사 아자차카 타파하', [0, 5, 9], 1600);
  // 다른 프로그램이 쓴 엉터리 줄 배치(본문 너비의 두 배 가까운 글을 한 줄로): 따르지 않고 보통 문단처럼 접는다
  setLines(second, '한 줄로 적힌 긴 글입니다 '.repeat(6).trim(), [0], 6400);
  save('한글 줄 나눔.hwpx', lined, { pages: 1, rhwpPages: 1, lines: [{ text: '가나다라 마바사', count: 3 }, { text: '한 줄로 적힌', minCount: 2 }] });
  // 한글이 남긴 줄 자리를 읽어 쪽을 나누는 세 자리 (rhwp 코어 005 패치). 1)·2)는 한글 2022 인쇄와 쪽 번호를 대조했다
  const body = (doc) => {
    const root = doc.sections[0].xml.root, page = findAll(root, 'hp:pagePr')[0].attrs, margin = findAll(root, 'hp:margin')[0].attrs;
    return { top: +margin.top + +margin.header, height: +page.height - +margin.top - +margin.header - +margin.bottom - +margin.footer };
  };
  const lineAt = (p, vertpos, size = 1000, spacing = 600) => {
    p.children = [...p.children.filter(item => item.name !== 'hp:linesegarray'), parseXml(`<hp:linesegarray><hp:lineseg textpos="0" vertpos="${vertpos}" vertsize="${size}" textheight="${size}" baseline="${Math.round(size * 0.85)}" spacing="${spacing}" horzpos="0" horzsize="42520" flags="393216"/></hp:linesegarray>`).root];
    return p;
  };
  const textAt = (text, vertpos) => lineAt(makeParagraph({ items: textToItems(text, '0') }), vertpos);
  const floating = (p, pageBreak, heights) => {
    const t = findAll(p, 'hp:tbl')[0];
    t.attrs.pageBreak = pageBreak;
    Object.assign(child(t, 'hp:pos').attrs, { treatAsChar: '0', vertRelTo: 'PARA', vertOffset: '0', flowWithText: '1' });
    elements(t, 'hp:tr').forEach((row, i) => { for (const tc of elements(row, 'hp:tc')) child(tc, 'hp:cellSz').attrs.height = String(heights[i]); });
    child(t, 'hp:sz').attrs.height = String(heights.reduce((sum, h) => sum + h, 0));
    return t;
  };
  const tableDoc = (cells) => {
    const doc = sampleDocument(`첫 줄\n\n${cells}`), root = doc.sections[0].xml.root, ps = elements(root, 'hp:p');
    return { doc, root, head: lineAt(ps[0], 0), host: ps.find(p => findAll(p, 'hp:tbl').length), size: body(doc) };
  };
  const fill = (count) => Array.from({ length: count }, (_, i) => textAt(`본문 ${i + 1}`, (i + 1) * 1600));
  // 1) 나누지 않는 표가 아래 여백까지 써야 겨우 들어가는 자리: 한글은 표를 다음 쪽으로 넘기고 뒤 글을 앞 쪽에 잇는다
  const whole = tableDoc('| 넘어갈 표 | 나 |\n| --- | --- |\n| 다 | 라 |');
  const at20 = 21 * 1600, rest = whole.size.height - at20;
  floating(whole.host, 'NONE', [Math.round((rest + 2500) / 2), Math.round((rest + 2500) / 2)]);
  whole.root.children = [whole.head, ...fill(20), lineAt(whole.host, at20), textAt('표 뒤 글', at20 + 1600), textAt('그다음 글', at20 + 3200)];
  save('다음 쪽으로 넘기는 표.hwpx', whole.doc, { rhwpPages: 2, rhwpOnPage: [{ text: '표 뒤 글', page: 1 }, { text: '넘어갈 표', page: 2 }] });
  // 2) 첫 행의 왼쪽 글은 들어가지만 오른쪽 칸이 통째 표라 나눌 수 없는 자리
  const nested = tableDoc('| 묶음 이름 | 속 |\n| --- | --- |\n| 둘째 묶음 | 속 |');
  const at30 = 31 * 1600;
  const outer = floating(nested.host, 'CELL', [26000, 26000]);
  for (const row of elements(outer, 'hp:tr')) {
    const cell = child(elements(row, 'hp:tc')[1], 'hp:subList');
    const inner = elements(sampleDocument('줄\n\n| 속 표 | 값 |\n| --- | --- |\n| 가 | 나 |').sections[0].xml.root, 'hp:p').find(p => findAll(p, 'hp:tbl').length);
    const t = findAll(inner, 'hp:tbl')[0];
    t.attrs.pageBreak = 'NONE';
    child(t, 'hp:pos').attrs.treatAsChar = '1';
    Object.assign(child(t, 'hp:sz').attrs, { width: '20000', height: '24000' });
    for (const tc of findAll(t, 'hp:tc')) Object.assign(child(tc, 'hp:cellSz').attrs, { width: '10000', height: '12000' });
    cell.children = [lineAt(inner, 0, 24282)];
  }
  nested.root.children = [nested.head, ...fill(30), lineAt(nested.host, at30), textAt('표 뒤 글', at30 + 1600)];
  save('나눌 수 없는 첫 행.hwpx', nested.doc, { rhwpPages: 2, rhwpOnPage: [{ text: '본문 30', page: 1 }, { text: '묶음 이름', page: 2 }] });
  // 3) 종이에 못 박은 쪽 크기 그림 두 장: 둘째 그림의 줄이 되감겼으면 새 쪽이다 (겹치면 아래 그림이 가려진다).
  //    한글이 저장한 실제 문서에서 본 줄 자리를 흉내 냈다. 한글은 이 합성 문서의 줄을 다시 재므로 직접 대조하지는 못한다
  const plates = sampleDocument('그림 앞'), plateRoot = plates.sections[0].xml.root, plateSize = body(plates), plateHeight = plateSize.height - 9000;
  const dot = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
  const plate = (offset) => {
    const pic = makePicture({ binaryId: plates.addBinary(dot, 'png'), pixelWidth: 425, pixelHeight: Math.round(plateHeight / 100), width: 42500 });
    pic.attrs.textWrap = 'SQUARE';
    Object.assign(child(pic, 'hp:pos').attrs, { treatAsChar: '0', allowOverlap: '1', vertRelTo: 'PAPER', horzRelTo: 'PAPER', vertAlign: 'TOP', horzAlign: 'LEFT', vertOffset: String(plateSize.top + offset), horzOffset: '8504' });
    return lineAt(makeParagraph({ items: [{ type: 'object', el: pic, charPr: '0' }] }), +findAll(pic, 'hp:sz')[0].attrs.height + offset);
  };
  plateRoot.children = [lineAt(elements(plateRoot, 'hp:p')[0], 0), plate(5000), lineAt(makeParagraph(), plateHeight + 6600), plate(1500), textAt('둘째 그림 뒤', plateHeight + 3100)];
  save('쪽 크기 그림 두 장.hwpx', plates, { rhwpPages: 2, rhwpOnPage: [{ text: '그림 앞', page: 1 }, { text: '둘째 그림 뒤', page: 2 }] });
  // 글상자(그리기 개체 속 글)는 [그리기 개체] 표시가 아니라 상자와 글로 그린다 (HWPX 사각형, DOCX wps 글상자)
  const boxed = sampleDocument('글상자 앞 문단\n\n글상자 뒤 문단');
  const host = elements(boxed.sections[0].xml.root, 'hp:p').at(-1);
  host.children.unshift(parseXml(`<hp:run charPrIDRef="0"><hp:rect id="1" zOrder="0" numberingType="PICTURE" textWrap="TOP_AND_BOTTOM" textFlow="BOTH_SIDES" lock="0" dropcapstyle="None" href="" groupLevel="0" instid="1" ratio="0"><hp:offset x="0" y="0"/><hp:orgSz width="30000" height="6000"/><hp:curSz width="30000" height="6000"/><hp:flip horizontal="0" vertical="0"/><hp:rotationInfo angle="0" centerX="15000" centerY="3000" rotateimage="1"/><hp:renderingInfo><hc:transMatrix e1="1" e2="0" e3="0" e4="0" e5="1" e6="0"/><hc:scaMatrix e1="1" e2="0" e3="0" e4="0" e5="1" e6="0"/><hc:rotMatrix e1="1" e2="0" e3="0" e4="0" e5="1" e6="0"/></hp:renderingInfo><hp:lineShape color="#000000" width="33" style="SOLID" endCap="FLAT" headStyle="NORMAL" tailStyle="NORMAL" headfill="1" tailfill="1" headSz="MEDIUM_MEDIUM" tailSz="MEDIUM_MEDIUM" outlineStyle="NORMAL" alpha="0"/><hc:fillBrush><hc:winBrush faceColor="#DFE6F7" hatchColor="#000000" alpha="0"/></hc:fillBrush><hp:shadow type="NONE" color="#B2B2B2" offsetX="0" offsetY="0" alpha="0"/><hp:drawText lastWidth="30000" name="" editable="0"><hp:subList id="" textDirection="HORIZONTAL" lineWrap="BREAK" vertAlign="CENTER" linkListIDRef="0" linkListNextIDRef="0" textWidth="0" textHeight="0" hasTextRef="0" hasNumRef="0"><hp:p id="0" paraPrIDRef="0" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0"><hp:run charPrIDRef="0"><hp:t>글상자 안 글</hp:t></hp:run></hp:p></hp:subList><hp:textMargin left="283" right="283" top="283" bottom="283"/></hp:drawText><hc:pt0 x="0" y="0"/><hc:pt1 x="30000" y="0"/><hc:pt2 x="30000" y="6000"/><hc:pt3 x="0" y="6000"/><hp:sz width="30000" widthRelTo="ABSOLUTE" height="6000" heightRelTo="ABSOLUTE" protect="0"/><hp:pos treatAsChar="1" affectLSpacing="0" flowWithText="1" allowOverlap="0" holdAnchorAndSO="0" vertRelTo="PARA" horzRelTo="PARA" vertAlign="TOP" horzAlign="LEFT" vertOffset="0" horzOffset="0"/><hp:outMargin left="0" right="0" top="0" bottom="0"/></hp:rect></hp:run>`).root);
  save('글상자.hwpx', boxed, { shapes: [{ text: '글상자 안 글', height: 80 }] });
  files.push({ file: new URL('../tests/fixtures/word-sample.docx', import.meta.url) });
  // DOCX 글상자 (wps:wsp 속 w:txbxContent, 글 안에 놓인 것)
  const word = FORMATS.docx.load(fs.readFileSync(new URL('../tests/fixtures/word-sample.docx', import.meta.url)));
  word.ensureNamespace('wp', 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing');
  word.ensureNamespace('a', 'http://schemas.openxmlformats.org/drawingml/2006/main');
  word.ensureNamespace('wps', 'http://schemas.microsoft.com/office/word/2010/wordprocessingShape');
  const drawing = parseXml(`<w:p><w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="2857500" cy="762000"/><wp:docPr id="901" name="Text Box 1"/><a:graphic><a:graphicData uri="http://schemas.microsoft.com/office/word/2010/wordprocessingShape"><wps:wsp><wps:cNvSpPr txBox="1"/><wps:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="2857500" cy="762000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:solidFill><a:srgbClr val="DFE6F7"/></a:solidFill><a:ln w="9525"><a:solidFill><a:srgbClr val="000000"/></a:solidFill></a:ln></wps:spPr><wps:txbx><w:txbxContent><w:p><w:r><w:t>워드 글상자 안 글</w:t></w:r></w:p></w:txbxContent></wps:txbx><wps:bodyPr anchor="ctr"/></wps:wsp></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`).root;
  const wordBody = word.body.children, end = wordBody.findIndex(item => item.name === 'w:sectPr');
  wordBody.splice(end < 0 ? wordBody.length : end, 0, drawing);
  save('워드 글상자.docx', word, { shapes: [{ text: '워드 글상자 안 글', height: 80 }] });
  // 문단 끝·가운데의 쪽 나누기(w:br type=page): 끝이면 다음 문단부터, 가운데면 그 뒤 글부터 새 쪽 (표지 다음 쪽이 붙던 문제)
  const breaks = DocxDocumentOf(createBlankDocument({ title: '쪽 나누기' }));
  const run = (text) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
  const pageBr = '<w:r><w:br w:type="page"/></w:r>';
  const xml = (inner) => parseXml(`<w:p xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">${inner}</w:p>`).root;
  const blocks2 = [xml(run('첫 쪽 끝 문단') + pageBr), xml(run('둘째 쪽 글') + pageBr + run('셋째 쪽 글')), xml(run('셋째 쪽 다음 문단'))];
  for (const block of blocks2) delete block.attrs['xmlns:w'];
  const body2 = breaks.body.children;
  body2.splice(body2.findIndex(item => item.name === 'w:sectPr'), 0, ...blocks2);
  save('쪽 나누기.docx', breaks, { pages: 3, onPage: [{ text: '첫 쪽 끝 문단', page: 1 }, { text: '둘째 쪽 글', page: 2 }, { text: '셋째 쪽 글', page: 3 }, { text: '셋째 쪽 다음 문단', page: 3 }] });
  // Word의 쪽 나누기 규칙: 다음 단락과 함께(제목만 앞 쪽에 남지 않는다), 줄 나누지 않음, 첫 줄·마지막 줄 분리 방지.
  // 줄 높이를 20pt로 못 박아 한 쪽이 34줄이다. 장면마다 끝에 한 줄을 더해, 쪽 나눔 바로 앞 문단을 조금 넘쳐도 두는 여유와 떼어 본다. 쪽 번호는 Word 2021에서 잰 것이다
  const keep = DocxDocumentOf(createBlankDocument({ title: '쪽 나누기 규칙' }));
  const at = (props, ...lines) => {
    const p = xml(`<w:pPr>${props}<w:spacing w:before="0" w:after="0" w:line="400" w:lineRule="exact"/></w:pPr>` + lines.map(run).join('<w:r><w:br/></w:r>'));
    delete p.attrs['xmlns:w'];
    return p;
  };
  const four = (name) => ['첫', '둘', '셋', '넷'].map(n => `${name} ${n}째 줄`);
  const keepBlocks = [];
  const scene = (filler, ...blocks) => keepBlocks.push(at(keepBlocks.length ? '<w:pageBreakBefore/>' : '', '채움'), ...Array.from({ length: filler - 1 }, () => at('', '채움')), ...blocks, at('', '장면 끝'));
  scene(33, at('<w:keepNext/>', '함께 갈 제목'), at('', '제목 아래 본문'));
  scene(31, at('<w:widowControl/>', ...four('분리 방지')));
  scene(31, at('<w:widowControl w:val="0"/>', ...four('그대로 나눔')));
  scene(31, at('<w:keepLines/>', ...four('한 덩어리')));
  const keepBody = keep.body.children;
  keepBody.splice(keepBody.findIndex(item => item.name === 'w:sectPr'), 0, ...keepBlocks);
  // 새 문서의 첫 빈 문단이 첫 줄을 차지하지 않게 뺀다
  keepBody.splice(keepBody.findIndex(item => item.name === 'w:p'), 1);
  save('쪽 나누기 규칙.docx', keep, { pages: 8, onPage: [
    { text: '함께 갈 제목', page: 2, atTop: true }, { text: '제목 아래 본문', page: 2 },
    { text: '분리 방지 둘째 줄', page: 3 }, { text: '분리 방지 셋째 줄', page: 4, atTop: true },
    { text: '그대로 나눔 셋째 줄', page: 5 }, { text: '그대로 나눔 넷째 줄', page: 6, atTop: true },
    { text: '한 덩어리 첫째 줄', page: 8, atTop: true }] });
  return files;
}
