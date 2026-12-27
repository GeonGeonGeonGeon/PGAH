// AI 로그인 상태. 첫 실행과 설정이 함께 쓴다.
import { useState } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { call } from './api.js';
import { PROVIDER } from './format.js';
import { act, useHub } from './store.js';

export function Logins() {
  const { state } = useHub();
  const [busy, setBusy] = useState(false);
  const check = async () => { setBusy(true); await act(() => call('/system/logins', {})); setBusy(false); };
  if (!state.logins) return <p className="quiet">로그인 상태를 확인하는 중</p>;
  return (
    <div className="rows">
      {Object.entries(state.logins).map(([id, login]) => (
        <div className="row" key={id}><span className="grow">{PROVIDER[id] ?? id}{login.fix && <div className="what">고치는 명령 <span className="mono">{login.fix}</span></div>}</span><span className={login.ok ? 'tone-ok' : 'tone-ask'}>{login.ok ? '로그인됨' : login.why}</span></div>
      ))}
      {Object.values(state.logins).some((login) => !login.ok) && <div className="row"><span className="grow what">터미널에서 명령을 실행한 뒤 다시 확인하세요.</span><Button size="sm" label="다시 확인" isLoading={busy} onClick={check} /></div>}
    </div>
  );
}
