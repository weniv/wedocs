// 앱의 특권 출처 하나만 더 허용한다. file:과 불투명 출처는 받지 않는다.
export function studioOrigin(url) {
  if (url.protocol === 'http:' || url.protocol === 'https:') return url.origin;
  if (url.protocol === 'wenote-kodocs:' && url.host === 'app' && !url.username && !url.password) return 'wenote-kodocs://app';
  throw new Error('Studio requires HTTP(S) or the kodocs app origin');
}
export function isUsableParentOrigin(origin) {
  if (!origin || origin === 'null') return false;
  try { return studioOrigin(new URL(origin)) === origin; } catch { return false; }
}
