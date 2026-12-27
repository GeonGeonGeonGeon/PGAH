// 설정의 '담당과 기억'. 볼 수만 있고, 고칠 때는 파일을 직접 연다.
import { useEffect, useState } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { call } from './api.js';
import { copy } from './parts.jsx';
import { useHub } from './store.js';
import { problem, toast } from './toasts.js';

function Profile({ profile, project }) {
  const [open, setOpen] = useState(false);
  const [rules, facts] = profile.sections.map((section) => section.items.length);
  const stale = profile.sections.flatMap((section) => section.items).filter((item) => item.stale).length;
  return (
    <div className="row" style={{ alignItems: 'flex-start' }}>
      <div className="grow">
        <button type="button" className="fold" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? '▾' : '▸'} {profile.name} <span className="quiet">· 규칙 {rules} · 사실 {facts}</span>{stale > 0 && <span className="tone-ask"> · 낡음 {stale}</span>}</button>
        <div className="what">{project} · {profile.area}{profile.paths.length > 0 && <> · <span className="mono">{profile.paths.join(', ')}</span></>}</div>
        {open && profile.sections.map(({ title, items }) => items.length > 0 && (
          <div key={title} style={{ marginTop: 8 }}><b>{title}</b><ul className="marks">{items.map((item, index) => <li key={index}>{item.stale && <span className="tone-ask">낡음 · </span>}{item.text}{(item.stale || item.where.length > 0) && <div className="what mono">{item.stale ?? item.where.join(' · ')}</div>}</li>)}</ul></div>
        ))}
      </div>
      <Button size="sm" label="파일 경로 복사" onClick={() => copy(profile.file).then(() => toast({ title: '경로를 복사했습니다', text: '편집기로 열어 고치면 다음부터 그대로 쓰입니다.', ms: 3500, key: 'copied' }))} />
    </div>
  );
}

export function ProfileList() {
  const { state } = useHub();
  const [list, setList] = useState(null);
  useEffect(() => { let live = true; call('/profiles').then((value) => { if (live) setList(value); }, (error) => problem(error.message)); return () => { live = false; }; }, [state.agents, state.projects]);
  return (
    <section className="box">
      <h2>담당과 기억</h2>
      <p className="quiet" style={{ margin: 0 }}>담당이 제안하고 내가 저장한 것입니다. 이 PC 의 파일에 있고, 직접 열어 고쳐도 됩니다.</p>
      <div className="rows">{list?.map((profile) => <Profile key={profile.id} profile={profile} project={state.projects.find((item) => item.id === profile.projectId)?.name} />)}</div>
      {list?.length === 0 && <p className="quiet" style={{ margin: 0 }}>아직 담당이 없습니다. 요청하면 오너가 맞는 담당을 제안합니다.</p>}
    </section>
  );
}
