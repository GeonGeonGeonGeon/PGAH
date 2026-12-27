// 어떤 모델로 돌릴지. 목록은 config/models.json 한 곳, 고른 값은 이 PC 의 설정에 있다.
import { RuleError, ROLE_LABEL } from './states.js';

export class Models {
  constructor(list) { this.list = list; }
  find(id) { return this.list.find((model) => model.id === id) ?? null; }
  family(provider, name) { return this.list.find((model) => model.provider === provider && model.model === name)?.family ?? name; }
  // 고른 값 { id, effort } 이 목록에 있는지
  check(choice, role) {
    if (role === 'verifier' && choice === 'off') return choice;
    const model = this.find(choice?.id);
    if (!model) throw new RuleError(`모델 목록에 없습니다: ${choice?.id ?? choice}`);
    if (choice.effort && !model.efforts.includes(choice.effort)) throw new RuleError(`${model.label} 에는 '${choice.effort}' 강도가 없습니다`);
    return { id: model.id, effort: choice.effort ?? null };
  }
}

// 이번 문제에만 고른 것 → 담당마다 고른 것 → 역할 기본값
export function modelFor(hub, issue, assignment) {
  const agent = assignment.agent_id ? hub.store.get('agents', assignment.agent_id) : null;
  const choice = issue.models?.[assignment.role] ?? agent?.model ?? hub.store.setting('roles')?.[assignment.role];
  if (!choice || choice === 'off') return null;
  const model = hub.models.find(choice.id);
  return model ? { provider: model.provider, model: model.model, effort: choice.effort ?? null } : null;
}

export function setRoles(hub, roles) {
  const next = {};
  for (const role of Object.keys(ROLE_LABEL)) {
    if (!roles?.[role]) throw new RuleError(`${ROLE_LABEL[role]} 모델을 골라 주세요`);
    next[role] = hub.models.check(roles[role], role);
  }
  hub.store.tx(() => hub.store.setSetting('roles', next));
  return next;
}
export const rolesReady = (hub) => Boolean(hub.store.setting('roles'));
