// 문서 점검: 규칙으로 분명히 셀 수 있는 것만 본다 (날짜의 요일, 금액의 한글 표기, 표의 셈, 번호 순서, 공문 표기).
// 앱 안에는 AI가 없다. 이 결과는 AI가 쓴 글을 스스로 되짚어 보는 데 쓴다(check_document, 스킬의 마지막 단계).
// 맞춤법·사실은 여기서 보지 않는다. 확실하지 않은 것은 '확인'으로 나누고, 틀렸다고 말하지 않는다.
//
// 공문 표기의 근거: 「행정업무의 운영 및 혁신에 관한 규정」 제7조(날짜·시각),
// 같은 규정 시행규칙 제2조(항목 기호·금액)·제4조(붙임·끝 표시). 보고서 기준은 행정안전부 'AI 친화적 문서'(2026. 8.).

/** 점검 기준: general 어느 문서나, official 공문·기안문, report 행정 보고서 */
export const CHECK_STYLES = { general: "일반 문서", official: "공문·기안문", report: "행정 보고서" };

const WEEKDAYS = "일월화수목금토";
const DAY_MS = 86400000;
const pad = (value) => String(value).padStart(2, "0");
const isoOf = ({ year, month, day }) => `${year}-${pad(month)}-${pad(day)}`;
const validDate = ({ year, month, day }) => {
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCMonth() === month - 1 && date.getUTCDate() === day ? date : null;
};

// ── 날짜·시각 ─────────────────────────────────────────────────────────

const WEEKDAY = "(?:\\s*\\(\\s*([일월화수목금토])(?:요일)?\\s*[,)]|\\s+([일월화수목금토])요일)";
const FULL_DATE = `((?:19|20)\\d{2})\\s*(?:[.\\-/]|년)\\s*(\\d{1,2})\\s*(?:[.\\-/]|월)\\s*(\\d{1,2})(?!\\d)\\s*(?:\\.|일)?`;
const SHORT_DATE = `(?<![\\d.])(\\d{1,2})\\s*(?:\\.|월)\\s*(\\d{1,2})(?!\\d)\\s*(?:\\.|일)`;
const DATES = new RegExp(`${FULL_DATE}(?:${WEEKDAY})?|${SHORT_DATE}(?:${WEEKDAY})?`, "g");

/** 글 속 날짜들. 해가 없는 날짜(3. 6.)는 같은 문단의 앞 날짜에서 해를 물려받는다 */
const datesIn = (text) => {
  const out = [];
  let year = null, previous = null;
  for (const match of text.matchAll(DATES)) {
    const full = match[1] !== undefined;
    if (!full && year === null) continue;
    const date = { year: full ? Number(match[1]) : year, month: Number(full ? match[2] : match[6]), day: Number(full ? match[3] : match[7]),
      weekday: (full ? match[4] || match[5] : match[8] || match[9]) || null, text: match[0].trim(), start: match.index, end: match.index + match[0].length, full };
    // '2026. 12. 30.~1. 2.'처럼 해를 넘기는 기간
    if (!full && previous && date.month < previous.month && /^\s*[~∼〜～-]\s*$/.test(text.slice(previous.end, date.start))) date.year += 1;
    if (date.month > 12 || date.month < 1 || date.day < 1 || date.day > 31) {
      if (full) out.push({ ...date, invalid: true });
      continue;
    }
    year = date.year;
    previous = date;
    out.push(date);
  }
  return out;
};

const checkDates = (text, report) => {
  const dates = datesIn(text);
  dates.forEach((date, index) => {
    const when = date.invalid ? null : validDate(date);
    if (!when) return report("error", "날짜", `'${date.text}' — 없는 날짜예요.`);
    const actual = WEEKDAYS[when.getUTCDay()];
    if (date.weekday && date.weekday !== actual) report("error", "요일", `'${date.text}' — ${isoOf(date)}은 ${actual}요일이에요.`);
    const before = dates[index - 1], earlier = before && !before.invalid ? validDate(before) : null;
    if (earlier && /^\s*[~∼〜～]\s*$/.test(text.slice(before.end, date.start)) && when - earlier < -DAY_MS / 2)
      report("error", "기간", `'${text.slice(before.start, date.end).trim()}' — 끝나는 날이 시작하는 날보다 앞이에요.`);
    return undefined;
  });
  for (const match of text.matchAll(/(?<![\d:])(\d{1,2}):(\d{2})(?![\d:])(?:\s*[~∼〜～-]\s*(\d{1,2}):(\d{2})(?![\d:]))?/g)) {
    const times = [[match[1], match[2]], ...(match[3] ? [[match[3], match[4]]] : [])].map(([hour, minute]) => [Number(hour), Number(minute)]);
    // '3:40' 같은 비율·점수와 헷갈리지 않게 시각 범위이거나 24시 꼴일 때만 본다
    if (times.length === 2 && times.some(([hour, minute]) => hour > 24 || minute > 59)) report("error", "시각", `'${match[0]}' — 없는 시각이에요.`);
    else if (times.length === 2 && times[1][0] * 60 + times[1][1] <= times[0][0] * 60 + times[0][1] && !/다음\s*날|익일/.test(text))
      report("check", "시각", `'${match[0]}' — 끝나는 시각이 시작하는 시각보다 앞이에요.`);
  }
};

// ── 금액 ──────────────────────────────────────────────────────────────

const DIGITS = { 영: 0, 공: 0, 일: 1, 이: 2, 삼: 3, 사: 4, 오: 5, 육: 6, 칠: 7, 팔: 8, 구: 9 };
const SMALL = { 십: 10, 백: 100, 천: 1000 };
const LARGE = { 만: 1e4, 억: 1e8, 조: 1e12 };

/** 한글 수 → 숫자 ("일십일만삼천오백육십" → 113560). 읽을 수 없으면 null */
export const koreanNumber = (text) => {
  const source = String(text).replace(/\s+/g, "");
  if (!source) return null;
  let total = 0, section = 0, digit = null;
  for (const char of source) {
    if (Object.hasOwn(DIGITS, char)) {
      if (digit !== null) return null;
      digit = DIGITS[char];
    } else if (Object.hasOwn(SMALL, char)) {
      section += (digit ?? 1) * SMALL[char];
      digit = null;
    } else if (Object.hasOwn(LARGE, char)) {
      section += digit ?? 0;
      total += (section || 1) * LARGE[char];
      section = 0;
      digit = null;
    } else return null;
  }
  return total + section + (digit ?? 0);
};

/** 숫자 → 공문 금액의 한글 표기 (113560 → "일십일만삼천오백육십") */
export const numberToKorean = (value) => {
  if (!Number.isSafeInteger(value) || value < 0 || value >= 1e16) return null;
  if (!value) return "영";
  const names = ["", "일", "이", "삼", "사", "오", "육", "칠", "팔", "구"], small = ["", "십", "백", "천"], large = ["", "만", "억", "조"];
  let out = "";
  for (let part = 3; part >= 0; part -= 1) {
    const four = Math.floor(value / 10 ** (part * 4)) % 10000;
    if (!four) continue;
    for (let place = 3; place >= 0; place -= 1) {
      const digit = Math.floor(four / 10 ** place) % 10;
      if (digit) out += names[digit] + small[place];
    }
    out += large[part];
  }
  return out;
};

const checkMoney = (text, report, { official }) => {
  // 괄호 안은 짧게 떼어 낸 뒤 공백을 빼고 본다 (긴 공백에서 정규식이 되풀이해 앱이 멈추지 않게)
  for (const match of text.matchAll(/(\d[\d,]*)\s{0,3}원\s{0,3}(?:정\s{0,3})?[(（]([^()（）]{1,60})[)）]/g)) {
    const inner = /^(?:일금|금)?([일이삼사오육칠팔구십백천만억조영공]+)원정?$/.exec(match[2].replace(/\s+/g, ""));
    if (!inner) continue;
    const number = Number(match[1].replace(/,/g, "")), written = koreanNumber(inner[1]);
    if (written !== null && written !== number) report("error", "금액", `'${match[0]}' — 숫자와 한글이 달라요. ${number.toLocaleString("en-US")}원은 '${numberToKorean(number)}원'이에요.`);
  }
  for (const match of text.matchAll(/(?<![\d.,])(\d+(?:,\d+)+)(?![\d,])\s*(?:원|천원|만원|백만원|명|개|부|건)/g)) {
    // '1, 2, 3개'처럼 늘어놓은 수는 쉼표 자리가 틀린 것이 아니다
    const groups = match[1].split(",").slice(1), money = /원$/.test(match[0]);
    if (!/^\d{1,3}(?:,\d{3})+$/.test(match[1]) && groups.some((group) => (money ? group.length > 1 : group.length === 3))) report("error", "쉼표", `'${match[0]}' — 쉼표 자리가 맞지 않아요 (세 자리마다 찍어요).`);
  }
  if (!official) return;
  for (const match of text.matchAll(/(?<![가-힣])금\s*(\d[\d,]*)\s*원(?!\s*(?:정\s*)?[(（])/g)) {
    const number = Number(match[1].replace(/,/g, "")), korean = numberToKorean(number);
    if (korean) report("check", "금액", `'${match[0]}' — 공문에서는 숫자 뒤 괄호에 한글로도 적어요: 금${number.toLocaleString("en-US")}원(금${korean}원)`);
  }
};

// ── 번호 순서 ─────────────────────────────────────────────────────────

const HANGUL_ORDER = "가나다라마바사아자차카타파하";
const ROMAN = "ⅠⅡⅢⅣⅤⅥⅦⅧⅨⅩ";
const CIRCLED = "①②③④⑤⑥⑦⑧⑨⑩⑪⑫⑬⑭⑮";
const CIRCLED_HANGUL = "㉮㉯㉰㉱㉲㉳㉴㉵㉶㉷㉸㉹㉺㉻";
/** 시행규칙 제2조의 차례. 로마 숫자는 보고서의 큰 제목이라 맨 위에 둔다 */
const MARKERS = [
  { name: "Ⅰ.", test: /^([ⅠⅡⅢⅣⅤⅥⅦⅧⅨⅩ])\s*\.?\s/, order: (value) => ROMAN.indexOf(value) + 1, show: (n) => `${ROMAN[n - 1]}.` },
  { name: "1.", test: /^(\d{1,2})\.\s+(?!\d{1,2}\s*\.)/, order: Number, show: (n) => `${n}.` },
  { name: "가.", test: /^([가나다라마바사아자차카타파하])\.\s/, order: (value) => HANGUL_ORDER.indexOf(value) + 1, show: (n) => `${HANGUL_ORDER[n - 1]}.` },
  { name: "1)", test: /^(\d{1,2})\)\s/, order: Number, show: (n) => `${n})` },
  { name: "가)", test: /^([가나다라마바사아자차카타파하])\)\s/, order: (value) => HANGUL_ORDER.indexOf(value) + 1, show: (n) => `${HANGUL_ORDER[n - 1]})` },
  { name: "(1)", test: /^\((\d{1,2})\)\s/, order: Number, show: (n) => `(${n})` },
  { name: "(가)", test: /^\(([가나다라마바사아자차카타파하])\)\s/, order: (value) => HANGUL_ORDER.indexOf(value) + 1, show: (n) => `(${HANGUL_ORDER[n - 1]})` },
  { name: "①", test: /^([①②③④⑤⑥⑦⑧⑨⑩⑪⑫⑬⑭⑮])/, order: (value) => CIRCLED.indexOf(value) + 1, show: (n) => CIRCLED[n - 1] },
  { name: "㉮", test: /^([㉮㉯㉰㉱㉲㉳㉴㉵㉶㉷㉸㉹㉺㉻])/, order: (value) => CIRCLED_HANGUL.indexOf(value) + 1, show: (n) => CIRCLED_HANGUL[n - 1] },
];
const ATTACHMENT = /^\s*붙\s*임\s*(?:[:：]\s*)?/;

/** 글머리 번호: { level, number } 또는 null */
const markerOf = (text) => {
  for (const [level, marker] of MARKERS.entries()) {
    const match = marker.test.exec(`${text} `);
    // '0)'·'00.'은 아직 정하지 않은 번호 자리다
    if (match) return marker.order(match[1]) > 0 ? { level, number: marker.order(match[1]) } : null;
  }
  return null;
};

const checkNumbering = (blocks, add, { official }) => {
  let last = [], first = [];
  /** from 단계부터 아래 목록이 끝났다. 공문에서 항목이 하나뿐이면 번호를 붙이지 않는다 (시행규칙 제2조) */
  const close = (from) => {
    for (let level = from; official && level < last.length; level += 1)
      if (last[level] === 1 && first[level]) add(first[level], "check", "항목 번호", `'${MARKERS[level].show(1)}' 항목이 하나뿐이에요. 항목이 하나면 번호를 붙이지 않아요.`);
  };
  for (const block of blocks) {
    if (block.kind !== "text") continue;
    for (const line of block.text.split("\n")) {
      const attached = ATTACHMENT.test(line);
      // 붙임의 1. 2.는 본문 번호와 따로 센다
      if (attached) { close(0); last = []; first = []; }
      const marker = markerOf(line.replace(ATTACHMENT, "").trim());
      if (!marker) continue;
      const { level, number } = marker, before = last[level], { show } = MARKERS[level];
      // 번호가 되돌아가면(3. → 1.·2.) 새 목록이 시작된 것으로 보고 넘어간다
      if (before !== undefined && number !== 1 && (number === before || number > before + 1))
        add(block.block, number === before ? "error" : "check", "번호", number === before ? `'${show(number)}' 번호가 두 번 이어져요.` : `'${show(before)}' 다음에 바로 '${show(number)}' 항목이 나와요. 번호를 건너뛰었거나 항목이 빠졌는지 봐 주세요.`);
      if (official && !attached && level > 1 && number === 1 && last[level - 1] === undefined && last.slice(0, level - 1).some((value) => value !== undefined))
        add(block.block, "check", "항목 차례", `'${show(1)}' 앞 단계는 '${MARKERS[level - 1].name}'이에요 (1. → 가. → 1) → 가) → (1) → (가) → ① → ㉮).`);
      close(number === 1 ? level : level + 1);
      first[level] = number === 1 ? block.block : null;
      last[level] = number;
      last.length = level + 1;
    }
  }
  close(0);
};

// ── 표의 셈 ───────────────────────────────────────────────────────────

/** 칸 글 → 수. 비었거나 '-'이면 0이 아니라 undefined, 수가 아니면 null */
const cellNumber = (text) => {
  const value = String(text ?? "").replace(/\s+/g, "");
  if (!value || /^[-–—]$/.test(value)) return undefined;
  const match = /^(?:금|₩|￦)?([△▲-]?)(\d{1,3}(?:,\d{3})+|\d+)(\.\d+)?(?:원|천원|만원|백만원|명|개|회|시간|일|부|권|건|식|대|인|매|장|박|팀|차시)?$/.exec(value);
  return match ? (match[1] ? -1 : 1) * Number(`${match[2].replace(/,/g, "")}${match[3] || ""}`) : null;
};
const TOTAL = /^(?:합계|총계|총합계|계|총액|총합)(?:\(.*\))?$/;
const SUBTOTAL = /^소계/;
// 더하기만으로 합계가 나오지 않는 표
const ADJUSTED = /부가세|부가가치세|VAT|세액|할인|공제|절사|차감/i;
const FACTOR = /^(?:수량|인원|횟수|회수|일수|시간|시간수|시수|개수|기간|명수|차시)(?:\(.*\))?$/;
const UNIT_PRICE = /^단가(?:\(.*\))?$/;
const AMOUNT = /^(?:금액|합계|소계|예산|예산액|소요액|소요예산|산출액|공급가액)(?:\(.*\))?$/;
const format = (value) => value.toLocaleString("en-US");

const checkTable = (block, add) => {
  const grid = new Map();
  const at = (row, col) => grid.get(`${row},${col}`);
  let rowCount = 0, colCount = 0;
  for (const cell of block.cells) {
    grid.set(`${cell.row},${cell.col}`, cell);
    rowCount = Math.max(rowCount, cell.row + cell.rowSpan);
    colCount = Math.max(colCount, cell.col + cell.colSpan);
  }
  const textAt = (row, col) => (at(row, col)?.text ?? "").replace(/\s+/g, "");
  const where = (row, col) => `표 ${block.table} (${row + 1},${col + 1})`;
  const columns = [...Array(colCount).keys()];
  const heads = columns.map((col) => textAt(0, col));
  const labelOf = (row) => columns.map((col) => textAt(row, col)).find(Boolean) || "";
  // 첫 줄에 수가 있으면 열 제목이 없는 표다
  const headless = columns.some((col) => typeof cellNumber(heads[col]) === "number" && /\d{2}|^\d$/.test(heads[col]) && !/(?:년|월|분기|차|호|회)$/.test(heads[col]) && !/^(?:19|20)\d{2}$/.test(heads[col])) && !TOTAL.test(labelOf(0));
  const rows = [...Array(rowCount).keys()].slice(headless ? 0 : 1);
  const total = (row) => TOTAL.test(labelOf(row)), subtotal = (row) => SUBTOTAL.test(labelOf(row));

  // 한 줄의 셈: 수량 × 단가 = 금액
  const prices = columns.filter((col) => UNIT_PRICE.test(heads[col])), amounts = columns.filter((col) => AMOUNT.test(heads[col])), factors = columns.filter((col) => FACTOR.test(heads[col]));
  const taxed = heads.some((head) => ADJUSTED.test(head));
  if (prices.length === 1 && amounts.length === 1 && factors.length && !taxed) {
    for (const row of rows) {
      if (total(row) || subtotal(row)) continue;
      const values = [...factors, prices[0]].map((col) => cellNumber(textAt(row, col))).filter((value) => value !== undefined), amount = cellNumber(textAt(row, amounts[0]));
      if (values.length < 2 || values.includes(null) || typeof amount !== "number") continue;
      const product = values.reduce((result, value) => result * value, 1);
      // 금액만 천원·백만원 단위인 표는 같은 비율이면 맞는 것으로 본다
      if ([1, 1e3, 1e4, 1e6].some((unit) => Math.abs(product / unit - amount) < 1)) continue;
      // 인원·시간처럼 곱할 칸이 둘 넘으면 단가가 무엇의 값인지 알 수 없다
      add(block.block, factors.length > 1 ? "check" : "error", "셈", `${where(row, amounts[0])} '${textAt(row, amounts[0])}' — ${values.map(format).join(" × ")} = ${format(product)}`);
    }
  }

  // 합계: 합계 줄이 맨 위(계를 먼저 적는 예산표)거나 맨 아래인 표
  const totals = rows.filter(total);
  if (totals.length !== 1 || rows.some((row) => ADJUSTED.test(labelOf(row)))) return;
  const [totalRow] = totals;
  const body = rows.filter((row) => row !== totalRow);
  for (const col of columns) {
    if (UNIT_PRICE.test(heads[col]) || /%|비율|율\)?$|평균|번호|순번|연번/.test(heads[col])) continue;
    const expected = cellNumber(textAt(totalRow, col));
    if (typeof expected !== "number") continue;
    const values = body.map((row) => ({ row, sub: subtotal(row), value: cellNumber(textAt(row, col)) }));
    if (values.some((item) => item.value === null)) continue;
    const items = values.filter((item) => !item.sub && item.value !== undefined), subs = values.filter((item) => item.sub && item.value !== undefined);
    const sum = (list) => list.reduce((result, item) => result + item.value, 0);
    if (items.length < 2 && subs.length < 2) continue;
    const close = (a, b) => Math.abs(a - b) < 0.001;
    if (items.length >= 2 ? !close(sum(items), expected) && !(subs.length && close(sum(subs), expected)) : !close(sum(subs), expected))
      add(block.block, "error", "셈", `${where(totalRow, col)} 합계 '${textAt(totalRow, col)}' — ${totalRow === rows[0] ? "아래" : "위"} 칸의 합은 ${format(items.length >= 2 ? sum(items) : sum(subs))}`);
  }
};

// ── 채우지 않은 자리 ──────────────────────────────────────────────────

const PLACEHOLDERS = [
  // 이름을 가린 '김○○'은 일부러 쓴 것이다
  /(?<!(?:^|[^가-힣])[가-힣])[○◯〇△●]{2,}/g,
  /(?<![\d.,:-])0{2}\s*[월일시](?![가-힣\d])/g,
  /\[[^[\]]*(?:입력|기재|작성|기관명|이름|날짜|확인 필요|추후)[^[\]]*\]/g,
  /_{4,}/g,
  /\b(?:TBD|TODO|XXX+)\b/g,
];
const checkPlaceholders = (text, report) => {
  const found = new Set();
  for (const pattern of PLACEHOLDERS) for (const match of text.matchAll(pattern)) found.add(match[0]);
  if (found.size) report("check", "빈자리", `${[...found].slice(0, 4).map((item) => `'${item}'`).join(", ")} — 아직 채우지 않은 자리 같아요.`);
};

// ── 공문 표기 ─────────────────────────────────────────────────────────

const checkOfficialText = (text, report) => {
  for (const match of text.matchAll(/(?<![\d\w/.-])((?:19|20)\d{2})(\s*년\s*|-|\/|\.\s*)(\d{1,2})(\s*월\s*|-|\/|\.\s*)(\d{1,2})(?!\d)(\s*일|\.)?/g)) {
    // 문서번호 2026-3-5는 날짜가 아니다
    if (/(?:번호|제)\s{0,3}[:：]?\s{0,3}$/.test(text.slice(Math.max(0, match.index - 10), match.index))) continue;
    const [raw, year, , month, , day] = match, right = `${year}. ${Number(month)}. ${Number(day)}.`;
    if (raw !== right) report("check", "날짜 표기", `'${raw.trim()}' → '${right}'`);
  }
  for (const match of text.matchAll(/(오전|오후)\s*(\d{1,2})\s*(?:시(?:\s*(\d{1,2})\s*분|\s*(반))?|:(\d{2}))/g)) {
    const hour = (Number(match[2]) % 12) + (match[1] === "오후" ? 12 : 0), minute = match[4] ? 30 : Number(match[3] ?? match[5] ?? 0);
    report("check", "시각 표기", `'${match[0]}' → '${pad(hour)}:${pad(minute)}'`);
  }
  if (/^\s*붙\s*임\s*[:：]/.test(text)) report("check", "붙임", "'붙임' 뒤에는 쌍점(:) 없이 한 글자(두 칸)를 띄워요.");
};

/** 기안문의 붙임·끝 표시 (시행규칙 제4조) */
const checkClosing = (blocks, add) => {
  const texts = blocks.filter((block) => block.kind === "text" && block.text.trim());
  const isDraft = texts.some((block) => /^\s*수\s*신(?:\s|자|:|$)/.test(block.text));
  const closing = texts.filter((block) => /(?:^|[\s.)])끝\s*\.?\s*$/.test(block.text));
  const blank = blocks.some((block) => (block.kind === "text" ? block.text : block.cells.map((cell) => cell.text).join("\n")).includes("이하 빈칸"));
  const attachmentAt = texts.findIndex((block) => ATTACHMENT.test(block.text) && /[\d가-힣]/.test(block.text.replace(ATTACHMENT, "")));
  if (closing.length && blank) add(closing[0].block, "check", "끝 표시", "'이하 빈칸'과 '끝'을 함께 쓰지 않아요. 표 중간에서 끝나면 '이하 빈칸'만, 아니면 '끝'만 써요.");
  if (isDraft && !closing.length && !blank) add(null, "check", "끝 표시", "본문(붙임이 있으면 붙임)이 끝난 글자에서 한 글자(두 칸) 띄우고 '끝.'을 적어요.");
  for (const block of closing) {
    const match = /(\S)(\s*)끝\s*\.?\s*$/.exec(block.text);
    if (match && match[2].length !== 2) add(block.block, "check", "끝 표시", "'끝.' 앞은 한 글자(두 칸)를 띄워요.");
  }
  if (attachmentAt >= 0 && closing.length && texts.indexOf(closing.at(-1)) < attachmentAt) add(closing.at(-1).block, "error", "끝 표시", "붙임이 있으면 '끝.'은 붙임의 마지막에 적어요.");
  if (attachmentAt < 0) return;
  for (const block of texts.slice(attachmentAt)) {
    const first = block === texts[attachmentAt], body = block.text.replace(ATTACHMENT, "").trim();
    if (!first && !/^\d{1,2}\.\s/.test(body)) break;
    if (!/\d+\s*(?:부|매|장|개|식|권|점|쪽)/.test(body)) add(block.block, "check", "붙임", `'${body.slice(0, 30)}' — 붙임은 이름과 수량을 함께 적어요 (예: 1부.).`);
  }
};

const checkReportTables = (blocks, add) => {
  const untitled = [];
  blocks.forEach((block, index) => {
    if (block.kind !== "table") return;
    if (block.cells.some((cell) => cell.nested)) add(block.block, "check", "표 안의 표", `표 ${block.table} — 칸 안에 또 표가 있어요. 표를 나누면 사람도 AI도 읽기 쉬워요.`);
    const rows = new Set(block.cells.map((cell) => cell.row)).size, cols = new Set(block.cells.map((cell) => cell.col)).size;
    if (rows < 3 || cols < 2) return;
    // insert_design 일정표(● 로 기간을 표시한 표)는 제목 칸이 이미 있어 표 제목 점검에서 뺀다
    // 둘째 행부터 첫 열 밖의 칸이 모두 "●"나 빈 칸이어야 한다 (●를 표시로 쓴 비교표·평가표는 글이 섞여 있어 그대로 점검한다)
    const top = Math.min(...block.cells.map((cell) => cell.row)), grid = block.cells.filter((cell) => cell.row > top && cell.col > 0);
    if (grid.some((cell) => cell.text === "●") && grid.every((cell) => cell.text === "●" || !cell.text.trim())) return;
    const before = blocks.slice(Math.max(0, index - 2), index).filter((item) => item.kind === "text" && item.text.trim()).map((item) => item.text);
    if (![block.caption, ...before].some((text) => /표\s*\d+/.test(text || ""))) untitled.push(block);
  });
  // 표가 많은 문서에서 같은 말이 되풀이되지 않게 한 번에 알린다
  if (untitled.length) add(untitled[0].block, "check", "표 제목", `${untitled.slice(0, 12).map((block) => `표 ${block.table}`).join(", ")}${untitled.length > 12 ? " …" : ""} — 표 위에 번호와 제목을 적어요 (예: 표 1. 세부 일정).`);
};

/**
 * @param {Array<{ kind: "text", block: number, text: string } | { kind: "table", block: number, table: number, cells: Array<{ row: number, col: number, rowSpan: number, colSpan: number, text: string, nested: boolean }>, caption?: string }>} outline 형식마다 ops.documentOutline이 만든다
 * @param {{ style?: "general"|"official"|"report" }} [options]
 * @returns {Array<{ block: number|null, where: string, level: "error"|"check", rule: string, message: string }>}
 */
export const checkOutline = (outline, { style = "general" } = {}) => {
  const official = style === "official", administrative = official || style === "report";
  const findings = [], seen = new Set();
  const add = (block, level, rule, message, where = "") => {
    const key = `${block}|${where}|${rule}|${message}`;
    if (seen.has(key)) return;
    seen.add(key);
    findings.push({ block, where, level, rule, message });
  };
  const checkText = (text, block, where = "") => {
    const report = (level, rule, message) => add(block, level, rule, message, where);
    checkDates(text, report);
    checkMoney(text, report, { official });
    checkPlaceholders(text, report);
    if (administrative) checkOfficialText(text, report);
  };
  for (const block of outline) {
    if (block.kind === "text") checkText(block.text, block.block);
    else {
      for (const cell of block.cells) checkText(cell.text, block.block, `표 ${block.table} (${cell.row + 1},${cell.col + 1})`);
      checkTable(block, add);
    }
  }
  checkNumbering(outline, add, { official });
  if (official) checkClosing(outline, add);
  if (style === "report") checkReportTables(outline, add);
  return findings.sort((a, b) => (a.block ?? Infinity) - (b.block ?? Infinity));
};

/** 같은 표기가 문서 곳곳에 되풀이되면(날짜 표기 등) 앞의 세 곳만 보이고 나머지는 블록 번호로 묶는다 */
const foldRepeats = (findings) => {
  const groups = new Map();
  for (const item of findings) if (/표기$/.test(item.rule)) groups.set(item.rule, [...(groups.get(item.rule) || []), item]);
  const hidden = new Set(), notes = new Map();
  for (const list of groups.values()) {
    if (list.length <= 5) continue;
    for (const item of list.slice(3)) hidden.add(item);
    notes.set(list[2], ` (같은 것 ${list.length - 3}곳 더: 블록 ${[...new Set(list.slice(3).map((item) => item.block))].join(", ")})`);
  }
  return findings.filter((item) => !hidden.has(item)).map((item) => (notes.has(item) ? { ...item, message: item.message + notes.get(item) } : item));
};

const MAX_SHOWN = 60;

/** 점검 결과를 글로 */
export const describeFindings = (findings, { style = "general" } = {}) => {
  const note = "날짜·금액·표의 셈·번호처럼 규칙으로 셀 수 있는 것만 봤어요. 맞춤법과 사실은 따로 확인해 주세요.";
  if (!findings.length) return `점검 결과 (${CHECK_STYLES[style]} 기준): 걸린 것이 없어요.\n${note}`;
  const errors = findings.filter((item) => item.level === "error").length;
  const shown = foldRepeats(findings);
  const lines = shown.slice(0, MAX_SHOWN).map((item) => `${item.level === "error" ? "[틀림]" : "[확인]"} ${item.block === null ? "문서" : `블록 ${item.block}`}${item.where ? ` ${item.where}` : ""} · ${item.rule}: ${item.message}`);
  return [`점검 결과 (${CHECK_STYLES[style]} 기준): 틀린 것 ${errors}개, 확인할 것 ${findings.length - errors}개`, ...lines,
    ...(shown.length > MAX_SHOWN ? [`… 외 ${shown.length - MAX_SHOWN}개. 앞의 것을 고친 뒤 다시 점검해 주세요.`] : []), note].join("\n");
};
