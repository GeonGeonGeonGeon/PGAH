// 설정의 '등록한 기기'. 코드를 만들어 새 기기를 들이고, 잃어버리거나 안 쓰는 기기를 뺀다.
import { useEffect, useRef, useState } from 'react';
import { AlertDialog } from '@astryxdesign/core/AlertDialog';
import { Button } from '@astryxdesign/core/Button';
import { call } from './api.js';
import { clock, when } from './format.js';
import { act } from './store.js';
import { toast } from './toasts.js';

const CHECK_MS = 3000; // 코드를 띄워 둔 동안 새 기기가 들어왔는지 보는 간격

export function Devices() {
  const [list, setList] = useState(null);
  const [error, setError] = useState(null);
  const [code, setCode] = useState(null);
  const [asking, setAsking] = useState(null); // 해제할지 묻는 기기
  const [busy, setBusy] = useState(false);
  const known = useRef(null); // 코드를 만들 때 이미 있던 기기
  const load = () => call('/devices').then((value) => { setList(value); setError(null); return value; }, (failure) => { setError(failure.message); return null; });
  useEffect(() => { load(); }, []);
  useEffect(() => {
    if (!code) return undefined;
    const timer = setInterval(async () => {
      if (new Date(code.expiresAt) <= Date.now()) { setCode(null); toast({ title: '코드의 시간이 지났습니다', text: '필요하면 새로 만들어 주세요', key: 'device' }); return; }
      const added = (await load())?.find((device) => !known.current.has(device.id));
      if (!added) return;
      setCode(null);
      toast({ title: '기기를 등록했습니다', text: added.name, key: 'device' });
    }, CHECK_MS);
    return () => clearInterval(timer);
  }, [code]);
  const make = async () => {
    setBusy(true);
    const now = await load();
    if (now) {
      known.current = new Set(now.map((device) => device.id));
      const made = await act(() => call('/devices/code', {}));
      if (made) setCode(made);
    }
    setBusy(false);
  };
  const remove = async (device) => {
    setAsking(null);
    if (await act(() => call(`/devices/${device.id}`, undefined, { method: 'DELETE' }))) toast({ title: '기기를 해제했습니다', text: device.name, ms: 4000, key: 'device' });
    load();
  };
  return (
    <section className="box">
      <h2>등록한 기기</h2>
      <p className="quiet" style={{ margin: 0 }}>휴대폰처럼 밖에서 여는 기기입니다. 여기에 있는 기기만 들어올 수 있습니다.</p>
      {error && <p className="tone-fail" role="alert" style={{ margin: '8px 0 0' }}>기기 목록을 읽지 못했습니다: {error}</p>}
      <div className="rows">
        {list?.map((device) => (
          <div className="row" key={device.id}><div className="grow">{device.name}{device.current && <span className="tone-ok"> · 지금 이 기기</span>}<div className="what">{when(device.createdAt)} 에 등록{device.lastSeenAt && ` · 마지막 접속 ${when(device.lastSeenAt)}`}</div></div><Button size="sm" label="해제" onClick={() => setAsking(device)} /></div>
        ))}
        {list?.length === 0 && <div className="row quiet">등록한 기기가 없습니다</div>}
      </div>
      {code && <div className="device-code" role="status"><span className="quiet">새 기기의 화면에 이 코드를 넣어 주세요</span><b className="mono">{code.code}</b><span className="small">{clock(code.expiresAt)} 까지 한 번만 쓸 수 있습니다</span></div>}
      <div className="acts"><Button size="sm" label="새 코드 만들기" isLoading={busy} onClick={make} /></div>
      {asking && <AlertDialog isOpen onOpenChange={() => setAsking(null)} width={460} title={`${asking.name} 해제`} description={asking.current ? '지금 쓰고 있는 기기입니다. 해제하면 바로 나가지고, 다시 쓰려면 다른 기기에서 만든 코드가 필요합니다.' : '이 기기에서는 더 열 수 없습니다. 다시 쓰려면 새 코드로 등록해야 합니다.'} actionLabel="해제하기" cancelLabel="그만두기" onAction={() => remove(asking)} />}
    </section>
  );
}
