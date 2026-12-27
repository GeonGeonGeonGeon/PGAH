// 긴 출력 줄이기. 앞부분, 오류 줄과 그 아래, 끝부분만 남긴다. 훅으로 감싼 명령과 검증 전에 돌리는 확인 명령이 함께 쓴다.
export const LONG_OUTPUT = 6000;
const ERROR = /\b(errors?|fail(ed|ure|ures|ing)?|exception|traceback|panic|fatal|not ok|assert\w*)\b|[✖✗×]|오류|실패|\b(CS|TS)\d{4}\b/i;
const CLEAN = /\b(0 (errors?|fail\w*|failures?)|(errors?|fail\w*|failures?):? 0)\b|오류 0|실패 0/i;
const cut = (line) => (line.length > 300 ? `${line.slice(0, 300)}…` : line);

export function condense(text, { limit = LONG_OUTPUT, file = null } = {}) {
  if (text.length <= limit) return text;
  const lines = text.replace(/\r/g, '').split('\n');
  const [head, tail] = [Math.round(limit * 0.2), Math.round(limit * 0.35)];
  // 글자 수 안에서 앞(또는 뒤)에서부터 담는다
  const take = (list, size) => { const out = []; let used = 0; for (const line of list.map(cut)) { if (used + line.length + 1 > size) break; used += line.length + 1; out.push(line); } return out; };
  const first = take(lines, head);
  const last = take(lines.toReversed(), tail).reverse();
  const middle = lines.slice(first.length, Math.max(first.length, lines.length - last.length));
  const near = middle.filter((_, index) => middle.slice(Math.max(0, index - 2), index + 1).some((line) => ERROR.test(line) && !CLEAN.test(line)));
  const errors = take(near, limit - head - tail - 200);
  return [...first, `… 전체 ${lines.length}줄 가운데 앞·오류·끝만 보임${file ? `. 전체: ${file}` : ''} …`, ...(errors.length ? [...errors, '…'] : []), ...last].join('\n');
}
