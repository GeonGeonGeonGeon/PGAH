// 훅이 테스트·빌드 명령을 감쌀 때 쓴다. 전체 출력은 파일에 남기고 줄인 것만 보인다(7장).
//   node trim.js show <파일>                     Bash: 같은 셸에서 이미 돌려 파일에 담은 것을 보인다
//   node trim.js run <폴더> <base64 명령> [bash]  PowerShell(bash 를 적으면 bash): 여기서 돌리고 종료 코드를 그대로 돌려준다
import fs from 'node:fs';
import path from 'node:path';
import { condense } from '../shared/condense.js';
import { runShell } from './shell.js';

const [mode, target, encoded, shell = 'powershell'] = process.argv.slice(2);
if (mode === 'show') process.stdout.write(condense(fs.readFileSync(target, 'utf8'), { file: target }));
else {
  const file = path.join(target, `${Date.now()}-${process.pid}.txt`).replace(/\\/g, '/');
  const { code, output } = await runShell({ shell, command: Buffer.from(encoded, 'base64').toString('utf8'), cwd: process.cwd() });
  // 읽기 전용 샌드박스에서는 파일을 못 남긴다. 그때는 어디 있는지 적지 않고 줄인 것만 보인다
  let saved = file;
  if (condense(output) !== output) try { fs.mkdirSync(target, { recursive: true }); fs.writeFileSync(file, output); } catch { saved = null; }
  process.stdout.write(condense(output, { file: saved }));
  process.exitCode = code;
}
