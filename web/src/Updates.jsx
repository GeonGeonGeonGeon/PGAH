// 허브의 버전. 설정의 '버전' 칸과, 업데이트한 뒤 한 번 보이는 소식.
import { useEffect, useState } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { call } from './api.js';
import { when } from './format.js';
import { act, useHub } from './store.js';
import { readStored, writeStored } from './stored.js';
import { toast } from './toasts.js';

const about = ({ state, tag, why }) => ({
  latest: ['최신 버전입니다', ''],
  waiting: [`${tag} 이 나왔습니다. 실행 중인 일이 모두 끝나면 저절로 바뀝니다`, ''],
  blocked: [`${tag} 이 나왔지만 업데이트하지 않습니다`, why],
  failed: [`${tag} 은 업데이트하지 못해 다음 버전을 기다립니다`, ''],
  unreachable: ['새 버전을 확인하지 못했습니다', why],
})[state];

export function useUpdateNews() {
  const update = useHub().state?.update;
  const { news, last, notes, state, tag, why } = update ?? {};
  useEffect(() => {
    if (!news) return;
    const done = last.status === 'done';
    toast({
      title: done ? `${last.tag} 으로 업데이트됨` : `${last.tag} 으로 업데이트하지 못해 v${last.from} 으로 되돌렸습니다`,
      text: done ? notes : `실패한 단계: ${last.step}\n담당·기억·기록은 그대로입니다. 까닭은 설정의 버전에 있습니다`,
      tone: done ? null : 'error', ms: 0, key: 'update', onClose: () => call('/system/update/seen', {}).catch(() => {}),
    });
  }, [news, last?.at]);
  // 막힌 까닭이 바뀔 때만 다시 알린다
  useEffect(() => {
    const now = state === 'blocked' ? `${tag} ${why}` : null;
    if (!now || readStored('update-blocked') === now) return;
    writeStored('update-blocked', now);
    toast({ title: about(update)[0], text: why, ms: 0, key: 'update-blocked' });
  }, [state, tag, why]);
}

export function Version() {
  const { state } = useHub();
  const [busy, setBusy] = useState(false);
  const { update } = state;
  const { last } = update;
  const [text, why] = about(update);
  const check = async () => { setBusy(true); await act(() => call('/system/update', {})); setBusy(false); };
  return (
    <section className="box">
      <h2>버전</h2>
      <div className="rows">
        <div className="row">
          <div className="grow">v{state.version}<div className={`what${update.state === 'blocked' || update.state === 'failed' ? ' tone-ask' : ''}`}>{update.at ? text : '아직 확인하지 않았습니다'}</div>{why && <div className="what">{why}</div>}{update.at && <div className="what">{when(update.at)} 확인 · 켤 때와 하루 한 번 저절로 확인합니다</div>}</div>
          <Button size="sm" label="지금 확인" isLoading={busy} onClick={check} />
        </div>
        {last && <div className="row"><div className="grow">{when(last.at)} · {last.status === 'done' ? `v${last.from} 에서 ${last.tag} 으로 업데이트됨` : `${last.tag} 업데이트 실패 · v${last.from} 으로 되돌림`}{last.status === 'failed' && <div className="what">실패한 단계: {last.step}</div>}{last.output && <details><summary className="what">까닭 보기</summary><pre className="code mono">{last.output}</pre></details>}</div></div>}
        {update.notes && <div className="row"><details className="grow"><summary>v{state.version} 에서 바뀐 점</summary><p className="what" style={{ whiteSpace: 'pre-wrap' }}>{update.notes}</p></details></div>}
      </div>
    </section>
  );
}
