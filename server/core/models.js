// 어떤 모델로 돌릴지. 목록은 config/models.json 한 곳, 고른 값은 이 PC 의 설정에 있다.
import { RuleError, ROLE_LABEL } from './states.js';

// 'claude-opus-5-6' → '5.6'. 뒤에 붙는 날짜(claude-opus-4-20250514)는 버전이 아니다. 별칭이 다른 계열을 가리키면 모르는 것으로 본다
const versionOf = (alias, id) => id?.match(new RegExp(`claude-${alias}-(\\d{1,2})(?:-(\\d{1,2}))?(?!\\d)`))?.slice(1).filter(Boolean).join('.') ?? null;

export class Models {
  #running = {}; // CLI 가 알려 준, 별칭마다 지금 실제로 도는 모델. 저장하지 않는다. 다음에 켤 때는 달라졌을 수 있다
  constructor(list) { this.list = list; }
  // 화면에 보일 이름. 실제로 도는 모델(id)을 알 때만 버전을 붙인다. 따로 주지 않으면 지금 고르면 돌 모델이다
  label(model, id = this.#running[model.provider]?.[model.model] ?? null) {
    const version = versionOf(model.model, id);
    return version ? `${model.label} ${version}` : model.label;
  }
  shown() { return this.list.map((model) => ({ ...model, label: this.label(model) })); }
  runs(provider, name, id) { return this.#running[provider]?.[name] === id; }
  // 바뀌었으면 true
  setRunning(next) {
    const isNew = JSON.stringify(next) !== JSON.stringify(this.#running);
    this.#running = next;
    return isNew;
  }
  find(id) { return this.list.find((model) => model.id === id) ?? null; }
  family(provider, name) { return this.list.find((model) => model.provider === provider && model.model === name)?.family ?? name; }
  // 고른 값 { id, effort } 이 목록에 있는지
  check(choice, role) {
    if (role === 'verifier' && choice === 'off') return choice;
    const model = this.find(choice?.id);
    if (!model) throw new RuleError(`모델 목록에 없습니다: ${choice?.id ?? choice}`);
    if (choice.effort && !model.efforts.includes(choice.effort)) throw new RuleError(`${this.label(model)} 에는'${choice.effort}' 강도가 없습니다`);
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
