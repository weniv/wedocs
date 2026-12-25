// rhwp가 그린 쪽 SVG 글을 인쇄에 맞게 다듬는다. DOM을 쓰지 않아 Node 시험에서도 돈다.

// 자리를 글자마다 줘도 모양이 달라지지 않는 글자만 모은다. 앞뒤 글자와 이어 그리는 글자
// (결합 문자·옛한글 자모·아랍 글자 등)와 이모지는 원래대로 하나씩 둔다.
const PLAIN = /^(?:[!-%'-;=?-~\u00A1-\u00AC\u00AE-\u02AF\u2010-\u2027\u2030-\u205E\u20A0-\u20BF\u2100-\u22FF\u2460-\u25FF\u3001-\u3029\u3030-\u303D\u3041-\u3096\u309B-\u30FF\u3131-\u318E\u3200-\u33FF\u3400-\u4DBF\u4E00-\u9FFF\uAC00-\uD7A3\uF900-\uFAFF\uFF01-\uFFE6]|&(?:lt|gt|amp|quot|apos);)$/;
const TEXT = /<text x="(-?[\d.]+)" y="(-?[\d.]+)"([^<>]*)>([^<]*)<\/text>/g;

/**
 * 같은 줄·같은 모양으로 이어지는 글자를 <text> 하나로 모은다.
 * rhwp는 글자마다 <text>를 내고 글꼴 목록(약 450자)을 되풀이해, 100쪽이 넘으면 인쇄 화면이 수십 MB가 된다.
 * 글자 자리는 x 목록으로 그대로 준다. 폭을 맞춘 글자(textLength)는 건드리지 않는다.
 */
export const compactText = (svg) => {
  const out = [];
  let last = 0, run = null;
  const flush = () => {
    if (!run) return;
    out.push(`<text x="${run.xs.join(" ")}" y="${run.y}"${run.attrs}>${run.text}</text>`);
    run = null;
  };
  for (const match of svg.matchAll(TEXT)) {
    const [whole, x, y, attrs, text] = match;
    const between = svg.slice(last, match.index);
    const plain = PLAIN.test(text) && !/textLength|transform|rotate/.test(attrs);
    if (run && plain && run.y === y && run.attrs === attrs && !between.trim()) {
      run.xs.push(x);
      run.text += text;
    } else {
      flush();
      out.push(between);
      if (plain) run = { xs: [x], y, attrs, text };
      else out.push(whole);
    }
    last = match.index + whole.length;
  }
  flush();
  out.push(svg.slice(last));
  return out.join("");
};

/**
 * 쪽마다 같은 이름(cell-clip-9 …)을 쓰는 정의에 쪽 이름을 붙인다.
 * 여러 쪽을 한 화면에 모으면 url(#이름)이 맨 앞 쪽의 정의를 가리켜, 뒤쪽 칸이 앞쪽 칸 크기로 잘린다.
 */
export const scopeIds = (svg, prefix) => {
  if (!/\sid="/.test(svg)) return svg;
  return svg
    .replace(/(\sid=")([^"]+)"/g, (_, head, id) => `${head}${prefix}${id}"`)
    .replace(/url\(#([^)"']+)\)/g, (_, id) => `url(#${prefix}${id})`)
    .replace(/(\s(?:xlink:)?href=")#([^"]+)"/g, (_, head, id) => `${head}#${prefix}${id}"`);
};

/** 문서에 든 실행 코드나 바깥 자료일 수 있는 것이 하나라도 보이면 true. 그때만 DOM을 모두 훑어 지운다. */
export const needsCleaning = (svg) =>
  /<(?:[\w-]+:)?(?:script|foreignObject|iframe|object|embed|a|style|animate\w*|set|handler)[\s>/]/i.test(svg)
  || /\son\w+\s*=/i.test(svg)
  || /href\s*=\s*(?!"(?:#|data:image\/(?:png|jpeg|gif|webp|bmp);))/i.test(svg)
  || /url\(\s*(?!#[\w.-]+\))/i.test(svg)
  || /<!|&#/.test(svg);
