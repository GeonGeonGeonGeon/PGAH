// CHANGELOG.md 에서 한 버전의 바뀐 점만 꺼낸다. 화면의 업데이트 소식과 새 버전 준비(release.js)가 함께 쓴다.
import fs from 'node:fs';
import path from 'node:path';

export function notesOf(base, version) {
  let text;
  try { text = fs.readFileSync(path.join(base, 'CHANGELOG.md'), 'utf8').replace(/\r\n/g, '\n'); } catch { return ''; }
  const [, ...parts] = text.split(/^## /m);
  const part = parts.find((item) => item.split('\n', 1)[0].split(' ')[0] === version);
  return part?.split('\n').slice(1).join('\n').trim() ?? '';
}
