// 등록된 툴의 목록 관리. 실행은 mcp/registered.js 에 있다.
import { RuleError } from './states.js';

// 이 프로젝트에서 쓸 수 있는 툴
export const toolsFor = (hub, projectId) => hub.store.all('SELECT * FROM tools WHERE enabled = 1 ORDER BY name')
  .filter((tool) => !tool.projects?.length || tool.projects.includes(projectId));

export function addTool(hub, { name, purpose, command, input = null, projects = null }) {
  for (const [label, value] of Object.entries({ 이름: name, 용도: purpose, '실행 명령': command })) if (!String(value ?? '').trim()) throw new RuleError(`${label} 을 적어 주세요`);
  if (hub.store.one('SELECT id FROM tools WHERE name = ?', name.trim())) throw new RuleError(`같은 이름의 툴이 있습니다: ${name}`);
  return hub.store.insert('tools', { name: name.trim(), purpose: purpose.trim(), command: command.trim(), input, projects: projects?.length ? projects : null, created_at: hub.now() });
}
export function setTool(hub, id, { name, purpose, command, input, projects, enabled }) {
  const tool = hub.store.get('tools', id);
  if (!tool) throw new RuleError('없는 툴입니다');
  for (const [label, value] of Object.entries({ 이름: name, 용도: purpose, '실행 명령': command })) if (value !== undefined && !String(value ?? '').trim()) throw new RuleError(`${label} 을 적어 주세요`);
  if (name !== undefined && hub.store.one('SELECT id FROM tools WHERE name = ? AND id <> ?', name.trim(), id)) throw new RuleError(`같은 이름의 툴이 있습니다: ${name}`);
  hub.store.update('tools', id, { name: name?.trim(), purpose: purpose?.trim(), command: command?.trim(), input, projects, ...(enabled !== undefined && { enabled, disabled_reason: enabled ? null : '사용자가 끔', fail_streak: 0 }) });
}
