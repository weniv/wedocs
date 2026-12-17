// 파일에 쓴 snapshot과 지금 편집 중인 문서를 구분한다.
// 저장 창·디스크 쓰기를 기다리는 동안 입력하거나 다른 문서를 열 수 있다.
const checkAbort = (signal) => { if (signal?.aborted) throw new DOMException("AI 부탁을 취소했어요.", "AbortError"); };

export const saveCurrentDocument = async ({ getEditor, write, onCommitted = () => {}, onSaved = () => {}, signal }) => {
  checkAbort(signal);
  const editor = getEditor();
  if (!editor) return null;
  const snapshot = await editor.prepareSave({ signal });
  checkAbort(signal);
  if (!snapshot || editor !== getEditor()) return null;
  const result = await write({ bytes: snapshot.bytes, format: editor.format });
  // 실제로 쓴 경로·이름은 취소 후에도 일치시킨다. 변경 없음 표시와 성공 알림은 아래 취소 검사를 통과해야 한다.
  if (result && !result.error && editor === getEditor()) {
    editor.noteCommitted?.(snapshot.version);
    onCommitted(result);
  }
  // 디스크 commit 뒤 취소는 되돌릴 수 없지만, 취소한 요청이 현재 문서를 깨끗한 상태로 바꾸지는 않는다.
  checkAbort(signal);
  if (!result || result.error) return result;
  if (editor !== getEditor()) return { ...result, pendingChanges: true };
  const wasDirty = !!editor.dirty;
  const preserveCancelled = async () => {
    if (!signal?.aborted) return;
    if (wasDirty && editor === getEditor()) await editor.markChanged();
    checkAbort(signal);
  };
  let clean = false, warning;
  try { clean = await editor.markSaved(snapshot.version, result.name, { signal }); }
  catch (error) { await preserveCancelled(); warning = error.message || String(error); }
  await preserveCancelled();
  if (editor !== getEditor()) return { ...result, pendingChanges: true };
  onSaved(result);
  return { ...result, pendingChanges: clean === false || !!editor.dirty, ...(warning ? { warning } : {}) };
};
