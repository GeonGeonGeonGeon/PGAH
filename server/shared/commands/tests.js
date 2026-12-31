// 시험·빌드 명령인가. 파일을 보거나 옮기기만 하는 프로그램은 이름이 겹쳐도 시험이나 배포로 보지 않는다.
import { flatten } from './parse.js';

export const LOOKS = ['git', 'gh', 'rg', 'grep', 'egrep', 'findstr', 'select-string', 'sls', 'find', 'fd', 'ls', 'dir', 'gci', 'get-childitem', 'cat', 'type', 'gc', 'get-content', 'head', 'tail', 'more', 'less', 'sed', 'awk', 'wc', 'jq',
  'echo', 'printf', 'write-output', 'write-host', 'test-path', 'mkdir', 'cp', 'mv', 'copy', 'move', 'copy-item', 'move-item', 'new-item', 'rm', 'del', 'remove-item', 'where', 'which', 'man', 'help'];

// ── 테스트·빌드인가 ──
export const TEST_WORD = /^(-{0,2}(test|tests|runtests|lint|build|compile|typecheck|check)([:=].*)?|tsc|jest|vitest|mocha|pytest|eslint|msbuild)$/i;
// 'node cart.test.js' 나 'powershell -File RunUnityTests.ps1' 처럼 시험 파일을 바로 돌리는 것도 친다
export const RUNNER = /^(node|deno|bun|tsx|ts-node|python3?|py|ruby|php|perl|sh|bash|pwsh|powershell)$/i;
const TEST_FILE = /(^|[\\/._-])(tests?|spec)([._-][^\\/]*)?$/i;
const TEST_SCRIPT = /[a-z](Tests?|Spec)(\.\w+)?$/;
export const isTestFile = (arg) => TEST_FILE.test(arg) || TEST_SCRIPT.test(arg);
// 'ls test', 'git diff -- test' 처럼 보거나 옮기기만 하는 명령은 이름이 겹쳐도 시험이 아니다
export const isTestCommand = (command) => flatten(command).some((segment) => !LOOKS.includes(segment.name)
  && ([segment.name, ...segment.args].some((token) => TEST_WORD.test(token)) || (RUNNER.test(segment.name) && segment.args.some(isTestFile))));
