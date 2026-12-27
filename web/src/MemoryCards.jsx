// 기억에 관한 카드: 담당이 제안한 것을 저장할지, 쌓인 것을 정리할지. 완료한 문제에서도 답할 수 있다.
import { useState } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { call } from './api.js';
import { Card } from './Cards.jsx';
import { act } from './store.js';
import { settle } from './todos.js';

const Item = ({ item, sign, children }) => <div className="row memory"><div className={`grow${sign === '−' ? ' gone' : ''}`}>{sign && <span aria-hidden="true">{sign} </span>}{item.text}{item.where.length > 0 && <div className="what mono">{item.where.join(' · ')}</div>}</div>{children}</div>;

function Suggested({ issueId, items }) {
  const [busy, setBusy] = useState(false);
  // 남은 것이 있으면 이 카드에 머물고, 다 정했으면 다음 답할 것으로 간다
  const send = async (save, drop) => {
    setBusy(true);
    const work = () => call(`/issues/${issueId}/memories`, { save, drop });
    await (save.length + drop.length < items.length ? act(work) : settle(issueId, work, { home: true }));
    setBusy(false);
  };
  const ids = items.map((item) => item.id);
  const many = items.length > 1;
  return (
    <Card todo={`memory:${issueId}`} by={[...new Set(items.map((item) => item.by))].join(', ')} title="다음을 위해 기억해 둘까요?">
      <div className="rows">{items.map((item, index) => (
        <Item key={item.id} item={item}>
          <Button data-first={many ? undefined : ''} size="sm" variant={many ? 'secondary' : 'primary'} label="기억하기" aria-label={`${index + 1}번 기억하기`} isDisabled={busy} onClick={() => send([item.id], [])} />
          <Button size="sm" variant="ghost" label="버리기" aria-label={`${index + 1}번 버리기`} isDisabled={busy} onClick={() => send([], [item.id])} />
        </Item>
      ))}</div>
      {many && <div className="acts"><Button data-first size="sm" variant="primary" label="모두 기억하기" isDisabled={busy} onClick={() => send(ids, [])} /><Button size="sm" label="모두 버리기" isDisabled={busy} onClick={() => send([], ids)} /></div>}
    </Card>
  );
}

function Tidy({ issueId, tidy }) {
  const [busy, setBusy] = useState(false);
  const decide = async (approve) => { setBusy(true); await settle(issueId, () => call(`/tidies/${tidy.id}`, { approve }), { home: true }); setBusy(false); };
  const lines = [...tidy.removed.map((item) => ['−', item]), ...tidy.added.map((item) => ['+', item])];
  return (
    <Card todo={`tidy:${tidy.id}`} by={tidy.by} title={`쌓인 기억 ${tidy.before}개를 ${tidy.after}개로 정리할까요?`}>
      <div className="quiet">겹치거나 낡은 것을 줄인 안입니다. 아래에 없는 기억은 그대로 둡니다.</div>
      <div className="rows">{lines.map(([sign, item], index) => <Item key={index} item={item} sign={sign} />)}</div>
      <div className="acts"><Button data-first size="sm" variant="primary" label="정리하기" isDisabled={busy} onClick={() => decide(true)} /><Button size="sm" label="그대로 두기" isDisabled={busy} onClick={() => decide(false)} /></div>
    </Card>
  );
}

export const MemoryCards = ({ view }) => <>{view.memories.length > 0 && <Suggested issueId={view.issue.id} items={view.memories} />}{view.tidies.map((tidy) => <Tidy key={tidy.id} issueId={view.issue.id} tidy={tidy} />)}</>;
