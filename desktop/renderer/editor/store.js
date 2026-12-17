// 문서 하나의 보관소: 편집기 노드는 원래 XML 대신 열쇠만 들고, XML은 여기에 둔다 (형식마다 같은 짜임).

/** 열쇠 → 값 */
export const createStore = () => {
  let serial = 0;
  const map = new Map();
  const store = {
    put(value) {
      serial += 1;
      const key = `x${serial}`;
      map.set(key, value);
      return key;
    },
    get: (key) => (key ? map.get(key) : undefined),
    // HWPX: 구역마다 첫 문단에 있어야 하는 용지 설정 (지워지면 저장할 때 되살린다)
    sectionSettings: [],
    checkpoint: () => ({ serial, sectionSettings: store.sectionSettings.slice() }),
    rollback(checkpoint) {
      while (serial > checkpoint.serial) { map.delete(`x${serial}`); serial -= 1; }
      store.sectionSettings = checkpoint.sectionSettings.slice();
    },
  };
  return store;
};
