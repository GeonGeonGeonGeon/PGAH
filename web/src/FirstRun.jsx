// 처음 한 번: 역할마다 쓸 AI 를 고르고, 프로젝트 폴더를 등록한다.
import { useState } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { call } from './api.js';
import { ROLES } from './format.js';
import { Logins } from './Logins.jsx';
import { ModelSelect } from './ModelPicker.jsx';
import { ProjectForm, Removed } from './Projects.jsx';
import { act, useHub } from './store.js';

// 로그인된 AI 로 고를 수 있는 처음 값. 검증자는 되도록 다른 회사 것을 쓴다
const SUGGEST = { owner: [['claude-opus', 'high'], ['gpt-6.3-astra', 'high']], lead: [['claude-opus', 'high'], ['gpt-6.3-astra', 'high']], worker: [['claude-sonnet', 'medium'], ['gpt-6.2-sol', 'medium']], verifier: [['gpt-6.3-astra', 'high'], ['claude-opus', 'high']] };
function suggested(state) {
  const usable = (id) => { const model = state.models.find((item) => item.id === id); return model && state.logins?.[model.provider]?.ok; };
  return Object.fromEntries(Object.entries(SUGGEST).flatMap(([role, list]) => { const found = list.find(([id]) => usable(id)); return found ? [[role, { id: found[0], effort: found[1] }]] : []; }));
}

function Roles() {
  const { state } = useHub();
  const [picked, setPicked] = useState({});
  const roles = { ...suggested(state), ...picked };
  const none = state.logins && !Object.values(state.logins).some((login) => login.ok);
  return (
    <div className="first">
      <div className="quiet">1 / 2</div><h1>어떤 AI 에게 맡길까요?</h1><p>나중에 설정에서 언제든 바꿀 수 있습니다.</p>
      <div className="box rows" style={{ marginBottom: 16 }}>{ROLES.map(({ id, name, what }) => <div className="row" key={id} style={{ padding: '12px 0' }}><div className="grow"><b>{name}</b><div className="what">{what}</div></div><ModelSelect label={`${name} 모델`} value={roles[id] ?? null} off={id === 'verifier'} onChange={(choice) => setPicked({ ...picked, [id]: choice })} /></div>)}</div>
      <div className="box"><Logins /></div>
      <div className="foot"><Button variant="primary" label="다음: 프로젝트 폴더 고르기" isDisabled={none || ROLES.some(({ id }) => !roles[id])} onClick={() => act(() => call('/roles', roles))} /></div>
      <p className="quiet">목록에는 로그인된 AI 만 나옵니다. 검증자는 '사용 안 함' 도 고를 수 있습니다.</p>
    </div>
  );
}

export function FirstRun() {
  const { state } = useHub();
  return (
    <main className="main"><div className="body" data-scroll>
      {!state.roles ? <Roles /> : <div className="first">{!state.removed.length && <div className="quiet">2 / 2</div>}<h1>어떤 프로젝트를 맡길까요?</h1><p>AI 는 이 폴더 안에서만 일합니다.</p><ProjectForm action="시작" /><Removed /></div>}
    </div></main>
  );
}
