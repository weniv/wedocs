// shell-electron-check가 만든 임시 프로필에서 네이티브 메뉴와 화면 복구를 확인한다.
const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
module.exports = async ({ root, temp, win, view, wait, passed }) => {
  const { Menu, webContents, desktopCapturer } = require("electron");
  const { sampleDocument } = await import("../tests/helpers.mjs");
  const { HwpxDocument } = await import("../desktop/hwpx/package.js");
  const { child, findAll } = await import("../desktop/common/xml.js");
  const fixture = sampleDocument("# 메뉴 점검\n\n함께 쓰는 시험 문서입니다.\n\n| 첫째칸 | 둘째칸 |\n| --- | --- |\n| 셋째칸 | 넷째칸 |");
  for (const [i, cell] of findAll(fixture.sections[0].xml.root, "hp:tc").entries()) {
    child(cell, "hp:cellSz").attrs.width = String(i % 2 ? 26000 : 16000);
    child(cell, "hp:cellSz").attrs.height = String(i < 2 ? 4000 : 6000);
  }
  const file = path.join(temp, "네이티브 메뉴 점검.hwpx"), source = fixture.toBytes();
  fs.writeFileSync(file, source);
  const old = new Set(webContents.getAllWebContents().map((contents) => contents.id));
  await view.executeJavaScript(`window.kodocs.openPaths(${JSON.stringify([file])})`);
  const doc = await wait(async () => {
    for (const contents of webContents.getAllWebContents()) if (!old.has(contents.id) && /\/index\.html/.test(contents.getURL()) && await contents.executeJavaScript("window.__kodocsEditor?.engine==='rhwp' && !!window.__kodocsEditor.look")) return contents;
  }, "새 메뉴 점검 탭");
  win.focus(); doc.focus();
  const item = (top, label) => Menu.getApplicationMenu().items.find((entry) => entry.label === top).submenu.items.find((entry) => entry.label === label);
  const click = (top, label) => { const entry = item(top, label); assert.equal(entry.enabled, true, label); entry.click(entry, win); };
  const state = (expression) => doc.executeJavaScript(expression);
  const inner = (expression) => state(`(()=>{const d=window.__kodocsEditor.studio.element.contentDocument;return (${expression})})()`);
  const dialog = () => wait(() => inner("!!d.querySelector('.modal-overlay .dialog-wrap')"), "네이티브 대화상자");
  const closeDialog = () => inner("d.querySelector('.modal-overlay .dialog-close').click()");
  const bytes = () => state("(async()=>Array.from(await window.__kodocsEditor.toBytes()))()");
  const read = async () => HwpxDocument.load(new Uint8Array(await bytes()));
  const sizes = async () => findAll((await read()).sections[0].xml.root, "hp:tc").map((cell) => ({ ...child(cell, "hp:cellSz").attrs }));
  const press = (keyCode) => { doc.sendInputEvent({ type: "keyDown", keyCode }); doc.sendInputEvent({ type: "keyUp", keyCode }); };
  await wait(() => item("파일", "편집 용지…").enabled, "rhwp 활성 메뉴");
  click("파일", "편집 용지…"); await dialog(); await closeDialog();
  passed("네이티브 파일 > 편집 용지 대화상자");
  const hf = (label) => {
    const entry = item("쪽", label);
    assert.equal(entry.enabled, true); entry.click(entry, win);
  };
  hf("머리말"); await wait(() => state("window.__kodocsEditor.look.headerFooterMode==='header'"), "머리말 모드");
  assert.equal(await state("!!document.querySelector('.status-mode-exit')"), true);
  await state("document.querySelector('.status-mode-exit').click()");
  await wait(() => state("!window.__kodocsEditor.look.headerFooterMode"), "머리말 닫기");
  hf("꼬리말"); await wait(() => state("window.__kodocsEditor.look.headerFooterMode==='footer'"), "꼬리말 모드"); press("Escape");
  await wait(() => state("!window.__kodocsEditor.look.headerFooterMode"), "Esc로 꼬리말 닫기");
  click("쪽", "쪽 번호 넣기"); await wait(() => state("window.__kodocsEditor.look.headerFooterMode==='footer'"), "본문에서 쪽 번호 삽입");
  await state("document.querySelector('.status-mode-exit').click()");
  assert.ok(findAll((await read()).sections[0].xml.root, "hp:footer").length);
  click("입력", "각주"); assert.ok(findAll((await read()).sections[0].xml.root, "hp:footNote").length); press("Escape");
  passed("네이티브 쪽 > 머리말·꼬리말·쪽 번호, 입력 > 각주와 닫기·Esc");
  await state(`window.__kodocsEditor.studio.loadFile(new Uint8Array(${JSON.stringify(Array.from(source))}),'메뉴 점검.hwpx',{skipUnsavedGuard:true,suppressDialogs:true})`);
  const point = await state(`(async()=>{
    const e=window.__kodocsEditor, d=e.studio.element.contentDocument;
    const xml=new DOMParser().parseFromString(await e.studio.getPageSvg(0),'image/svg+xml');
    const nodes=[...xml.querySelectorAll('text')], at=nodes.map(n=>n.textContent).join('').indexOf('첫째칸');let count=0;
    for(const n of nodes){if(at>=0&&count+n.textContent.length>at){const a=d.querySelector('.document-page-canvas').getBoundingClientRect(), b=e.studio.element.getBoundingClientRect(), scale=a.width/parseFloat(xml.documentElement.getAttribute('width'));return {x:Math.round(b.x+a.x+(Number(n.getAttribute('x'))+2)*scale),y:Math.round(b.y+a.y+(Number(n.getAttribute('y'))-Number(n.getAttribute('font-size'))/2)*scale)}}count+=n.textContent.length}throw new Error('합성 표 위치 없음');})()`);
  doc.sendInputEvent({ type: "mouseDown", button: "left", clickCount: 1, ...point }); doc.sendInputEvent({ type: "mouseUp", button: "left", clickCount: 1, ...point });
  await wait(() => state("window.__kodocsEditor.look.inTable"), "표 안 커서");
  click("표", "셀 테두리/배경…"); await dialog(); await closeDialog();
  click("표", "셀 너비를 같게"); await wait(async () => new Set((await sizes()).map((cell) => cell.width)).size === 1, "셀 너비 균등");
  click("표", "셀 높이를 같게"); await wait(async () => new Set((await sizes()).map((cell) => cell.height)).size === 1, "셀 높이 균등");
  passed("네이티브 표 > 셀 테두리/배경·너비·높이 명령");
  for (const [label, flag, command] of [["조판 부호", "showControlCodes", "view:ctrl-mark"], ["문단 부호", "showParagraphMarks", "view:para-mark"]]) {
    const before = await state(`window.__kodocsEditor.look.${flag}`);
    click("보기", label); await wait(() => state(`window.__kodocsEditor.look.${flag}===${!before}`), label);
    await wait(() => item("보기", label).checked === !before, `${label} 체크 갱신`);
    await state(`window.__kodocsEditor.studio.commands.execute(${JSON.stringify(command)})`);
    await wait(() => item("보기", label).checked === before, `${label} 엔진 상태 반영`);
  }
  passed("네이티브 부호 체크 메뉴와 엔진 상태 동기화");
  click("파일", "새 Word 문서");
  await wait(() => !item("파일", "편집 용지…").enabled, "DOCX 메뉴 비활성");
  // 1.3.0부터 셀 테두리/배경은 두 형식 모두 된다(Word 문서는 wedocs의 창). 한글 문서에만 있는 새 항목은 흐리게 둔다
  for (const [top, labels] of [["파일", ["편집 용지…"]], ["쪽", ["머리말", "꼬리말", "쪽 번호 넣기"]], ["입력", ["각주"]], ["표", ["셀 높이를 같게", "셀 너비를 같게"]], ["서식", ["스타일…", "문단 번호/글머리표 모양…"]], ["편집", ["찾아가기…", "모양 복사"]], ["보기", ["조판 부호", "문단 부호"]]]) for (const label of labels) assert.equal(item(top, label).enabled, false, label);
  await state(`window.kodocs.openPaths(${JSON.stringify([file])})`); await wait(() => item("파일", "편집 용지…").enabled, "HWPX 탭 복귀");
  await state("window.__kodocsEditor.command('edit:selectAll')");
  passed("네이티브 DOCX 비활성·HWPX 탭 복귀 활성");
  // 새 디스크 파일에서 열어 clean reload와 실제 renderer crash를 별도로 확인한다.
  const cleanFile = path.join(temp, "화면 복구 점검.hwpx"); fs.writeFileSync(cleanFile, source);
  const beforeIds = new Set(webContents.getAllWebContents().map((contents) => contents.id));
  await state(`window.kodocs.openPaths(${JSON.stringify([cleanFile])})`);
  const clean = await wait(async () => {
    for (const contents of webContents.getAllWebContents()) if (!beforeIds.has(contents.id) && /\/index\.html/.test(contents.getURL()) && await contents.executeJavaScript("!!window.__kodocsEditor?.look")) return contents;
  }, "화면 복구 문서");
  await new Promise((resolve) => { clean.once("did-finish-load", resolve); clean.reload(); });
  await wait(() => clean.executeJavaScript("!!window.__kodocsEditor?.look && !document.querySelector('.start')"), "화면 새로 고침 후 문서 재로딩");
  clean.forcefullyCrashRenderer();
  await wait(() => clean.executeJavaScript("!!window.__kodocsEditor?.look && document.querySelector('.notice')?.textContent.includes('문서 화면이 멈춰 다시 열었어요')"), "크래시 후 문서·안내 복원");
  assert.match(await clean.executeJavaScript("window.__kodocsEditor.text()"), /함께 쓰는 시험 문서/);
  passed("clean reload·실제 renderer crash 후 문서와 알림 복원");
  win.setBounds({ x: 0, y: 0, width: 2140, height: 1440 });
  await wait(() => clean.executeJavaScript("(()=>{const d=window.__kodocsEditor.studio.element.contentDocument,c=d.querySelector('.document-page-canvas'),s=d.querySelector('#scroll-container');if(!c||!s)return false;const a=c.getBoundingClientRect(),b=s.getBoundingClientRect();return Math.abs(a.x+a.width/2-b.x-s.clientWidth/2)<2})()"), "넓은 Electron 창 가운데");
  win.show(); win.focus();
  await new Promise((resolve) => setTimeout(resolve, 500));
  const sources = await desktopCapturer.getSources({ types: ["window"], thumbnailSize: { width: 2140, height: 1440 }, fetchWindowIcons: false });
  const capture = sources.find((source) => source.id === win.getMediaSourceId());
  assert.ok(capture && !capture.thumbnail.isEmpty(), "넓은 앱 창 전체 캡처");
  fs.writeFileSync(path.join(root, "scratch/shell-shots/followup2-09-electron-wide.png"), capture.thumbnail.toPNG());
  passed("2140×1440 Electron 창 쪽 가운데·사진");
};
