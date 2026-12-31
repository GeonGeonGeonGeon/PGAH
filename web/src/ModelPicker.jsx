// 역할마다 쓸 AI. 모델과 강도를 한 목록에서 고른다. 로그인된 AI 의 모델만 보인다.
import { Selector } from '@astryxdesign/core/Selector';
import { PROVIDER, ROLES, blockedWhy, modelName } from './format.js';
import { useHub } from './store.js';

const DEFAULT = 'default';
const OFF = 'off';
const keyOf = (choice) => (choice === OFF ? OFF : choice ? `${choice.id}:${choice.effort ?? ''}` : null);
const choiceOf = (key) => { if (key === OFF) return OFF; const at = key.lastIndexOf(':'); return { id: key.slice(0, at), effort: key.slice(at + 1) || null }; };

const rowsOf = (model) => (model.efforts.length ? model.efforts : ['']).map((effort) => { const choice = { id: model.id, effort }; return { value: keyOf(choice), label: modelName([model], choice) }; });
// 모델이 많아도 찾기 쉽게 회사별로 묶는다. 못 쓸 수 있는 모델(blocked)은 회사 묶음 뒤에 모델마다 따로 묶고 까닭을 제목에 적는다.
// 까닭은 서버의 짐작이라 실제로는 될 수 있다. 알리기만 하고 고르는 것은 막지 않는다
function sectionsOf(models) {
  return [...new Set(models.map((model) => model.provider))].flatMap((provider) => {
    const own = models.filter((model) => model.provider === provider);
    const plain = own.filter((model) => !model.blocked);
    return [
      ...(plain.length ? [{ type: 'section', title: PROVIDER[provider] ?? provider, options: plain.flatMap(rowsOf) }] : []),
      ...own.filter((model) => model.blocked).map((model) => ({ type: 'section', title: `${model.label} · 못 쓸 수 있음. ${model.blocked}`, options: rowsOf(model) })),
    ];
  });
}

// fallback: 고르지 않았을 때 쓰는 값의 이름. 있으면 맨 위에 '기본' 이 생긴다. base: 그 값 { id, effort }. 주면 못 쓸 수 있을 때 까닭도 보인다. off: '사용 안 함' 을 보일지
export function ModelSelect({ label, value, onChange, fallback = null, base = null, off = false, width = 260 }) {
  const { state } = useHub();
  const usable = state.models.filter((model) => state.logins?.[model.provider]?.ok !== false || model.id === value?.id);
  const options = [
    ...(fallback ? [{ value: DEFAULT, label: `기본 (${fallback})` }] : []),
    ...sectionsOf(usable),
    ...(off ? [{ value: OFF, label: '사용 안 함' }] : []),
  ];
  const why = blockedWhy(state.models, value ?? base);
  return (
    <Selector label={label} presentation="adaptive" isLabelHidden size="sm" width={width} hasSearch searchPlaceholder="모델 찾기" placeholder="고르기" options={options}
      status={why ? { type: 'warning', message: `${value ? '고른' : '기본'} 모델을 못 쓸 수 있습니다. ${why}` } : undefined} statusVariant="detached"
      value={keyOf(value) ?? (fallback ? DEFAULT : undefined)} onChange={(key) => onChange(key === DEFAULT ? null : choiceOf(key))} />
  );
}

// 이번 문제만 바꾸기. value 는 { 역할: 고른 것 } 이고 없는 역할은 기본값을 쓴다
export function IssueModels({ value, onChange }) {
  const { state } = useHub();
  const change = (role, choice) => {
    const { [role]: _, ...rest } = value ?? {};
    const next = choice ? { ...rest, [role]: choice } : rest;
    onChange(Object.keys(next).length ? next : null);
  };
  return (
    <div className="models">
      <b>이번 문제만 모델 바꾸기</b>
      {ROLES.map(({ id, name }) => (
        <div className="row" key={id}><span>{name}</span><ModelSelect label={`${name} 모델`} width={300} value={value?.[id] ?? null} fallback={modelName(state.models, state.roles?.[id])} base={state.roles?.[id]} off={id === 'verifier'} onChange={(choice) => change(id, choice)} /></div>
      ))}
      <span className="small">아직 시작하지 않은 일부터 적용합니다. 설정의 기본값은 그대로입니다.</span>
    </div>
  );
}
