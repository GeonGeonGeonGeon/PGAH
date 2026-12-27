// 두 글의 줄 비교. 더한 줄과 뺀 줄의 수(목록의 '+12 −3')와 검증자에게 줄 차이 글. 화면의 줄 맞춤은 화면 부품이 한다.
const MAX_EDITS = 2000;

const CONTEXT = 3;
const MAX_TABLE = 4_000_000;

// 두 글의 차이를 '@@ 줄 @@' 묶음으로. 검증자에게 바뀐 곳만 보일 때 쓴다
export function unifiedDiff(before, after) {
  const split = (text) => { const lines = text.replace(/\r\n/g, '\n').split('\n'); if (lines.at(-1) === '') lines.pop(); return lines; };
  const [a, b] = [split(before), split(after)];
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head += 1;
  let tail = 0;
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail += 1;
  const [n, m] = [a.length - head - tail, b.length - head - tail];
  const steps = []; // [기호, 줄]
  if (n * m > MAX_TABLE) { for (let i = 0; i < n; i += 1) steps.push(['-', a[head + i]]); for (let j = 0; j < m; j += 1) steps.push(['+', b[head + j]]); } else {
    // 뒤에서부터 채운 '같은 줄의 최대 수' 표를 따라가며 같은 줄은 남긴다
    const same = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
    for (let i = n - 1; i >= 0; i -= 1) for (let j = m - 1; j >= 0; j -= 1) same[i][j] = a[head + i] === b[head + j] ? same[i + 1][j + 1] + 1 : Math.max(same[i + 1][j], same[i][j + 1]);
    for (let i = 0, j = 0; i < n || j < m;) {
      if (i < n && j < m && a[head + i] === b[head + j]) { steps.push([' ', a[head + i]]); i += 1; j += 1; } else if (i < n && (j === m || same[i + 1][j] >= same[i][j + 1])) { steps.push(['-', a[head + i]]); i += 1; } else { steps.push(['+', b[head + j]]); j += 1; }
    }
  }
  const lines = [...a.slice(Math.max(0, head - CONTEXT), head).map((line) => [' ', line]), ...steps, ...a.slice(a.length - tail, a.length - tail + CONTEXT).map((line) => [' ', line])];
  const near = lines.map((_, index) => lines.slice(Math.max(0, index - CONTEXT), index + CONTEXT + 1).some(([sign]) => sign !== ' '));
  let at = Math.max(0, head - CONTEXT);
  const out = [];
  lines.forEach(([sign, line], index) => {
    if (sign !== '-') at += 1;
    if (!near[index]) return;
    if (!near[index - 1]) out.push(`@@ 새 파일 ${sign === '-' ? at + 1 : at}번째 줄부터 @@`);
    out.push(`${sign}${line}`);
  });
  return out.join('\n');
}

export function countLines(before, after) {
  const split = (text) => { const lines = text.split('\n'); if (lines.at(-1) === '') lines.pop(); return lines; };
  const a = split(before);
  const b = split(after);
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head += 1;
  let tail = 0;
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail += 1;
  const n = a.length - head - tail;
  const m = b.length - head - tail;
  if (!n || !m) return { added: m, removed: n };
  // Myers: 고친 횟수 d 를 늘려 가며 가장 멀리 간 자리만 기억한다
  const reach = new Map([[1, 0]]);
  for (let d = 0; d <= Math.min(n + m, MAX_EDITS); d += 1) {
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && (reach.get(k - 1) ?? -1) < (reach.get(k + 1) ?? -1)) ? reach.get(k + 1) : reach.get(k - 1) + 1;
      while (x < n && x - k < m && a[head + x] === b[head + x - k]) x += 1;
      reach.set(k, x);
      if (x >= n && x - k >= m) { const removed = (d + n - m) / 2; return { added: d - removed, removed }; }
    }
  }
  return { added: m, removed: n };
}
