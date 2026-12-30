// AI 로그인 상태. 첫 실행과 설정이 함께 쓴다.
import { useState } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { call } from './api.js';
import { PROVIDER } from './format.js';
import { act, useHub } from './store.js';

// 버전이 낮다는 안내 { why, fix }. 로그인됐으면 까닭이 바로 오고, 로그인 전이면 old 에 따로 온다. 알리기만 하고 쓰는 것은 막지 않는다
const oldOf = (login) => (login.ok ? login.why && login : login.old);

const Command = ({ name, text }) => <div className="what">{name} <span className="mono">{text}</span></div>;

export function Logins() {
  const { state } = useHub();
  const [busy, setBusy] = useState(false);
  const check = async () => { setBusy(true); await act(() => call('/system/logins', {})); setBusy(false); };
  if (!state.logins) return <p className="quiet">로그인 상태를 확인하는 중</p>;
  const logins = Object.values(state.logins);
  return (
    <div className="rows">
      {Object.entries(state.logins).map(([id, login]) => {
        const old = oldOf(login);
        return (
          <div className="row" key={id}>
            <div className="grow">
              {PROVIDER[id] ?? id}
              {!login.ok && login.fix && <Command name={old ? '로그인하는 명령' : '고치는 명령'} text={login.fix} />}
              {old && <div className="tone-ask">{old.why}</div>}
              {old?.fix && <Command name="버전을 올리는 명령" text={old.fix} />}
            </div>
            <span className={login.ok ? 'tone-ok' : 'tone-ask'}>{login.ok ? '로그인됨' : login.why}</span>
          </div>
        );
      })}
      {logins.some((login) => !login.ok || oldOf(login)) && (
        <div className="row">
          <span className="grow what">터미널에서 명령을 실행한 뒤 다시 확인하세요.{logins.some(oldOf) && " 버전을 올리고 '다시 확인' 을 누르면 모델 이름도 잠시 뒤 바뀝니다."}</span>
          <Button size="sm" label="다시 확인" isLoading={busy} onClick={check} />
        </div>
      )}
    </div>
  );
}
