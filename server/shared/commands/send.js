// 외부로 보내기와 배포. 패키지 프로그램은 packages.js, GitHub 는 gh.js, 웹 요청은 http.js 가 보고, 프로젝트의 스크립트는 이름으로만 본다.
import { deploys } from '../hidden.js';
import { ghKind, ghReads } from './gh.js';
import { HTTP, httpKind, httpSends } from './http.js';
import { packageCall } from './packages.js';
import { LOOKS, RUNNER, TEST_WORD, isTestFile } from './tests.js';

// 프로젝트의 스크립트는 안을 볼 수 없어 이름으로만 본다: 'tool table upload', 'npm run deploy', '_upload.bat'
const SEND_WORD = /(^|[\\/._:-])(upload|deploy|publish)(?=$|[._:-])/i;
const SEND_NAME = /[a-z](Upload|Deploy|Publish)(?=$|[._:-])/;
const BUILD_WORD = /^(build|compile)([:=].*)?$/i;
// 파일을 보거나 검사할 뿐 스스로 올리지 않는 프로그램. 프로젝트의 './test.cmd deploy' 와 헷갈리지 않게 경로 없이 부른 것만 본다
const QUIET = ['stat', 'file', 'diff', 'cmp', 'comm', 'tree', 'bat', 'du', 'basename', 'dirname', 'realpath', 'readlink', 'md5sum', 'sha1sum', 'sha256sum', 'sort', 'uniq', 'cut', 'nl', 'od', 'xxd', 'strings', 'test', '[', '-v', 'for', 'touch', 'chmod',
  'get-item', 'gi', 'get-filehash', 'resolve-path', 'split-path', 'join-path', 'get-command', 'gcm', 'compare-object', 'eslint', 'prettier', 'tsc', 'jest', 'vitest', 'mocha', 'pytest'];
function scriptSends(name, args, tokens) {
  if (LOOKS.includes(name) || (QUIET.includes(name) && tokens.some((token) => token.toLowerCase().replace(/\.exe$/, '') === name))) return null;
  if (/^(ba|z|da)?sh$/.test(name) && args[0] === '-n') return null; // 문법만 본다
  // 시험 이름, 옵션의 값, 스크립트에 넘기는 자료 이름에 든 말은 세지 않는다
  const most = RUNNER.test(name) ? 2 : 4;
  const words = [tokens.find((token) => token.toLowerCase().includes(name)) ?? name];
  let built = false;
  for (const arg of args) {
    // 'gradlew build publish' 처럼 빌드한 뒤 올리기도 한다. 빌드 뒤의 파일 이름은 자료로 본다
    if (BUILD_WORD.test(arg)) { built = true; if (!SEND_WORD.test(arg)) continue; }
    if ((!built && TEST_WORD.test(arg)) || isTestFile(arg)) return null;
    if (built && /[\\/.]/.test(arg)) continue;
    if (arg.startsWith('-') && !RUNNER.test(name)) break;
    if (!arg.startsWith('-')) words.push(arg);
    if (words.length >= most) break;
  }
  const word = words.find((item) => SEND_WORD.test(item) || SEND_NAME.test(item));
  return word ? `${word} (이름으로 보아 외부로 올림)` : null;
}

export function sendDanger(name, args, tokens) {
  const lower = args.map((arg) => arg.toLowerCase());
  if (httpSends(name, args)) return '외부로 보내는 요청';
  if (['scp', 'sftp', 'ftp', 'ssh', 'nc', 'ncat', 'telnet', 'send-mailmessage'].includes(name)) return `${name} (외부로 연결)`;
  if (name === 'rsync' && args.some((arg) => /^[^/\\]+:/.test(arg) && !/^[a-z]:[\\/]/i.test(arg))) return 'rsync (외부로 보냄)';
  const packages = packageCall(name, args);
  if (packages) return packages.sends ? `${name} 배포 (외부로 올림)` : packages.args && scriptSends(name, packages.args, tokens);
  if (name === 'gh' && !ghReads(args)) return 'gh (GitHub 에 쓰기)';
  if (['aws', 'gsutil', 'gcloud', 'az', 'vercel', 'netlify', 'firebase', 'heroku'].includes(name)) return `${name} (외부 서비스 조작)`;
  return deploys(name, lower) ?? scriptSends(name, args, tokens);
}

// ── '계속 허용' 할 종류 ──
// 받는 곳이나 접속하는 길을 명령 밖에서 바꾸는 변수
const REROUTES = /proxy|\bGH_|RSYNC_|CURL_HOME|WGETRC|DOCKER_/i;
const isDrive = (place) => /^[a-z]:[\\/]/i.test(place);
export const isRemote = (place) => /^([\w.-]+@)?[\w.-]+:[^$`*?[\]{}]*$/.test(place) && !isDrive(place);

// 외부로 보내는 명령은 받는 곳까지 넣는다. whole 은 앞에서 바꾼 변수까지 보려는 전체 명령
export function sendKind(name, args, whole) {
  if (REROUTES.test(whole)) return null;
  if (HTTP.includes(name)) return httpKind(name, args);
  if (name === 'scp' || name === 'rsync') {
    const plain = name === 'scp' ? /^-[rpqCv]+$/ : /^(-[avzrltpgoDhPqc]+|--(progress|stats|partial|verbose|archive|compress|recursive|(exclude|include)=.*))$/;
    const from = args.filter((arg) => !plain.test(arg));
    const to = from.pop() ?? '';
    return from.length && isRemote(to) && from.every((arg) => !/^-|[$`]/.test(arg) && (isDrive(arg) || !arg.includes(':'))) ? `${name} ${to}` : null;
  }
  // 저쪽에서 돌릴 명령까지 글자 그대로 같아야 한다. 표준 입력으로 넘기는 글은 보이지 않으므로 뺀다
  if (name === 'ssh') return args.length > 1 && /^([\w.-]+@)?\w[\w.-]*$/.test(args[0]) && !/[$`<|]/.test(whole) ? `ssh ${JSON.stringify(args)}` : null;
  if (name === 'docker') return args.length === 2 && args[0] === 'push' && /^\w[\w./:@-]*$/.test(args[1]) ? `docker push ${args[1]}` : null;
  return name === 'gh' ? ghKind(args) : null;
}
