// 처음 한 번: 역할마다 쓸 AI 를 고르고, 프로젝트 폴더를 등록한다. 프로젝트를 모두 제거했을 때도 홈 자리에 둘째 단계가 보인다.
import { useEffect, useRef, useState } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { call } from './api.js';
import { ROLES } from './format.js';
import { Logins } from './Logins.jsx';
import { ModelSelect } from './ModelPicker.jsx';
import { ProjectForm, Removed } from './Projects.jsx';
import { go } from './route.js';
import { act, useHub } from './store.js';
import { useStored, writeStored } from './stored.js';

const BACK = '~first-back'; // 둘째 단계에서 AI 고르기로 돌아왔는지
const WRITTEN = '~first-project'; // 둘째 단계에서 쓰던 폴더와 이름. 앞 단계나 설정에 다녀와도 남는다
// 프로젝트가 없을 때의 홈. AI 고르기로 돌아와 있었어도 프로젝트를 추가하는 화면이 보인다
export const showAdd = () => { writeStored(BACK, null); go('/'); };

// 로그인된 AI 로 고를 수 있는 처음 값. 못 쓸 수 있는 모델(blocked)은 먼저 권하지 않는다. 검증자는 되도록 다른 회사 것을 쓴다
const SUGGEST = { owner: [['claude-opus', 'high'], ['gpt-6.3-astra', 'high']], lead: [['claude-opus', 'high'], ['gpt-6.3-astra', 'high']], worker: [['claude-sonnet', 'medium'], ['gpt-6.2-sol', 'medium']], verifier: [['gpt-6.3-astra', 'high'], ['claude-opus', 'high']] };
function suggested(state) {
  const usable = (id) => { const model = state.models.find((item) => item.id === id); return model && !model.blocked && state.logins?.[model.provider]?.ok; };
  return Object.fromEntries(Object.entries(SUGGEST).flatMap(([role, list]) => { const found = list.find(([id]) => usable(id)); return found ? [[role, { id: found[0], effort: found[1] }]] : []; }));
}

// 돌아온 것이면(isBack) 추천값이 아니라 저장해 둔 것을 골라 두고, 바꾼 것이 있을 때만 다시 저장한다
function Roles({ isBack, onNext }) {
  const { state } = useHub();
  const [picked, setPicked] = useState({});
  const title = useRef(null);
  useEffect(() => { if (isBack) title.current?.focus(); }, []);
  const roles = { ...(state.roles ?? suggested(state)), ...picked };
  const isKept = isBack && !Object.keys(picked).length;
  const none = state.logins && !Object.values(state.logins).some((login) => login.ok);
  const next = async () => { if (isKept || await act(() => call('/roles', roles))) onNext(); };
  return (
    <div className="first">
      {!state.removed.length && <div className="quiet">1 / 2</div>}<h1 ref={title} tabIndex={-1}>어떤 AI 에게 맡길까요?</h1><p>나중에 설정에서 언제든 바꿀 수 있습니다.</p>
      <div className="box rows" style={{ marginBottom: 16 }}>{ROLES.map(({ id, name, what }) => <div className="row" key={id} style={{ padding: '12px 0' }}><div className="grow"><b>{name}</b><div className="what">{what}</div></div><ModelSelect label={`${name} 모델`} value={roles[id] ?? null} off={id === 'verifier'} onChange={(choice) => setPicked({ ...picked, [id]: choice })} /></div>)}</div>
      <div className="box"><Logins /></div>
      <div className="foot"><Button variant="primary" label="다음: 프로젝트 폴더 고르기" isDisabled={!isKept && (none || ROLES.some(({ id }) => !roles[id]))} onClick={next} /></div>
      <p className="quiet">목록에는 로그인된 AI 만 나옵니다. 검증자는 '사용 안 함' 도 고를 수 있습니다.</p>
    </div>
  );
}

export function FirstRun() {
  const { state } = useHub();
  const [isBack, setBack] = useStored(BACK, false);
  return (
    <main className="main"><div className="body" data-scroll>
      {!state.roles || isBack ? <Roles isBack={Boolean(state.roles)} onNext={() => setBack(null)} /> : (
        <div className="first">
          {!state.removed.length && <div className="quiet">2 / 2</div>}<h1>어떤 프로젝트를 맡길까요?</h1><p>AI 는 이 폴더 안에서만 일합니다.</p>
          <ProjectForm action="시작" keep={WRITTEN}><Button variant="ghost" label="이전: AI 고르기" onClick={() => setBack(true)} /></ProjectForm>
          <Removed />
        </div>
      )}
    </div></main>
  );
}
