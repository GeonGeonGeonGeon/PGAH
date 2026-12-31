// Claude 의 쓰기 실행에서 허브가 모르는 도구가 검사 없이 지나가지 않는지. 어댑터가 만든 설정을 CLI 처럼 읽어 진짜 훅 프로세스를 띄운다.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import claude from '../server/runner/adapters/claude.js';

const HOOK = path.join(import.meta.dirname, '..', 'server', 'runner', 'hook.js');
// 2.1.337·2.1.348·2.1.358 의 쓰기 실행이 알려 준 도구 가운데 전부터 훅 없이 돌던 것. RemoteTrigger 는 로그인한 세션에, 자료 도구는 MCP 가 자료를 줄 때 보인다
const FREE = ['Agent', 'Task', 'CronCreate', 'CronDelete', 'CronList', 'EnterWorktree', 'ExitWorktree', 'ListAgents', 'Monitor', 'RemoteTrigger', 'ReportFindings', 'ScheduleWakeup', 'SendMessage', 'TaskStop', 'ToolSearch',
  'WebFetch', 'WebSearch', 'Workflow', 'ListMcpResourcesTool', 'ReadMcpResourceTool', 'ReadMcpResourceDirTool'];
const MCP = ['mcp__hub__report', 'mcp__hub__delegate', 'mcp__내-도구__파일_쓰기', 'mcp__playwright__browser_click'];
const CHECKED = ['Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'Bash', 'PowerShell', 'Read', 'Grep', 'Glob'];
// 아는 이름이 앞이나 뒤에 붙은 것, 대소문자만 다른 것도 모르는 도구다
const NEW = ['FileManager', 'REPL', 'BashSession', 'MultiBash', 'EditFile', 'AgentShell', 'monitor', 'mcp_run', 'Runmcp__x', 'Run-Command'];

const settings = (readOnly = false) => {
  const ctx = { node: process.execPath, hook: HOOK, servers: { hub: { command: 'x' }, playwright: { command: 'y' } }, cwd: process.cwd(), file: (name) => name, model: 'm', system: '', prompt: '', attachments: 'a', readOnly };
  return JSON.parse(claude.start(ctx).files['settings.json']).hooks;
};
// CLI 의 방식: 글자와 | 뿐이면 이름이 똑같은 것, 아니면 정규식
const matches = (matcher, name) => (/^[\w|]+$/.test(matcher) ? matcher.split('|').includes(name) : new RegExp(matcher).test(name));
const commandsFor = (list, name) => list.filter((item) => matches(item.matcher, name)).flatMap((item) => item.hooks.map((hook) => hook.command));

function makeRun(t) {
  const run = fs.mkdtempSync(path.join(os.tmpdir(), '모르는 도구 '));
  t.after(() => fs.rmSync(run, { recursive: true, force: true }));
  fs.writeFileSync(path.join(run, 'guard.json'), JSON.stringify({ token: 'x', root: 'C:\\일 폴더\\proj', readOnly: false, paths: ['src'], denyPaths: [], shell: 'bash', editTool: claude.editTool, output: `${run}/output`, trim: 'trim.js', open: [], off: [] }));
  return run;
}
// 설정에 적힌 훅 명령을 셸로 그대로 돌린다. 막으면 까닭, 아니면 null
const call = (run, command, tool, input = {}) => new Promise((resolve) => {
  const child = spawn(command, { shell: true, env: { ...process.env, HUB_RUN_DIR: run }, stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true });
  let out = '';
  child.stdout.on('data', (chunk) => { out += chunk; });
  child.on('close', () => { const said = out ? JSON.parse(out).hookSpecificOutput : null; resolve(said?.permissionDecision === 'deny' ? said.permissionDecisionReason : null); });
  child.stdin.end(JSON.stringify({ hook_event_name: 'PreToolUse', session_id: 's', tool_name: tool, tool_input: input, cwd: 'C:\\일 폴더\\proj' }));
});

test('모르는 도구는 막히고, 까닭과 대신 쓸 도구를 알려 준다', async (t) => {
  const run = makeRun(t);
  const said = await Promise.all(NEW.map((name) => {
    const commands = commandsFor(settings().PreToolUse, name);
    assert.equal(commands.length, 1, `훅이 한 번 걸려야 함: ${name}`);
    return call(run, commands[0], name, { command: 'echo hi', file_path: 'src/a.js' });
  }));
  said.forEach((reason, index) => {
    assert.match(reason ?? '', /허브가 모르는 도구라 실행하지 않았습니다/, NEW[index]);
    assert.ok(reason.includes(NEW[index]), '어느 도구인지');
    for (const word of ['Read', 'Edit·Write', 'Grep·Glob', 'Bash', '보고']) assert.ok(reason.includes(word), word);
  });
  assert.ok(settings().PreToolUse.every((item) => item.hooks.every((hook) => hook.onFailure === 'block')), '훅이 고장 나도 지나가지 않는다');
});

test('지금 쓰는 도구와 MCP 도구에는 훅을 띄우지 않고, 검사하던 도구는 전처럼 한 번만 검사한다', async (t) => {
  for (const readOnly of [false, true]) {
    const hooks = settings(readOnly);
    for (const name of [...FREE, ...MCP]) for (const [event, list] of Object.entries(hooks)) assert.deepEqual(commandsFor(list, name), [], `${event} ${name}`);
    for (const name of CHECKED) {
      const commands = commandsFor(hooks.PreToolUse, name);
      assert.equal(commands.length, 1, name);
      assert.doesNotMatch(commands[0], /unknown-tool/, name);
    }
  }
  const run = makeRun(t);
  const [bash] = commandsFor(settings().PreToolUse, 'Bash');
  const [free, push] = await Promise.all([call(run, bash, 'Bash', { command: 'git status' }), call(run, bash, 'Bash', { command: 'git push' })]);
  assert.equal(free, null);
  assert.match(push ?? '', /사용자가 직접/);
});

// CLI 는 도구의 옛 별칭도 matcher 와 견준다(진짜 CLI 에서 ListAgents 가 이렇게 걸렸다). 훅에는 진짜 이름이 온다
test('별칭 때문에 훅이 떠도 아는 도구는 지나간다', async (t) => {
  const run = makeRun(t);
  const [command] = commandsFor(settings().PreToolUse, '옛별칭');
  const names = [...FREE, ...MCP, ...CHECKED];
  const said = [];
  for (let i = 0; i < names.length; i += 8) said.push(...await Promise.all(names.slice(i, i + 8).map((name) => call(run, command, name))));
  assert.deepEqual(names.filter((_, index) => said[index] !== null), []);
});

test('인자 없이 부르는 옛 허브의 세션과 Codex 에서는 이름만으로 막지 않는다', async (t) => {
  const run = makeRun(t);
  const old = commandsFor(settings().PreToolUse, 'Read')[0];
  assert.deepEqual(await Promise.all([call(run, old, 'Read', { file_path: 'src/a.js' }), call(run, old, 'write_stdin', { chars: 'x' })]), [null, null]);
});
