// 통과한 뒤에 파일을 또 고친 확인은 인정하지 않는가. 확인과 상관없는 변경으로는 다시 돌리게 하지 않는가. 메모리 안의 허브로 보고 토큰을 쓰지 않는다.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { lastReport, passedSince } from '../server/core/evidence.js';
import { copyRoom, done, job, makeHub } from './helpers.js';

const TEST = 'node --test test/a.test.js';
const BUILD = 'npm run build';
const claim = (command, id = 'C1', level = '검사됨') => ({ id, level, command, exitCode: 0 });

// 담당 하나가 일하는 허브. files 를 주면 진짜 git 폴더에서 돈다
function room(t, { files = null, checks = [], extra = {} } = {}) {
  let folder;
  if (files) {
    folder = fs.mkdtempSync(path.join(os.tmpdir(), '허브증거-'));
    t.after(() => fs.rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));
    for (const [name, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(folder, name)), { recursive: true }); fs.writeFileSync(path.join(folder, name), text); }
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key)));
    assert.equal(spawnSync('git', ['init', '-q'], { cwd: folder, env }).status, 0);
  }
  const h = makeHub({}, folder ? { folder } : {});
  h.agent('화면', ['.']);
  const { root } = h.issue();
  h.card(root, 'L1');
  h.ok(root, 'delegate', { assignments: [job('화면', ['.'], { checks: checks.map((command, index) => ({ id: `C${index + 1}`, what: '시험', minLevel: '검사됨', command })), ...extra })] });
  h.end(root);
  let n = 0;
  const begin = (id, tool) => { const callId = `x${n += 1}`; h.events(id, [{ kind: 'tool', callId, signature: callId, ...tool }]); return (result = {}) => h.events(id, [{ kind: 'tool_result', callId, isError: false, ...result }]); };
  const x = {
    ...h, root, folder, lead: h.child(root, '화면'), begin,
    edit: (id, file = 'src/a.js', ok = true) => begin(id, { name: 'Edit', edit: true, files: [folder ? path.join(folder, file) : file] })({ isError: !ok }),
    mcp: (id, name) => begin(id, { name })(),
    // 훅까지 거친 셸 명령. wrote 는 명령이 끝난 직후 훅이 찾은 바뀐 파일
    hooked(id, command, wrote = [], effect = 'any') {
      const callId = `w${n += 1}`;
      h.events(id, [{ kind: 'tool', callId, name: 'Bash', command, signature: command }]);
      h.track(id, 'start', { callId, effect, at: h.hub.now() }); h.advance(50);
      const at = h.hub.now(); h.advance(50);
      h.track(id, 'end', { callId, at: h.hub.now() }); h.advance(50);
      h.track(id, 'found', { callId, found: wrote.map((file) => ({ path: file, hash: `${callId} 이 씀`, at })) }); h.advance(50);
      h.events(id, [{ kind: 'tool_result', callId, isError: false, exitCode: 0, text: '' }]); h.advance(50);
    },
    // 보고하고 허브의 대답을 돌려준다. 턴은 끝내지 않는다
    say: (id, ...commands) => h.ok(id, 'report', done('끝', { checks: commands.map((command, index) => claim(command, `C${index + 1}`)) })),
    fresh(id, ...commands) { const text = x.say(id, ...commands); assert.doesNotMatch(text, /내려갑니다/); return text; },
    stale(id, ...commands) { const text = x.say(id, ...commands); assert.match(text, /'판단' 으로 내려갑니다\(통과한 뒤에 고친 것이 있음/); return text; },
    levels: (id) => lastReport(h.hub, id).checks.map((check) => check.level),
  };
  return x;
}

describe('통과한 뒤에 고친 것', () => {
  test('고친 뒤 다시 돌리지 않으면 판단으로 내리고 까닭을 알린다. 같은 턴에 다시 돌려 보고하면 인정한다', (t) => {
    const x = room(t);
    x.edit(x.lead); x.shell(x.lead, TEST);
    x.fresh(x.lead, TEST);
    x.edit(x.lead, 'src/b.js');
    const text = x.stale(x.lead, TEST);
    assert.match(text, /src\/b\.js/); assert.match(text, /다시 돌려/); assert.match(text, /report 를 다시 부르세요/);
    x.shell(x.lead, TEST);
    assert.match(x.fresh(x.lead, TEST), /C1 의 종료 코드 0 은 허브가 실행 기록에서 확인했습니다/);
    x.end(x.lead);
    assert.deepEqual(x.levels(x.lead), ['검사됨']);
  });

  test('보고한 뒤 턴이 끝나기 전에 고친 것도 본다', (t) => {
    const x = room(t);
    x.shell(x.lead, TEST); x.fresh(x.lead, TEST); x.edit(x.lead); x.end(x.lead);
    const { checks, level } = lastReport(x.hub, x.lead);
    assert.deepEqual([checks[0].level, checks[0].claimed, level], ['판단', '검사됨', '판단']);
    assert.match(checks[0].reason, /통과한 뒤에 고친 것이 있음\(src\/a\.js\)/);
  });

  test('실행됨과 MCP 도구로 한 확인도 같고, 도구가 파일을 바꿨을 수 있으면 다시 돌리게 한다', (t) => {
    const x = room(t);
    const unity = 'mcp__unity__run_tests';
    const report = () => x.ok(x.lead, 'report', done('끝', { checks: [claim(unity), claim('node server.js', 'C2', '실행됨')] }));
    x.mcp(x.lead, unity); x.shell(x.lead, 'node server.js');
    assert.doesNotMatch(report(), /내려갑니다/);
    x.mcp(x.lead, 'mcp__unity__read_console'); assert.doesNotMatch(report(), /내려갑니다/);
    x.edit(x.lead); assert.match(report(), /C1 는 '판단'[\s\S]*C2 는 '판단'/);
    x.mcp(x.lead, unity); x.shell(x.lead, 'node server.js'); assert.doesNotMatch(report(), /내려갑니다/);
    x.mcp(x.lead, 'mcp__unity__create_script'); assert.match(report(), /C1 는 '판단'.*create_script[\s\S]*C2 는 '판단'/);
  });

  test('고치지 못한 편집과 프로젝트 밖의 파일은 치지 않는다', (t) => {
    const x = room(t);
    x.shell(x.lead, TEST);
    x.edit(x.lead, 'src/a.js', false); x.edit(x.lead, '../메모/a.txt');
    x.fresh(x.lead, TEST);
  });

  test('시험이 도는 동안 고쳤으면 다시 돌리게 한다', (t) => {
    const x = room(t);
    const testing = x.begin(x.lead, { name: 'Bash', command: TEST });
    x.edit(x.lead);
    testing({ exitCode: 0 });
    x.stale(x.lead, TEST);
  });

  test('한 번에 부른 편집과 시험은, 편집이 끝난 뒤에 시험이 시작했음을 훅이 적었을 때만 인정한다', (t) => {
    for (const ok of [true, false]) {
      const x = room(t);
      assert.ok(x.seats(x.lead, ['src/a.js'], false, { edit: true, seen: { 'src/a.js': { hash: '옛것', at: 1 } } }).ok);
      const editing = x.begin(x.lead, { name: 'Edit', edit: true, files: ['src/a.js'] });
      const callId = '함께';
      x.events(x.lead, [{ kind: 'tool', callId, name: 'Bash', command: TEST, signature: 't' }]);
      const steps = [() => x.track(x.lead, 'edited', { files: [{ path: 'src/a.js', hash: '새것' }] }), () => x.track(x.lead, 'start', { callId, effect: 'check', at: x.hub.now() })];
      for (const step of ok ? steps : steps.toReversed()) { x.advance(100); step(); }
      editing(); x.events(x.lead, [{ kind: 'tool_result', callId, isError: false, exitCode: 0 }]);
      x[ok ? 'fresh' : 'stale'](x.lead, TEST);
    }
  });

  test('되돌려 보낸 뒤에도 같다. 고치지 않았으면 앞의 통과를 그대로 인정한다', (t) => {
    const x = room(t, { checks: [TEST] });
    x.edit(x.lead); x.shell(x.lead, TEST); x.fresh(x.lead, TEST); x.end(x.lead);
    x.ok(x.root, 'send_back', { id: x.lead, reason: '요약에 까닭을 적어라' }); x.end(x.root);
    x.fresh(x.lead, TEST); x.end(x.lead);
    assert.deepEqual(x.levels(x.lead), ['검사됨']);
    x.ok(x.root, 'send_back', { id: x.lead, reason: '음수도 막아라' }); x.end(x.root);
    x.edit(x.lead); x.stale(x.lead, TEST);
    x.shell(x.lead, TEST); x.fresh(x.lead, TEST); x.end(x.lead);
    assert.deepEqual(x.levels(x.lead), ['검사됨']);
  });

  test('작업자가 고친 것도 담당의 확인을 무효로 하고, 그 뒤에 담당이 돌리면 인정한다. 담당이 고친 것은 작업자의 확인과 상관없다', (t) => {
    const x = room(t);
    x.shell(x.lead, TEST);
    x.ok(x.lead, 'delegate', { assignments: [job('일꾼', ['src'])] });
    const worker = x.child(x.lead, '일꾼');
    x.shell(worker, TEST); x.edit(x.lead, 'src/z.js'); x.fresh(worker, TEST); x.end(x.lead);
    x.edit(worker); x.stale(worker, TEST); x.shell(worker, TEST); x.fresh(worker, TEST); x.end(worker);
    x.ok(x.lead, 'accept', { id: worker });
    assert.match(x.stale(x.lead, TEST), /src\/z\.js, src\/a\.js/);
    x.shell(x.lead, TEST); x.fresh(x.lead, TEST);
  });

  test('파일을 고치지 않는 조사는 그대로다', (t) => {
    const x = room(t, { extra: { readOnly: true } });
    x.mcp(x.lead, 'mcp__unity__run_tests'); x.shell(x.lead, 'git log'); x.mcp(x.lead, 'mcp__unity__read_console');
    x.fresh(x.lead, 'mcp__unity__run_tests');
  });

  test('합치기가 쓰는 passedSince 는 뒤에 고친 것을 보지 않는다', (t) => {
    const x = room(t);
    x.shell(x.lead, TEST); x.edit(x.lead);
    assert.deepEqual(passedSince(x.hub, x.lead, TEST, 0), { ok: true });
  });
});

describe('확인과 상관없는 변경', () => {
  test('차례로 돌린 확인과 빌드가 만든 파일은 앞의 통과를 무효로 하지 않는다', (t) => {
    const x = room(t, { files: { 'package.json': '{"scripts":{"build":"vite build"}}' }, checks: [TEST, 'node gen.mjs', BUILD] });
    x.edit(x.lead);
    x.hooked(x.lead, TEST, ['out/result.json'], 'check'); x.hooked(x.lead, 'node gen.mjs', ['gen/list.json']); x.hooked(x.lead, `rm -rf dist && ${BUILD}`, ['public/app.js']); x.hooked(x.lead, 'npx tsc -p .', ['types/a.d.ts']);
    x.fresh(x.lead, TEST, 'node gen.mjs', BUILD);
    x.shell(x.lead, 'rm -rf dist'); x.shell(x.lead, 'git status'); x.shell(x.lead, 'mkdir -p tmp');
    x.fresh(x.lead, TEST, 'node gen.mjs', BUILD);
  });

  test('확인 명령이라도 손으로 고친 파일이나 소스를 다시 썼으면 앞의 통과는 옛것이다', (t) => {
    const x = room(t, { files: { 'package.json': '{"scripts":{"lint":"eslint --fix ."}}' } });
    x.edit(x.lead); x.hooked(x.lead, TEST, [], 'check');
    x.hooked(x.lead, 'npm run lint', []); x.fresh(x.lead, TEST, 'npm run lint');
    x.hooked(x.lead, 'npm run lint', ['src/b.js']);
    const text = x.stale(x.lead, TEST, 'npm run lint');
    assert.match(text, /C1 는 '판단'.*src\/b\.js/); assert.doesNotMatch(text, /C2 는/);
    x.hooked(x.lead, TEST, [], 'check'); x.fresh(x.lead, TEST, 'npm run lint');
    x.hooked(x.lead, BUILD, ['src/a.js']); x.stale(x.lead, TEST, BUILD);
  });

  test('셸로 옮기거나 스크립트로 고친 것은 친다. 훅이 아무것도 바뀌지 않았다고 본 명령은 치지 않고, 알 수 없으면 친다', (t) => {
    const x = room(t, { files: { 'src/a.js': '1' } });
    const pass = () => { x.hooked(x.lead, TEST, [], 'check'); x.fresh(x.lead, TEST); };
    pass(); x.hooked(x.lead, 'node look.mjs'); x.fresh(x.lead, TEST);
    x.hooked(x.lead, 'node fix.mjs', ['src/a.js']); assert.match(x.stale(x.lead, TEST), /src\/a\.js/);
    pass(); x.hooked(x.lead, 'mv src/a.js src/c.js'); x.stale(x.lead, TEST);
    pass(); x.hooked(x.lead, `node fix.mjs && ${TEST}`, ['src/a.js']); x.fresh(x.lead, TEST);
    x.hooked(x.lead, `node fix.mjs && ${BUILD}`, ['src/a.js']); x.stale(x.lead, TEST);
    pass(); x.shell(x.lead, 'node fix.mjs'); x.stale(x.lead, TEST);
  });

  const DOCS = {
    'README.md': '# 소개\n', 'ARCHITECTURE.md': '# 구조\n', 'CHANGELOG.md': '# 바뀐 점\n', 'prompts/worker.md': '너는', 'docs/use.md': '# 쓰는 법\n',
    'src/news.js': "import fs from 'node:fs';\nexport const news = () => fs.readFileSync('CHANGELOG.md', 'utf8');\n",
    'src/names.js': "// README.md 를 읽지는 않는다\nexport const DOCS = ['ARCHITECTURE.md', 'README.md'];\n",
    'test/a.test.js': "import { x } from './helpers.js';\n", 'test/helpers.js': 'export const x = 1;\n',
    'test/doc.test.js': "import { NAMES } from './doc-help.js';\n", 'test/doc-help.js': "export const NAMES = ['README.md'];\n",
    'package.json': '{"scripts":{"test":"node --test","style":"prettier --check ."}}',
  };

  test('맨 위의 설명 문서만 고쳤으면 그대로 인정한다', (t) => {
    const x = room(t, { files: DOCS });
    x.shell(x.lead, TEST); x.edit(x.lead, 'README.md'); x.edit(x.lead, 'ARCHITECTURE.md');
    x.fresh(x.lead, TEST); x.end(x.lead);
    assert.deepEqual(x.levels(x.lead), ['검사됨']);
  });

  test('제품이나 그 시험이 읽는 문서, 무엇을 보는지 모르는 확인이면 다시 돌리게 한다', (t) => {
    const cases = [
      ['CHANGELOG.md', TEST, '제품이 읽는다'], ['prompts/worker.md', TEST, '맨 위의 문서가 아니다'], ['docs/use.md', TEST, '맨 위의 문서가 아니다'],
      ['README.md', 'node --test test/doc.test.js', '시험이 부르는 도우미가 읽는다'], ['README.md', 'npm test', '그 시험도 함께 돈다'], ['README.md', 'node --test test/a.test.js test/', '폴더의 시험이 모두 돈다'],
      ['README.md', 'npx eslint --plugin markdown .', '문서도 보는 확인'], ['README.md', 'npm run style', '문서도 보는 확인'], ['README.md', 'node scripts/scan.js', '시험인지 모른다'], ['README.md', 'mcp__unity__run_tests', '시험인지 모른다'],
    ];
    const x = room(t, { files: DOCS });
    for (const [file, command, why] of cases) {
      if (command.startsWith('mcp__')) x.mcp(x.lead, command); else x.shell(x.lead, command);
      x.fresh(x.lead, command); x.edit(x.lead, file);
      assert.match(x.say(x.lead, command), /통과한 뒤에 고친 것이 있음/, `${file} · ${command} · ${why}`);
    }
    const plain = room(t); // git 저장소가 아니면 누가 읽는지 찾을 수 없다
    plain.shell(plain.lead, TEST); plain.edit(plain.lead, 'README.md'); plain.stale(plain.lead, TEST);
  });
});

test('사본에서 고쳐 확인하고 합쳐도 그대로 인정한다. 되돌려 보낸 뒤 사본에서 또 고치면 다시 돌려야 한다', { timeout: 240_000 }, async (t) => {
  const h = await copyRoom(t, { 'a.txt': '1\n', 'b.txt': '1\n' });
  const { root, ids: [a, b] } = await h.give(['하나', '둘']);
  let n = 0;
  const edit = (id, name) => {
    const callId = `e${n += 1}`;
    h.edit(id, name, `${callId}\n`);
    h.events(id, [{ kind: 'tool', callId, name: 'Edit', edit: true, files: [path.join(h.copy(id).root, name)], signature: callId }, { kind: 'tool_result', callId, isError: false }]);
  };
  for (const [id, name] of [[a, 'a.txt'], [b, 'b.txt']]) { edit(id, name); h.shell(id, TEST); await h.finish(id, { checks: [claim(TEST)] }); }
  assert.deepEqual([a, b].map((id) => [h.status(id), h.report(id).checks[0].level]), [['reported', '검사됨'], ['reported', '검사됨']], '그 사이 원본에서 받은 남의 변경은 치지 않는다');
  assert.deepEqual([h.read('a.txt'), h.read('b.txt'), h.runner.checked.map((item) => item.command)], ['e1\n', 'e2\n', [TEST]]);

  h.ok(root, 'send_back', { id: b, reason: '더 고쳐라' }); h.end(root);
  await h.calm();
  const say = () => h.ok(b, 'report', done('끝', { checks: [claim(TEST)] }));
  assert.doesNotMatch(say(), /내려갑니다/, '아직 고치지 않았다');
  edit(b, 'b.txt'); assert.match(say(), /통과한 뒤에 고친 것이 있음\(b\.txt\)/);
  h.shell(b, TEST); assert.doesNotMatch(say(), /내려갑니다/);
});
