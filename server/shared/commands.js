// 셸 명령 판별. 훅(막기·확인)과 증거 대조가 함께 쓴다.
// 따옴표를 아는 간단한 분해라 변수·별칭·스크립트 파일 안의 명령은 보지 못한다. 놓친 변경은 전체 보관(되돌리기)이 받친다.
// 규칙은 프로그램별로 commands/ 에 나누어 두고, 여기서는 명령 하나를 처음부터 끝까지 훑으며 그 규칙들에 묻는다. 다른 곳은 모두 이 파일에서 불러 쓴다.
import fs from 'node:fs';
import { carried, deletedBy, deletedByNet, hiddenCode, hiddenRun, ranBy } from './hidden.js';
import { asRoot } from './linux.js';
import { DELETE, deleteDanger, findRuns, risk, runText } from './commands/delete.js';
import { gitForbidden, gitKind, gitRisk } from './commands/git.js';
import { HTTP, toLocal } from './commands/http.js';
import { KILL, killsNode } from './commands/kill.js';
import { WIN, flatten, path, programName, quoted } from './commands/parse.js';
import { TEMPS, isInside, keepsTemp, madeTemp, resolveShellPath, underTemp } from './commands/places.js';
import { isRemote, sendDanger, sendKind } from './commands/send.js';
import { linuxDanger, linuxKind, systemDanger, systemKind } from './commands/system.js';
import { looksOnly } from './commands/views.js';

export { deleteTargets, findDeletes } from './commands/delete.js';
export { gitCall } from './commands/git.js';
export { flatten, parse, programName, quoted } from './commands/parse.js';
export { isInside, keepsTemp, realInTemp, resolveShellPath } from './commands/places.js';
export { isTestCommand } from './commands/tests.js';
export { shellWrite } from './commands/writes.js';

// 확인도 받지 않고 막는 명령. 이유 또는 null
export function forbidden(command) {
  for (const { name, args } of flatten(command)) {
    const reason = name === 'git' ? gitForbidden(args) : null;
    if (reason) return reason;
  }
  return null;
}

// 명령에 든 위험을 모두 찾는다. 앞의 것을 허용했어도 뒤의 것은 따로 판단해야 하므로 처음 것에서 멈추지 않는다.
// every 면 묻지 않고 두는 것(프로젝트 안 지우기, 작업 폴더를 바꾸는 git, 프로세스 끝내기, 내 PC 로 보내기)까지 찾는다
function scan(command, root, start, every, outer, whole = command) {
  const found = [];
  const add = (reason, more) => { if (reason) found.push(risk(reason, more)); };
  const stack = [];
  const vars = keepsTemp(command);
  const made = vars ? madeTemp(whole) : [];
  let cwd = start; // 어디인지 모르면 null
  // 임시 폴더로 옮기기 전의 폴더. cd 가 실패하거나 괄호 안에서만 옮겼으면 뒤의 명령은 여기서 돈다
  let before = start;
  const segments = flatten(command, 0, outer);
  for (const [index, { name, args, tokens, encoded, shell, root: sudo }] of segments.entries()) {
    const locate = (target, from) => (shell === 'bash' && made.includes(/^\$\{?(\w+)\}?\/?$/.exec(target)?.[1]) ? path.join(TEMPS[0], 'made-by-mktemp') : resolveShellPath(target, from, { shell, vars }));
    if (cwd === null || isInside(cwd, root) || !underTemp(cwd)) before = cwd;
    if (encoded) { add('내용을 볼 수 없게 부호화한 명령', { block: 'hidden' }); continue; }
    const hidden = hiddenRun(segments, index);
    if (hidden?.reason) { add(hidden.reason, { block: 'hidden' }); continue; }
    const piped = tokens.some((token) => programName(token) === 'xargs');
    if (!WIN) {
      const given = piped ? [...args, '$'] : args; // 앞 명령이 넘긴 것이 뒤에 붙는다
      add((sudo ? asRoot(name, given, tokens) : null) ?? linuxDanger(name, given, tokens, [cwd, before], root, locate), { kind: piped ? null : linuxKind(name, args) });
    }
    if (name === 'popd') { cwd = stack.pop() ?? null; continue; }
    if (['cd', 'set-location', 'sl', 'pushd', 'chdir'].includes(name)) {
      if (name === 'pushd') stack.push(cwd);
      const target = args.find((arg) => !arg.startsWith('-') && !/^\/d$/i.test(arg));
      cwd = target ? locate(target, cwd) : null;
      continue;
    }
    if (killsNode(segments, index)) { add('node 를 이름으로 한꺼번에 끄기', { block: 'node' }); continue; }
    if (!every && (KILL.includes(name) || (HTTP.includes(name) && toLocal(name, args)))) continue;
    // npx·shx·wsl 이 대신 돌리는 명령과, echo 가 셸에 넘긴 글
    const inner = hidden ?? { text: carried(name, args, quoted), shell };
    if (inner.text) { found.push(...scan(piped ? `xargs ${inner.text}` : inner.text, root, cwd, every, inner.shell, whole)); continue; }
    if (!piped && looksOnly(name, args)) continue; // xargs 는 앞 명령이 넘긴 것을 뒤에 붙이므로 보기인지 모른다
    const kind = (make) => (piped ? null : make());
    if (name === 'git') add(gitRisk(args, cwd, root, every), { kind: kind(() => gitKind(args)) });
    add(hiddenCode(name, args), { block: 'hidden' });
    for (const text of ranBy(name, args, quoted)) found.push(...scan(text, root, cwd, every, 'bash', whole)); // "os.system('rm …')"
    if (name === 'find') for (const run of findRuns(args)) if (!DELETE.includes(programName(run[0]))) found.push(...scan(runText(run, './found'), root, cwd, every, shell, whole));
    // 'rsync --delete … host:/x' 의 받는 곳은 이 컴퓨터가 아니라, 지울 곳을 모르는 것이 아니다
    const given = (deletedBy(name, args) ?? deletedByNet(segments, index))?.filter((place) => name !== 'rsync' || !isRemote(place));
    const deleted = given && !given.length ? null : deleteDanger(name, args, [cwd, before], root, { every, piped, shell, locate, given });
    if (deleted) found.push(deleted);
    add(sendDanger(name, args, tokens), { kind: kind(() => sendKind(name, args, whole)) });
    add(systemDanger(name, args, segments[index + 1]), { kind: kind(() => systemKind(name, args)) });
  }
  return found;
}

// 실행 직전에 멈출 위험을 모두. [{ reason, block, kind }] 이고 block 이 있으면 묻지 않고 돌려보낸다. cwd 는 명령을 시작하는 폴더, shell 은 명령을 푸는 셸(bash, powershell)
export const risks = (command, root, cwd = root, shell = 'bash') => scan(command, root, cwd, false, shell);
// 그 가운데 처음 것의 이유 또는 null
export const danger = (command, root, cwd = root, shell = 'bash') => risks(command, root, cwd, shell)[0]?.reason ?? null;
// 묻지는 않아도 무언가를 바꾸므로 허브가 멋대로 다시 돌리면 안 되는 명령(검증)
export const hasEffect = (command, root) => scan(command, root, root, true)[0]?.reason ?? null;

// 실패해도 확인 결과를 가리지 않는, 이동이나 보여 주기뿐인 명령
const PASSIVE = /^(|cd|chdir|set-location|sl|pushd|popd|pwd|get-location|echo|printf|write-output|write-host|cat|type|get-content|gc|ls|dir|get-childitem|gci|get-item|gi|export|set|sleep|start-sleep)$/;
const passive = ({ name, op }) => PASSIVE.test(name) || (name === 'git' && op === '|');

// 증거 대조: 실행 기록 안에 보고한 명령이 그대로 있는지.
// null = 없음, proven = 기록의 종료 코드를 이 명령의 것으로 믿을 수 있는지. 종료 코드는 맨 뒤 명령의 것이라 | || ; 로 이어지면 앞의 실패가 가려진다
export function matchCommand(recorded, claimed) {
  const shape = (command) => flatten(command).filter((segment) => segment.tokens.length)
    .map((segment) => ({ ...segment, key: segment.tokens.map((token) => token.replace(/\\/g, '/')).join('\u0001') }));
  const record = shape(recorded).filter((segment) => !segment.nested);
  const claimAll = shape(claimed);
  const claim = claimAll.filter((segment) => !segment.nested);
  if (!claim.length || claim.length > record.length) return null;
  const hidden = claim.slice(0, -1).some((segment) => segment.op !== '&&' && !passive(segment)) || claimAll.some((segment) => segment.nested && !passive(segment));
  let found = null;
  for (let start = 0; start + claim.length <= record.length; start += 1) {
    if (!claim.every((segment, index) => segment.key === record[start + index].key)) continue;
    const last = start + claim.length - 1;
    if (!hidden && record.slice(last, -1).every((segment) => segment.op === '&&')) return { proven: true };
    found = { proven: false };
  }
  return found;
}

// 파일 하나를 보여 주기만 하는 명령이면 그 파일. 같은 것을 다시 읽는지 볼 때 쓴다
export function readTarget(command, cwd) {
  const [segment, ...others] = flatten(command);
  if (others.length || !segment || segment.writes.length || !/^(type|cat|more|head|tail|sed|get-content|gc)$/.test(segment.name)) return null;
  if (segment.name === 'sed' && !segment.args.includes('-n')) return null;
  const files = segment.args.filter((arg) => !/^-/.test(arg)).map((arg) => path.resolve(cwd, arg)).filter((file) => fs.statSync(file, { throwIfNoEntry: false })?.isFile());
  return files.length === 1 ? files[0] : null;
}
