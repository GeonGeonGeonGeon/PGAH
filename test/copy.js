// 코드를 일부러 깨뜨려 볼 수 있게 허브를 임시 폴더에 베낀다. 화면 빌드는 대역이다.
import fs from 'node:fs';
import path from 'node:path';
import { markPrepared } from '../scripts/prepare.js';

const SOURCE = path.join(import.meta.dirname, '..');
const VITE = "require('fs').writeFileSync('web/dist/index.html', '<title>새로 빌드함</title>');";

export function copyHub(to) {
  for (const name of ['server', 'scripts', 'config', 'prompts', 'package.json', 'CHANGELOG.md']) fs.cpSync(path.join(SOURCE, name), path.join(to, name), { recursive: true });
  const write = (name, text) => { fs.mkdirSync(path.dirname(path.join(to, name)), { recursive: true }); fs.writeFileSync(path.join(to, name), text); };
  write('web/dist/index.html', '<title>앞의 화면</title>');
  write('node_modules/vite/package.json', '{"type":"commonjs"}');
  write('node_modules/vite/bin/vite.js', VITE);
  markPrepared(to); // 진짜 npm 을 부르지 않게 설치가 끝난 것으로 적는다
  return {
    read: (name) => fs.readFileSync(path.join(to, name), 'utf8'),
    write,
    // 파일을 고치고, 되돌리는 함수를 돌려준다
    edit(name, change) { const old = this.read(name); write(name, change(old)); return () => write(name, old); },
  };
}
