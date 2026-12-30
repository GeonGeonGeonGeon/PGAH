// 설치(scripts/setup.js)가 Claude Code 버전이 낮다는 안내를 보이는지 본다. 진짜 setup.js 를 임시 폴더에 옮겨 돌리고, 로그인 확인과 설치·빌드만 가짜로 바꾼다.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { freePort } from './port.js';

const SOURCE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const WHY = '버전 2.1.300 · Opus 5.6 을 쓰려면 2.1.354 이상이 필요함';
const UPGRADE = 'winget upgrade --id Anthropic.ClaudeCode -e';

async function setup(t, claude) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), '허브 설치 시험 '));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const put = (name, text) => { const file = path.join(root, name); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };
  for (const name of ['scripts/setup.js', 'scripts/launch.js', 'config/defaults.json']) put(name, fs.readFileSync(path.join(SOURCE, name)));
  put('package.json', '{ "type": "module" }');
  put('scripts/prepare.js', "export async function prepare() { console.log('가짜 설치와 빌드'); }");
  put('server/runner/logins.js', `export const checkLogins = async () => (${JSON.stringify({ claude, codex: { ok: false, why: '설치되어 있지 않음', fix: '코덱스 설치' } })});`);
  // 저장소 확인이 인터넷에 나가지 않게 자기 자신을 origin 으로 둔다
  for (const args of [['init', '-q'], ['remote', 'add', 'origin', root]]) assert.equal(spawnSync('git', args, { cwd: root, windowsHide: true }).status, 0);
  const env = { ...process.env, HUB_DATA: path.join(root, 'data'), HUB_PORT: String(await freePort()), HUB_FAKE: '1' };
  const child = spawn(process.execPath, [path.join(root, 'scripts', 'setup.js')], { cwd: root, env, windowsHide: true });
  let text = '';
  for (const stream of [child.stdout, child.stderr]) stream.setEncoding('utf8').on('data', (part) => { text += part; });
  const code = await new Promise((resolve) => { child.on('close', resolve); });
  return { code, text, tail: text.split('가짜 설치와 빌드')[1] ?? '', made: fs.existsSync(path.join(root, 'data')) };
}

test('버전이 낮으면 까닭과 올리는 명령을 점검과 끝에 보이고, 설치는 끝까지 한다', async (t) => {
  const { code, text, tail, made } = await setup(t, { ok: true, why: WHY, fix: UPGRADE });
  assert.equal(code, 0, text);
  assert.ok(made, 'data 폴더까지 만든다');
  assert.ok(text.includes(`! Claude: 로그인됨 · ${WHY}\n      올리는 명령  ${UPGRADE}`), text);
  assert.match(tail, /설치했습니다\./);
  assert.ok(tail.includes(WHY) && tail.includes(UPGRADE) && tail.includes('지금 그대로 써도 됩니다') && tail.includes("'다시 확인'"), tail);
  assert.doesNotMatch(text, /✗ Claude|Claude 버전|먼저 고칠 것/);
});

test('로그인 전이고 버전도 낮으면 로그인 명령과 올리는 명령을 함께 보인다. 고칠 것은 로그인뿐이다', async (t) => {
  const { code, text, tail, made } = await setup(t, { ok: false, why: '로그인되어 있지 않음', fix: 'claude auth login', old: { why: WHY, fix: UPGRADE } });
  assert.equal(code, 0, text);
  assert.ok(made, 'data 폴더까지 만든다');
  assert.ok(text.includes(`✗ Claude: 로그인되어 있지 않음\n      고치는 명령  claude auth login\n  ! Claude 버전: ${WHY}\n      올리는 명령  ${UPGRADE}\n`), text);
  assert.match(tail, /설치했습니다\. 먼저 고칠 것: Claude\. /);
  assert.ok(tail.includes(WHY) && tail.includes(UPGRADE) && tail.includes('로그인만 하면'), tail);
  assert.doesNotMatch(tail, /지금 그대로 써도/);
});

test('최신이거나 버전을 모르면 로그인됨만 보인다', async (t) => {
  const { code, text, tail } = await setup(t, { ok: true });
  assert.equal(code, 0, text);
  assert.match(text, /✓ Claude: 로그인됨\n/);
  assert.match(tail, /설치했습니다\./);
  assert.doesNotMatch(text, /올리는 명령|올리려면|! Claude|undefined|먼저 고칠 것/);
});

test('로그인되어 있지 않으면 지금처럼 고칠 것으로 보인다', async (t) => {
  const { code, text, tail } = await setup(t, { ok: false, why: '로그인되어 있지 않음', fix: 'claude auth login' });
  assert.equal(code, 0, text);
  assert.ok(text.includes('✗ Claude: 로그인되어 있지 않음\n      고치는 명령  claude auth login'), text);
  assert.match(tail, /먼저 고칠 것: Claude\./);
  assert.doesNotMatch(text, /올리는 명령|올리려면|! Claude|undefined/);
});
