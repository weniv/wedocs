// 화면·편집·저장은 rhwp, AI 부탁과 결과 글은 지금의 HWPX 엔진을 쓴다.
import { HwpxDocument } from "../../hwpx/package.js";
import { hancomSafeBytes } from "../../hwpx/hancomSafe.js";
import { isReadCommand, runCommand } from "../../hwpx/commands.js";
import { elements } from "../../common/xml.js";
import { listBlocks, listFields } from "../../hwpx/ops.js";
import { paragraphText, paragraphTables } from "../../hwpx/text.js";
import { validateHwpxForSave, lossCount } from "./save.js";

const versionOf = (state) => {
  if (![state?.documentEpoch, state?.changeSeq].every((value) => Number.isSafeInteger(value) && value >= 0)) {
    throw new Error("문서의 변경 번호를 확인하지 못했어요. 다시 시도해 주세요.");
  }
  return `${state.documentEpoch}:${state.changeSeq}`;
};
const checkAbort = (signal) => { if (signal?.aborted) throw new DOMException("AI 부탁을 취소했어요.", "AbortError"); };
const COMMANDS = {
  "edit:selectAll": "edit:select-all", "edit:find": "edit:find", "edit:replace": "edit:find-replace",
  "format:bold": "format:bold", "format:italic": "format:italic", "format:underline": "format:underline",
  "format:strike": "format:strikethrough", "format:grow": "format:font-size-increase", "format:shrink": "format:font-size-decrease",
  "format:superscript": "format:superscript", "format:subscript": "format:subscript",
  "list:bullet": "format:toggle-bullet", "list:number": "format:toggle-numbering",
  "style": "format:apply-style", "lineSpacing": "format:line-spacing",
  "align:left": "format:align-left", "align:center": "format:align-center", "align:right": "format:align-right", "align:justify": "format:align-justify",
  "insert:table": "table:create", "insert:image": "insert:image",
  "insert:pageBreak": "page:break",
  "page:setup": "page:setup", "page:header-create": "page:header-create", "page:footer-create": "page:footer-create",
  "page:headerfooter-close": "page:headerfooter-close", "page:insert-field-pagenum": "page:insert-field-pagenum", "insert:footnote": "insert:footnote",
  "table:border-each": "table:border-each", "table:cell-height-equal": "table:cell-height-equal", "table:cell-width-equal": "table:cell-width-equal",
  "view:ctrl-mark": "view:ctrl-mark", "view:para-mark": "view:para-mark",
  "table:rowBefore": "table:insert-row-above", "table:rowAfter": "table:insert-row-below",
  "table:colBefore": "table:insert-col-left", "table:colAfter": "table:insert-col-right",
  "table:deleteRow": "table:delete-row", "table:deleteCol": "table:delete-col", "table:delete": "table:delete",
  "table:merge": "table:cell-merge", "table:split": "table:cell-split", "table:props": "table:cell-props",
  "zoom:in": "view:zoom-in", "zoom:out": "view:zoom-out", "zoom:reset": "view:zoom-100", "zoom:width": "view:zoom-fit-width",
  // rhwp에 이미 있는 대화상자·명령을 메뉴·막대에 잇는다 (한글의 이름 그대로)
  "format:charShape": "format:char-shape", "format:paraShape": "format:para-shape", "format:styleDialog": "format:style-dialog",
  "format:numberShape": "format:para-num-shape", "edit:formatCopy": "edit:format-copy",
  "list:levelIncrease": "format:level-increase", "list:levelDecrease": "format:level-decrease",
  "insert:hyperlink": "insert:hyperlink", "insert:symbols": "insert:symbols", "insert:bookmark": "insert:bookmark",
  "edit:goto": "edit:goto", "page:border": "page:page-border", "page:columns": "page:col-settings", "page:newNumber": "page:new-page-num",
  // 기본 도구 상자 (1.4.0): 오려 두기·복사하기·붙이기는 rhwp 클립보드 명령으로(문서 iframe 안의 선택을 쓴다)
  "edit:cut": "edit:cut", "edit:copy": "edit:copy", "edit:paste": "edit:paste",
  "insert:textbox": "insert:textbox", "insert:equation": "insert:equation", "insert:endnote": "insert:endnote",
  "align:distribute": "format:align-distribute", "page:columnBreak": "page:column-break",
  // 메뉴 재구성(1.5.0): 쪽 맞춤, 고른 그림의 개체 속성·본문과의 배치 (배치 명령은 rhwp 패치 033)
  "zoom:page": "view:zoom-fit-page",
  "insert:shape": "insert:shape", "insert:chart-data-edit": "insert:chart-data-edit",
  "picture:delete": "insert:picture-delete", "picture:rotateRight": "insert:rotate-cw", "picture:rotateLeft": "insert:rotate-ccw",
  "picture:flipH": "insert:flip-horz", "picture:flipV": "insert:flip-vert", "picture:group": "insert:group-shapes", "picture:ungroup": "insert:ungroup-shapes",
  "picture:caption": "insert:caption-toggle", "picture:bringFront": "insert:arrange-front", "picture:sendBack": "insert:arrange-back",
  "picture:forward": "insert:arrange-forward", "picture:backward": "insert:arrange-backward",
  "picture:props": "insert:picture-props", "picture:inline": "insert:layout-inline", "picture:front": "insert:layout-front", "picture:behind": "insert:layout-behind",
};

export const createRhwpAdapter = async (studio, { onChange = () => {}, onError = () => {}, confirmLoss = async () => false, importedLosses = 0 } = {}) => {
  const listeners = new Set(), undoStack = [], redoStack = [];
  const lookListeners = new Set();
  let shellLook = null, lookSignature = "";
  let cached = null, destroyed = false, dirty = false, generation = 0, observed = null, observedEpoch = null, pendingLosses = 0;
  let queue = Promise.resolve(), busy = false, reloading = false, navigating = false, historySessions = false;
  let hostHistoryState = null;
  // AI가 새 갈래를 만들기 전에 native redo에 있던 편집은 다시 살리지 않는다.
  // null은 제한 없음, 숫자는 그 경계 복원 뒤 새로 Undo하여 허용된 redo 수다.
  let nativeRedoLimit = null;
  // 디스크에 쓴 뒤 화면이 다른 history 위치에 있으면 native의 예전 저장점이 clean을 되살리지 못하게 한다.
  let committedDirty = false, commitNoted = false;
  const syncHostHistory = async () => {
    if (destroyed || !studio.onHostCommand) return;
    const signature = `${undoStack.length > 0}:${redoStack.length > 0}`;
    if (signature === hostHistoryState) return;
    await studio.kodocs("hostHistory", { enabled: true, canUndo: undoStack.length > 0, canRedo: redoStack.length > 0 });
    hostHistoryState = signature;
  };
  const discard = async (item) => {
    if (!item?.session) return;
    const id = item.session;
    item.session = null;
    await studio.kodocs("discardSession", { id }).catch(() => {});
  };
  const clearStack = (stack) => Promise.all(stack.splice(0).map(discard));
  const serial = (job) => {
    const result = queue.then(async () => {
      if (destroyed) throw new Error("이미 닫은 문서예요.");
      busy = true;
      try { return await job(); } finally { busy = false; await syncHostHistory().catch(onError); }
    });
    queue = result.catch(() => {});
    return result;
  };
  const state = async () => {
    if (destroyed) throw new Error("이미 닫은 문서예요.");
    const current = await studio.kodocs("state");
    if (destroyed) throw new Error("이미 닫은 문서예요.");
    versionOf(current);
    if (current.shell) {
      const next = { ...current.shell, canUndo: current.canUndo || undoStack.length > 0,
        canRedo: (current.canRedo && (nativeRedoLimit === null || nativeRedoLimit > 0)) || redoStack.length > 0 };
      const signature = JSON.stringify(next);
      if (signature !== lookSignature) {
        shellLook = next;
        lookSignature = signature;
        for (const listener of lookListeners) listener();
      }
    }
    return current;
  };
  const notify = (next) => {
    dirty = next;
    onChange({ dirty });
    for (const listener of listeners) listener();
  };
  const refresh = async () => {
    const current = await state();
    historySessions = current.historySessions === true;
    const version = versionOf(current);
    if (observed !== version || dirty !== current.dirty) {
      if (observed !== version) {
        cached = null;
        // 되돌린 뒤 새로 쓴 글이 있으면 앞선 AI 부탁을 다시 실행하지 않는다.
        if (observed !== null && !reloading && !navigating) {
          await clearStack(redoStack);
          // studio 자체에서 다른 문서를 열어도 앞 문서의 AI 기록이 섞이지 않는다.
          if (observedEpoch !== current.documentEpoch) { await clearStack(undoStack); committedDirty = false; commitNoted = false; nativeRedoLimit = null; }
          else if (!current.canRedo) nativeRedoLimit = null;
        }
      }
      observed = version;
      observedEpoch = current.documentEpoch;
      notify(current.dirty || committedDirty);
    }
    return current;
  };
  const snapshot = async (includeDocument = true) => {
    const before = await refresh();
    if (before.composing) throw new Error("글자 입력을 마친 뒤 다시 시도해 주세요.");
    if (cached?.version === versionOf(before)) {
      if (includeDocument && !cached.doc) cached.doc = HwpxDocument.load(cached.bytes);
      return cached;
    }
    const output = await studio.kodocs("export");
    if (Number.isSafeInteger(output.contentLoss?.count)) pendingLosses = Math.max(pendingLosses, output.contentLoss.count);
    const after = await state();
    // 내보내는 사이에 타자를 쳤으면 다음 부탁에서 다시 읽게 한다.
    if (versionOf(before) !== versionOf(after)) throw new Error("문서가 바뀌었어요. 다시 시도해 주세요.");
    // 한글이 열지 못하는 짜임(칸 없는 표 줄)은 저장·보관·AI가 받기 전에 바로잡는다 (hwpx/hancomSafe.js)
    const bytes = hancomSafeBytes(output.bytes instanceof Uint8Array ? output.bytes : new Uint8Array(output.bytes)).bytes;
    const doc = includeDocument ? HwpxDocument.load(bytes) : null;
    cached = { version: versionOf(after), bytes, doc, contentLoss: output.contentLoss };
    return cached;
  };
  const trim = async (stack) => {
    let size = stack.reduce((sum, item) => sum + item.byteLength, 0);
    while (stack.length > 1 && (stack.length > 20 || size > 256 * 1024 * 1024)) {
      const item = stack.shift();
      size -= item.byteLength;
      await discard(item);
    }
  };
  /**
   * rhwp 안에서 문서 본문이 아닌 곳(찾기 칸, 문단 모양·하이퍼링크·문자표 같은 창의 칸…)에 있는 초점. 본문 입력이면 null.
   * 창 이름을 하나씩 적지 않고 "본문 입력이 아니면"으로 판단한다. 새 창이 생겨도 AI 편집 뒤 초점을 본문으로 옮기지 않게
   */
  const innerFocusOutsideBody = () => {
    try {
      const doc = studio.element?.contentDocument, active = doc?.activeElement;
      if (!active || active === doc.body || active === doc.documentElement || active.getAttribute?.("aria-label") === "문서 편집 입력") return null;
      return active;
    } catch { return null; }
  };
  const closeInnerDialogs = () => {
    try {
      for (const button of studio.element?.contentDocument?.querySelectorAll(".dialog-close") || []) if (button.getBoundingClientRect().width > 0) button.click();
    } catch { /* 다른 출처면 건드리지 않는다 */ }
  };
  const withInputPaused = async (job) => {
    const owner = studio.element?.ownerDocument;
    const outer = owner?.activeElement;
    const restoreFocus = outer === studio.element;
    // rhwp 안의 본문 아닌 칸에서 치던 중인가. 그 칸이 창(문단 모양 등)이면, 다시 실은 뒤 그 창은 옛 문서의 자리를 들고 있어
    // 엉뚱한 곳에 적용될 수 있어 닫는다. 찾기 칸처럼 문서 자리를 들지 않는 칸은 다시 실은 뒤 그 칸에 초점을 돌려준다
    const innerOutside = restoreFocus ? innerFocusOutsideBody() : null;
    const dialogOpen = !!innerOutside?.closest?.(".dialog-wrap, .modal-overlay");
    const wasInert = !!studio.element?.inert;
    studio.element && (studio.element.inert = true);
    try { return await job(); }
    finally {
      studio.element && (studio.element.inert = wasInert);
      if (destroyed) { /* 닫은 문서 */ }
      else if (dialogOpen) {
        // 그 창은 닫고 문서에도 초점을 주지 않는다 (이어 친 글이 문서에 들어가지 않게). 사람에게 알린다
        closeInnerDialogs();
        studio.element?.blur();
        onError(new Error("AI가 문서를 고쳐서 열려 있던 창을 닫았어요. 창에 넣던 값은 적용되지 않았어요. 다시 열어 주세요."));
      } else if (innerOutside) {
        // 찾기 칸 등: 그 칸으로 초점을 돌려준다. 없어졌으면 본문에도 주지 않는다 (이어 친 글이 본문에 들어가지 않게)
        if (innerOutside.isConnected) { studio.element?.contentWindow?.focus(); innerOutside.focus({ preventScroll: true }); }
        else studio.element?.blur();
      } else if (restoreFocus && !wasInert) {
        // Firefox는 입력 칸뿐 아니라 iframe 창의 포커스도 되살려야 한다.
        studio.element?.contentWindow?.focus();
        await studio.kodocs("focus").catch(() => {});
      } else if (outer && outer !== studio.element && outer !== owner.body && outer.isConnected) {
        // 문서 밖(누름틀 채우기·찾기·AI 창)에서 치던 중이었다: 다시 싣는 동안 rhwp가 가져간 초점을 돌려준다
        outer.focus({ preventScroll: true });
      }
    }
  };
  const reload = (target, expectedVersion, rollback, signal) => withInputPaused(async () => {
    checkAbort(signal);
    // 입력을 막고 화면 자리를 읽은 뒤 마지막으로 확인한다. 앞선 state 응답과
    // view 응답 사이에 도착한 타자를 이전 snapshot으로 덮어쓰지 않는다.
    const view = await studio.kodocs("view");
    const current = await state();
    checkAbort(signal);
    if (current.composing) throw new Error("글자 입력을 마친 뒤 다시 시도해 주세요.");
    if (versionOf(current) !== expectedVersion) throw new Error("문서가 바뀌어 편집을 멈췄어요. 다시 시도해 주세요.");
    if (historySessions && rollback) rollback.session = (await studio.kodocs("captureSession", { expectedVersion })).id;
    const load = async (item) => {
      if (item.session) await studio.kodocs("restoreSession", { id: item.session });
      else await studio.loadFile(item.bytes, "document.hwpx", { skipUnsavedGuard: true, suppressDialogs: true });
      nativeRedoLimit = item.nativeRedoLimit ?? null;
      if (item.dirty) await studio.kodocs("markChanged");
      else await studio.notifySaved();
      cached = null;
      // 스크롤 복원 실패는 이미 반영한 편집의 실패로 보고하지 않는다.
      await studio.kodocs("restoreView", view).catch(() => {});
      await refresh();
    };
    reloading = true;
    try {
      try {
        checkAbort(signal);
        await load(target);
        checkAbort(signal);
        // native 문서·history가 원문을 보유한다. 같은 대용량 ZIP을 JS에도 중복 보관하지 않는다.
        if (rollback?.session) rollback.bytes = null;
      }
      catch (error) {
        if (!destroyed && rollback) {
          try { await load(rollback); await discard(rollback); }
          catch (recovery) { throw new Error(`편집과 원문 복구에 실패했어요. 문서를 닫지 말고 보관본을 확인해 주세요. ${recovery.message}`, { cause: error }); }
        }
        throw error;
      }
    } finally { reloading = false; }
  });
  const record = (bytes) => ({ bytes, byteLength: bytes.length, dirty, generation, nativeRedoLimit });
  const noteCommitted = () => { generation += 1; commitNoted = true; committedDirty = true; notify(true); };
  const history = async (from, to, native) => {
    const current = await refresh();
    if (current.composing) throw new Error("글자 입력을 마친 뒤 다시 시도해 주세요.");
    const undoing = native === "edit:undo";
    if (current[undoing ? "canUndo" : "canRedo"] && (undoing || nativeRedoLimit === null || nativeRedoLimit > 0)) {
      navigating = true;
      try {
        const result = await studio.commands.execute(native, { kodocsNative: true });
        if (result.ok && nativeRedoLimit !== null) nativeRedoLimit += undoing ? 1 : -1;
        await refresh();
        return result.ok ? 1 : 0;
      } finally { navigating = false; }
    }
    if (!from.length) return 0;
    const previous = from.at(-1), currentSnapshot = await snapshot(), currentBytes = currentSnapshot.bytes;
    const restoreDirty = previous.generation === generation ? previous.dirty : true;
    const present = record(currentBytes);
    await reload({ ...previous, dirty: restoreDirty }, currentSnapshot.version, present);
    from.pop();
    await discard(previous);
    to.push(present);
    await trim(to);
    return 1;
  };
  await refresh();
  const offStateChanged = studio.onStateChanged?.(() => { serial(refresh).catch(() => {}); });
  const timer = setInterval(() => {
    if (!busy && !destroyed) serial(refresh).catch(() => {});
  }, 350);

  const adapter = {
    engine: "rhwp", format: "hwpx", studio,
    get look() { return shellLook; },
    subscribeLook(listener) { lookListeners.add(listener); return () => lookListeners.delete(listener); },
    get dirty() { return dirty; },
    get busy() { return busy; },
    get backupLosses() { return pendingLosses + importedLosses; },
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    toBytes: () => serial(async () => (await snapshot()).bytes),
    backupBytes: () => serial(async () => { const output = await snapshot(false); lossCount(output.contentLoss); return output.bytes; }),
    text: () => serial(async () => (await snapshot()).doc.text()),
    /** 누름틀 목록 (list_fields와 같은 것). 누름틀 채우기 창이 쓰고, 채우기는 runAi("fill_fields")로 한다 */
    fields: () => serial(async () => listFields((await snapshot()).doc)),
    legacyBytes: () => serial(async () => {
      const output = await snapshot();
      const count = Math.max(lossCount(output.contentLoss), pendingLosses) + importedLosses;
      if (count && !await confirmLoss(count, "switch")) return null;
      if (versionOf(await state()) !== output.version) throw new Error("문서가 바뀌었어요. 다시 열어 주세요.");
      return output.bytes;
    }),
    async prepareSave({ signal } = {}) {
      return serial(async () => {
        checkAbort(signal);
        const output = await snapshot();
        checkAbort(signal);
        const count = Math.max(lossCount(output.contentLoss), pendingLosses) + importedLosses;
        await validateHwpxForSave(output.bytes, (data) => studio.kodocs("validate", { data }));
        checkAbort(signal);
        if (count && !await confirmLoss(count, "save", { signal })) { checkAbort(signal); return null; }
        checkAbort(signal);
        const current = await state();
        checkAbort(signal);
        if (versionOf(current) !== output.version) throw new Error("확인하는 사이에 문서가 바뀌었어요. 다시 저장해 주세요.");
        return { bytes: output.bytes, version: output.version };
      });
    },
    async markSaved(savedVersion, fileName, { signal } = {}) {
      return serial(() => withInputPaused(async () => {
        checkAbort(signal);
        if (!commitNoted) noteCommitted();
        const current = await state();
        checkAbort(signal);
        if (savedVersion !== undefined && versionOf(current) !== savedVersion) { await studio.kodocs("markChanged"); await refresh(); return false; }
        let saved = true;
        try {
          if (historySessions) {
            const result = await studio.kodocs("markSaved", { expectedVersion: savedVersion ?? versionOf(current), fileName });
            saved = result.saved;
          } else await studio.notifySaved(fileName);
        } finally {
          // 저장 통지를 보낸 뒤 취소가 도착해도 취소한 요청이 변경 표시·손실 확인을 지우지 않는다.
          if (signal?.aborted) { committedDirty = true; await studio.kodocs("markChanged"); await refresh(); checkAbort(signal); }
        }
        if (!saved) { await studio.kodocs("markChanged"); await refresh(); return false; }
        committedDirty = false;
        await refresh();
        checkAbort(signal);
        commitNoted = false;
        importedLosses = 0;
        pendingLosses = 0;
        return true;
      }));
    },
    noteCommitted,
    markChanged: () => serial(async () => { committedDirty = true; await studio.kodocs("markChanged"); await refresh(); }),
    runAi: (command, args = {}, { signal } = {}) => serial(async () => {
      checkAbort(signal);
      // 부탁을 받은 때 사람이 문서 밖 칸이나 rhwp의 창에서 치고 있었는지 (다시 싣고 나면 알 수 없다)
      const ownerAtStart = studio.element?.ownerDocument, activeAtStart = ownerAtStart?.activeElement;
      const typingElsewhere = (!!activeAtStart && activeAtStart !== studio.element && activeAtStart !== ownerAtStart.body) || !!innerFocusOutsideBody();
      const current = await snapshot();
      checkAbort(signal);
      if (isReadCommand(command)) return runCommand(current.doc, command, args);
      // 캐시를 고치지 않는다. 실패한 부탁이 다음 읽기에 섞이면 안 된다.
      const doc = current.doc.cloneForEdit();
      const result = runCommand(doc, command, args);
      if (!result.edited) return result;
      const next = doc.toBytes();
      await validateHwpxForSave(next, (data) => studio.kodocs("validate", { data }));
      checkAbort(signal);
      const check = await state();
      if (versionOf(check) !== current.version) throw new Error("문서가 바뀌어 AI 부탁을 멈췄어요. 다시 시도해 주세요.");
      const previous = record(current.bytes);
      await reload({ bytes: next, dirty: true }, current.version, previous, signal);
      // 교체와 취소 검사가 끝나야 앞선 native redo 갈래를 막는다. 실패한
      // AI 부탁의 rollback에는 previous에 저장한 원래 허용 수가 남는다.
      previous.nativeRedoLimit = 0;
      undoStack.push(previous);
      await trim(undoStack);
      await clearStack(redoStack);
      // 블록 번호가 있는 부탁은 본문 문단으로 옮긴다. 표·개체는 원래 화면 자리를 지킨다.
      // 초점은 옮기지 않는다: 사람이 창(누름틀 채우기·찾기·AI 창)에서 치던 중이면 그 글이 창 뒤 문서로 들어간다.
      // 다른 칸에 초점이 있으면 고친 문단으로 커서를 옮기지 않는다 (focusTarget은 초점도 가져간다)
      const index = Number(args.block ?? args.after ?? args.before) - 1;
      const element = studio.element;
      if (index >= 0 && element && !element.closest?.("[inert]") && !typingElsewhere) {
        const block = listBlocks(doc)[index];
        if (block?.kind === "paragraph" && !paragraphTables(block.p).length) {
          const paragraphs = elements(doc.sections[block.section].xml.root, "hp:p");
          await studio.focusTarget({ kind: "body_paragraph", section: block.section, paragraph: paragraphs.indexOf(block.p),
            charOffset: 0, length: Array.from(paragraphText(block.p)).length }).catch(() => {});
        }
      }
      return result;
    }),
    undo: (steps = 1, { signal } = {}) => serial(async () => { let count = 0; for (let i = 0; i < steps; i += 1) { checkAbort(signal); count += await history(undoStack, redoStack, "edit:undo"); } return count; }),
    redo: () => serial(() => history(redoStack, undoStack, "edit:redo")),
    command: (name, value) => serial(async () => {
      if (name === "insert:lineBreak" || name === "view:marginGuides" || name.startsWith("table:padding:")) {
        const result = await studio.kodocs(name === "insert:lineBreak" ? "lineBreak" : name === "view:marginGuides" ? "marginGuides" : "cellPadding", { value: name.startsWith("table:padding:") ? name.split(":").at(-1) : value });
        await refresh();
        return result;
      }
      if (["font", "size", "color", "format:highlight", "format:indent", "format:outdent"].includes(name)) {
        const result = await studio.kodocs("format", { name, value });
        await refresh();
        return result;
      }
      // 한글의 Ctrl+1~0: 스타일 목록의 n번째 스타일
      if (name === "style:index") {
        const style = shellLook?.styles?.[Number(value)];
        if (!style) return false;
        name = "style"; value = style.id;
      }
      const id = COMMANDS[name];
      if (!id) return false;
      // 표 크기 없이 부르면(메뉴·도구 상자의 '표 만들기…') 한글처럼 상세 창을 연다 (패치 043).
      // rhwp의 크기 고르기 칸은 단추 자리를 몰라 문서 한가운데에 뜨므로, 크기 고르기는 바깥 틀 단추 아래에서 한다.
      const params = name === "insert:table" ? value || { detail: true } : name === "style" ? { styleId: value } : name === "lineSpacing" ? { value } : undefined;
      const result = await studio.commands.execute(id, params, { allowDialog: true });
      if (result.ok === false && result.reason !== "disabled") throw new Error(result.message || "지금은 이 명령을 실행할 수 없어요.");
      await refresh();
      return result;
    }),
    /** 그림 바이트를 커서 자리에 글자처럼 넣고 고른다 (rhwp 패치 041, 차트 PNG 등). 못 넣으면 { ok: false, message } */
    insertImage: (data, name = "그림") => serial(async () => {
      const result = await studio.kodocs("insertImage", { data, ext: "png", name });
      await refresh();
      return result;
    }),
    focus: () => { studio.element?.contentWindow?.focus(); return studio.kodocs("focus"); },
    layoutInfo: async () => `화면 배치: ${(await state()).pageCount}쪽 (rhwp 미리보기 기준)`,
    destroy() { destroyed = true; clearInterval(timer); offStateChanged?.(); offHostCommand?.(); listeners.clear(); lookListeners.clear(); cached = null; clearStack(undoStack); clearStack(redoStack); studio.destroy(); },
  };
  const offHostCommand = studio.onHostCommand?.((payload) => {
    const command = payload?.command;
    if (command === "edit:undo") adapter.undo().catch(onError);
    else if (command === "edit:redo") adapter.redo().catch(onError);
  });
  try { await syncHostHistory(); }
  catch (error) { clearInterval(timer); offStateChanged?.(); offHostCommand?.(); throw error; }
  return adapter;
};
