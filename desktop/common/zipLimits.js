// 압축 폭탄 막기: 작은 zip이 수백 MB~GB로 풀려 메모리를 먹고 탭·MCP가 죽는 것을 푸는 도중에 끊는다.
export const MAX_ENTRY_BYTES = 256 * 1024 * 1024;
export const MAX_TOTAL_BYTES = 512 * 1024 * 1024;

// 한계: zip 중앙 디렉터리에 적힌 크기를 믿는다. 실수로 연 큰 파일·정직한 압축 폭탄은 막지만, 헤더 크기를 작게 속인 악의적 zip까지는 막지 못한다.
/** fflate unzipSync의 filter와 결과 확인. 한도를 넘으면 unzipSync가 던지고, exceeded()가 그 이유였는지 알려 준다. */
export const unzipLimits = ({ maxEntry = MAX_ENTRY_BYTES, maxTotal = MAX_TOTAL_BYTES } = {}) => {
  let total = 0, over = false;
  return {
    filter: (file) => {
      total += file.originalSize;
      if (file.originalSize > maxEntry || total > maxTotal) { over = true; throw new Error("zip 크기 한도를 넘었어요."); }
      return true;
    },
    exceeded: () => over,
  };
};
