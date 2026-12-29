// 허브 코드가 바뀌어 재시작해야 적용될 때 맨 위에 뜨는 막대. 필요한지는 서버가 알려 주고(state.restartNeeded), 재시작은 사용자가 누를 때만 한다.
import { useEffect, useState } from 'react';
import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { runAction } from './actions.js';
import { useHub } from './store.js';
import { useStored } from './stored.js';

const what = (areas = []) => (!areas.includes('web') ? '허브 프로그램이' : areas.includes('server') ? '허브 프로그램과 화면이' : '허브 화면이');

export function RestartBar() {
  const { state, online, restart, updating } = useHub();
  const needed = state?.restartNeeded;
  const [closed, setClosed] = useStored('restart-closed', null); // 닫은 때의 key. 코드가 또 바뀌면 key 가 달라져 다시 뜬다
  const [sent, setSent] = useState(false); // 누른 뒤 서버의 소식이 오기 전에 또 눌리지 않게 한다
  // 필요 없어진 뒤 똑같이 다시 바뀐 것도 새로 바뀐 것이다. undefined 는 아직 모르는 것이라 닫은 기억을 지우지 않는다
  useEffect(() => { if (needed === null && closed !== null) setClosed(null); }, [needed, closed]);
  // 재시작·업데이트 중이거나 연결이 끊겼을 때는 그 알림(App.jsx)만 보인다
  if (!needed || needed.key === closed || !online || restart || updating) return null;
  const start = async () => { setSent(true); await runAction('restart'); setSent(false); };
  return (
    <div className="restart-bar">
      <Banner key={needed.key} container="section" status="info" role="status" title={`${what(needed.areas)} 바뀌어, 재시작해야 적용됩니다`}
        description={`${needed.working ? '아직 고치는 일이 있어, 끝난 뒤 재시작하면 한 번에 적용됩니다. ' : ''}재시작해도 실행 중인 일은 끊기지 않습니다`}
        endContent={<Button size="sm" variant="primary" label="재시작" isDisabled={sent} onClick={start} />}
        isDismissable dismissLabel="닫기" onDismiss={() => setClosed(needed.key)} />
    </div>
  );
}
