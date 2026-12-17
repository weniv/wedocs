// 입력이 잠잠할 때 보관한다. 큰 문서도 건너뛰지 않고, 오래 걸린 만큼 다음 간격을 늘린다.
export const startDocumentBackup = ({ getEditor, getChanges, write, now = () => performance.now(), timers = globalThis }) => {
  let disposed = false, writing = false, saved = -1, seen = getChanges();
  let quietSince = now(), unsavedSince = quietSince, nextAt = 0;
  const tick = async () => {
    const changed = getChanges(), current = now();
    if (changed !== seen) {
      if (seen === saved) unsavedSince = current;
      seen = changed; quietSince = current;
    }
    const editor = getEditor();
    const overdue = current - unsavedSince >= 60000;
    if (disposed || writing || !editor?.dirty || (editor.busy && !overdue) || changed === saved || (!overdue && current - quietSince < 5000) || current < nextAt) return;
    writing = true;
    const began = now();
    try {
      const bytes = await (editor.backupBytes ? editor.backupBytes() : editor.toBytes());
      if (!disposed && editor === getEditor() && editor.dirty) {
        await write({ bytes, format: editor.format });
        saved = changed;
      }
    } catch {
      // 다음 간격에 재시도한다. 앞선 보관본은 지우지 않는다.
    } finally {
      nextAt = now() + Math.max(30000, Math.min(300000, (now() - began) * 20));
      writing = false;
    }
  };
  const timer = timers.setInterval(tick, 1000);
  return () => { disposed = true; timers.clearInterval(timer); };
};
