// 등록된 툴(use_tool). 실행은 CLI 옆의 다리(bridge.js)가 하고, 서버는 명령을 내주고 결과를 센다. 연속 2번 실패하면 끈다(7장).
import { RuleError } from '../core/states.js';
import { toolsFor } from '../core/tools.js';
import { folderOf } from '../core/areas.js';
import { splitCommand } from '../shared/argv.js';

const MAX_FAILS = 2;

export function beginTool({ hub, me, project }, { name, args }) {
  const tool = toolsFor(hub, project.id).find((item) => item.name === name);
  if (!tool) {
    const off = hub.store.one('SELECT * FROM tools WHERE name = ? AND enabled = 0', name);
    throw new RuleError(off ? `'${name}' 툴은 꺼져 있습니다(${off.disabled_reason ?? '사용자가 끔'}). 다른 방법을 쓰세요` : `'${name}' 툴이 없습니다`);
  }
  const base = splitCommand(tool.command);
  if (/\.(cmd|bat)$/i.test(base[0]) || /^(cmd|powershell|pwsh|bash|dash|zsh|sh)(\.exe)?$/i.test(base[0].split(/[\\/]/).pop())) {
    const bad = args.find((arg) => /[&|<>^%"'`$;\n]/.test(arg));
    if (bad) throw new RuleError(`셸로 도는 툴이라 인자에 특수 기호를 쓸 수 없습니다: ${bad}`);
  }
  return { exec: { argv: [...base, ...args], cwd: folderOf(hub, me) } };
}

const quote = (arg) => (/[\s"]/.test(arg) ? `"${arg.replaceAll('"', '\\"')}"` : arg);

// done: { exitCode, output }. 실행 기록에도 남겨 증거로 쓸 수 있게 한다
export function endTool({ hub, run, me, project }, { name, args }, done) {
  const tool = hub.store.one('SELECT * FROM tools WHERE name = ?', name);
  const failed = done.exitCode !== 0;
  const command = [...splitCommand(tool.command), ...args].map(quote).join(' ');
  const callId = `tool-${done.id}`;
  const event = { run_id: run.id, assignment_id: me.id, at: hub.now(), call_id: callId, name: 'use_tool' };
  hub.store.insert('events', { ...event, kind: 'exec', command, data: { tool: name } });
  hub.store.insert('events', { ...event, kind: 'tool_result', is_error: failed, exit_code: done.exitCode, data: { text: done.output.slice(0, 2000) } });
  const streak = failed ? tool.fail_streak + 1 : 0;
  const off = streak >= MAX_FAILS && tool.enabled;
  hub.store.update('tools', tool.id, { fail_streak: streak, ...(off && { enabled: 0, disabled_reason: `연속 ${streak}번 실패` }) });
  if (off) {
    hub.store.insert('messages', { issue_id: me.issue_id, sender: 'system', text: `'${name}' 툴이 연속 ${streak}번 실패해 껐습니다. 설정에서 다시 켤 수 있습니다.`, meta: { kind: 'tool-off', tool: name, projectId: project.id }, created_at: hub.now() });
    hub.touch(me.issue_id);
  }
  const head = `실행한 명령: ${command}\n종료 코드: ${done.exitCode}`;
  return { text: `${head}${off ? '\n연속으로 실패해 이 툴을 껐습니다. 다른 방법을 쓰세요.' : ''}\n\n${done.output}`, isError: failed };
}
