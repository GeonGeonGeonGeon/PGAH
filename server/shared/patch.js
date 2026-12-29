// Codex 의 apply_patch 가 고치는 파일의 이름. 설치된 적용기(codex 0.180)로 확인한 규칙을 따른다: 머리줄은 앞뒤 빈칸을 떼고 읽지만,
// Update 의 본문 안에서는 줄의 첫 글자가 * 인 것만 머리줄이고 앞에 빈칸이 있으면 본문이다. 'Move to' 는 앞에 빈칸이 있으면 받지 않는다.
const HEAD = /^\*\*\* (Add|Update|Delete) File: (.+)$/;
const trim = (text) => text.replace(/^[\s\u0085]+|[\s\u0085]+$/g, '');

// [{ name, whole }]. whole 은 내용의 일부가 아니라 통째로 쓰거나 지우거나 옮기는 것
export function patched(text) {
  const found = [];
  let mode = null;
  for (const line of String(text ?? '').split(/\r?\n/)) {
    if (mode === 'Add' && line.startsWith('+')) continue;
    if (mode === 'Update' && !line.startsWith('***')) continue;
    const moved = mode === 'Update' && /^\*\*\* Move to: (.+)$/.exec(line);
    const head = HEAD.exec(trim(line));
    if (moved) { found.at(-1).whole = true; found.push({ name: trim(moved[1]), whole: true }); } else if (head) { mode = head[1]; found.push({ name: trim(head[2]), whole: mode !== 'Update' }); }
  }
  return found;
}
export const patchedFiles = (text) => patched(text).map((item) => item.name);
