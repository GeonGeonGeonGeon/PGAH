// 어떤 모델로 돌릴지. 목록은 config/models.json 에 있고, Codex 의 것은 설치된 CLI 가 알려 주면 그것을 쓴다. 고른 값은 이 PC 의 설정에 있다.
import { RuleError, ROLE_LABEL } from './states.js';

// 'claude-opus-5-6' → '5.6'. 뒤에 붙는 날짜(claude-opus-4-20250514)는 버전이 아니다. 별칭이 다른 계열을 가리키면 모르는 것으로 본다
const versionOf = (alias, id) => id?.match(new RegExp(`claude-${alias}-(\\d{1,2})(?:-(\\d{1,2}))?(?!\\d)`))?.slice(1).filter(Boolean).join('.') ?? null;

const MISSING = {
  codex: '설치된 Codex 의 모델 목록에 없습니다. 내 계정에서 쓸 수 없거나 없어진 모델일 수 있습니다',
  claude: '설치된 Claude Code 의 모델 목록에 없습니다. 내 계정이나 조직 설정에서 쓸 수 없는 모델일 수 있습니다',
};

export class Models {
  #running = {}; // CLI 가 알려 준, 별칭마다 지금 실제로 도는 모델. 저장하지 않는다. 다음에 켤 때는 달라졌을 수 있다
  #file; #codex = null; // 설치된 Codex 가 알려 준 목록. 묻지 못했으면 null 이고 파일의 목록을 그대로 쓴다
  #known; // 본 적 있는 모든 모델. 목록에서 빠져도 이미 골라 둔 설정과 지난 배정은 여기서 찾는다
  // seen: 앞서 Codex 가 알려 준 것 가운데 파일에 없는 것(remembered). 켜자마자, 또는 Codex 에 묻지 못해도 골라 둔 모델로 돌 수 있어야 한다
  constructor(list, seen = []) {
    this.#file = list;
    this.list = list; // 지금 고를 수 있게 보이는 것
    this.#known = new Map([...seen, ...list].map((model) => [model.id, model]));
  }
  // answer: [{ model, label, efforts, hidden }] 또는 null(묻지 못함). 바뀌었으면 true
  setCodex(answer) {
    if (JSON.stringify(answer) === JSON.stringify(this.#codex)) return false;
    this.#codex = answer;
    const own = this.#file.filter((model) => model.provider === 'codex');
    // 파일에 있는 모델은 id·이름·계열을 그대로 두어 저장된 설정과 한도가 이어지게 한다
    const told = (answer ?? []).filter((item) => !item.hidden).map(({ model, label, efforts }) => {
      const mine = own.find((item) => item.model === model);
      return { id: mine?.id ?? model, provider: 'codex', model, label: mine?.label ?? label, family: mine?.family ?? model, efforts: efforts.length ? efforts : mine?.efforts ?? [] };
    });
    // Codex 가 알려 주지 않은 파일의 모델은 까닭(blocked)과 함께 남기고, 숨긴 것은 뺀다
    this.list = answer ? [...this.#file.filter((model) => model.provider !== 'codex'), ...told, ...own.filter((model) => !answer.some((item) => item.model === model.model))] : this.#file;
    for (const model of this.list) this.#known.set(model.id, model);
    return true;
  }
  remembered() { return [...this.#known.values()].filter((model) => !this.#file.some((item) => item.id === model.id)); }
  // 고르는 목록. picked 는 이미 골라 둔 id 로, 목록에서 빠졌어도 함께 보인다
  choices(picked) {
    const lost = [...this.#known.values()].filter((model) => picked.has(model.id) && !this.list.some((item) => item.id === model.id));
    return [...this.list, ...lost].map((model) => ({ ...model, label: this.label(model), blocked: this.blocked(model) }));
  }
  // 내 계정에서 쓸 수 없다고 볼 까닭. 알 수 없거나 쓸 수 있으면 null. 알리기만 하고 고르거나 돌리는 것은 막지 않는다
  blocked({ provider, model }) {
    if (provider === 'codex') return !this.#codex || this.#codex.some((item) => item.model === model) ? null : MISSING.codex;
    // 막힌 모델은 별칭이 빠진 채로 온다. 기본값(default)이 같은 계열이면 쓸 수 있는 것이다
    const told = provider === 'claude' ? this.#running.claude ?? {} : {};
    return !Object.keys(told).length || told[model] || Object.values(told).some((id) => versionOf(model, id)) ? null : MISSING.claude;
  }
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
  find(id) { return this.#known.get(id) ?? null; }
  // 배정에 남은 제공자와 모델 이름으로 찾는다
  of(provider, name) { return [...this.#known.values()].find((model) => model.provider === provider && model.model === name) ?? null; }
  family(provider, name) { return this.of(provider, name)?.family ?? name; }
  // 고른 값 { id, effort } 이 아는 모델인지
  check(choice, role) {
    if (role === 'verifier' && choice === 'off') return choice;
    const model = this.find(choice?.id);
    if (!model) throw new RuleError(`모델 목록에 없습니다: ${choice?.id ?? choice}`);
    if (choice.effort && !model.efforts.includes(choice.effort)) throw new RuleError(`${this.label(model)} 에는'${choice.effort}' 강도가 없습니다`);
    return { id: model.id, effort: choice.effort ?? null };
  }
}

// 화면에 보일 고르는 목록. 역할·담당·열린 문제에 골라 둔 것은 새 목록에 없어도 남긴다
export function modelsView(hub) {
  const picks = [
    ...Object.values(hub.store.setting('roles') ?? {}),
    ...hub.store.all('SELECT model_json FROM agents WHERE model_json IS NOT NULL').map((agent) => agent.model),
    ...hub.store.all("SELECT models_json FROM issues WHERE status = 'open' AND models_json IS NOT NULL").flatMap((issue) => Object.values(issue.models ?? {})),
  ];
  return hub.models.choices(new Set(picks.map((choice) => choice?.id))).map(({ id, provider, label, efforts, blocked }) => ({ id, provider, label, efforts, blocked }));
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
