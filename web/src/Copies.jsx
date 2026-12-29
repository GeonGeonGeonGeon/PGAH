// 설정의 프로젝트마다 있는 사본 방식: 켜고 끄기, 사본에 함께 담을 파일, 남아 있는 사본. 스위치를 누르기 전에는 켜지 않는다.
import { useEffect, useRef, useState } from 'react';
import { AlertDialog } from '@astryxdesign/core/AlertDialog';
import { Button } from '@astryxdesign/core/Button';
import { CheckboxInput } from '@astryxdesign/core/CheckboxInput';
import { Switch } from '@astryxdesign/core/Switch';
import { call } from './api.js';
import { copyState, copyWhy, size } from './format.js';
import { Fold } from './parts.jsx';
import { go, issuePath } from './route.js';
import { act, useHub } from './store.js';
import { toast } from './toasts.js';

const AGAIN_MS = 15_000; // 사본이 남아 있는 동안 다시 읽는 간격
const isWorking = ({ state }) => state === 'working' || state === 'merging';
const isKnown = ({ bytes }) => Number.isFinite(bytes);

// 이 주소가 아직 없는 허브면 null. call 은 응답 번호를 알려 주지 않아 여기서 읽는다
async function read(id) {
  const response = await fetch(`/api/projects/${id}/copies`).catch(() => { throw new Error('허브에 닿지 않습니다'); });
  if (response.status === 404) return null;
  const value = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(value.error ?? `요청이 실패했습니다(${response.status})`);
  return value;
}

function Carry({ left, carry, busy, onChange }) {
  const all = [...new Set([...carry, ...left])].sort();
  if (!all.length) return null;
  const pick = (path, on) => onChange(on ? [...carry, path] : carry.filter((item) => item !== path));
  const title = [left.length > 0 && `사본에 담기지 않는 것 ${left.length}개`, carry.length > 0 && `담기로 한 것 ${carry.length}개`].filter(Boolean).join(' · ');
  return (
    <Fold title={title}>
      <p className="quiet">git 에 올리지 않게 해 둔 것이라 사본에는 없습니다. .env 같은 설정 파일처럼 일할 때 꼭 필요한 것만 골라 주세요. 다음에 만드는 사본부터 담깁니다.</p>
      <div className="rows">{all.map((path) => <div className="pick" key={path}><CheckboxInput size="sm" label={path} value={carry.includes(path)} isDisabled={busy} onChange={(on) => pick(path, on)} /></div>)}</div>
    </Fold>
  );
}

function Remaining({ copies, place, busy, onRemove }) {
  if (!copies.length) return null;
  const kept = copies.filter((copy) => copy.state === 'kept').length;
  const title = [`남아 있는 사본 ${copies.length}개`, copies.every(isKnown) && size(copies.reduce((sum, copy) => sum + copy.bytes, 0)), kept > 0 && `합치지 않은 것 ${kept}개`].filter(Boolean).join(' · ');
  return (
    <Fold title={title}>
      {place && <p className="quiet">사본을 두는 곳: <span className="mono">{place}</span></p>}
      <div className="rows">{copies.map((copy) => (
        <div className="row" key={copy.name}>
          <div className="grow">
            {copy.issueId ? <button type="button" className="mdlink" onClick={() => go(issuePath(copy.issueId))}>{copy.title || `문제 ${copy.issueId}`}</button> : copy.title || '어느 작업의 것인지 알 수 없음'}
            <div className="what"><span className={copy.state === 'kept' ? 'tone-ask' : isWorking(copy) ? 'tone-run' : undefined}>{copyState(copy.state)}</span>{copy.assignmentId && ` · 배정 #${copy.assignmentId}`}{isKnown(copy) && ` · ${size(copy.bytes)}`}</div>
          </div>
          <Button size="sm" label="지우기" isDisabled={busy || isWorking(copy)} onClick={() => onRemove(copy)} />
        </div>
      ))}</div>
    </Fold>
  );
}

export function Copies({ project }) {
  const { state } = useHub();
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState(null); // 지울지 묻는 사본
  const turn = useRef(0); // 먼저 물은 것의 늦은 답이 새 값을 덮지 않게 한다
  const url = `/projects/${project.id}/copies`;
  const load = async () => {
    const mine = turn.current += 1;
    const [value, failure] = await read(project.id).then((got) => [got, null], (caught) => [null, caught.message]);
    if (mine !== turn.current) return;
    if (!failure) setData(value);
    setError(failure);
  };
  // 서버가 git 을 부르는 일이라, 이 프로젝트의 일이 시작되거나 끝날 때만 바로 다시 읽는다
  const version = JSON.stringify([project.path, project.copies, state.issues.filter((issue) => issue.projectId === project.id).map((issue) => [issue.id, issue.who, Boolean(issue.now?.since)]).sort(([a], [b]) => a - b)]);
  useEffect(() => { load(); return () => { turn.current += 1; }; }, [version]);
  // 문제를 완료하면 서버가 합친 사본을 뒤에서 지우고 따로 알리지 않는다. 그래서 일하는 것이 없어도 남은 것이 있으면 이따금 읽는다
  const remaining = Boolean(data?.copies.length);
  useEffect(() => {
    if (!remaining) return undefined;
    const timer = setInterval(() => { if (!document.hidden) load(); }, AGAIN_MS);
    return () => clearInterval(timer);
  }, [remaining]);

  // 거절되면 그사이 상태가 바뀐 것일 수 있어 다시 읽는다
  const send = async (route, body) => {
    setBusy(true);
    const value = await act(async () => { const next = await call(route, body); turn.current += 1; setData(next); setError(null); return next; });
    setBusy(false);
    if (!value) load();
    return value;
  };
  const remove = async (copy) => {
    setAsking(null);
    if (await send(`${url}/remove`, { name: copy.name })) toast({ title: '사본을 지웠습니다', text: copy.title, ms: 4000, key: 'copies' });
  };

  const failed = error && <p className="quiet"><span className="tone-fail" role="alert">사본 방식의 상태를 읽지 못했습니다: {error}</span> <button type="button" className="mdlink" onClick={load}>다시 읽기</button></p>;
  if (!data) return failed && <div className="copies">{failed}</div>;
  const { on, able, why, place, carry, left, copies } = data;
  return (
    <div className="copies">
      <div className="row">
        <div className="grow">사본 방식<div className="what">켜면 작업마다 따로 된 사본에서 일해, 여러 작업이 같은 파일을 기다리지 않습니다. 일하는 중인 변경은 끝나서 합쳐질 때까지 프로젝트 폴더에 보이지 않습니다.</div></div>
        {/* 켜 둔 뒤에 쓸 수 없게 된 프로젝트는 끌 수 있어야 한다 */}
        <Switch label={`${project.name} 사본 방식`} isLabelHidden value={on} isLoading={busy} isDisabled={!able && !on} onChange={(next) => send(url, { on: next })} />
      </div>
      {!able && <p className="quiet"><span className="tone-ask">{on ? '지금은 사본을 만들 수 없습니다.' : '이 프로젝트에서는 켤 수 없습니다.'}</span> {copyWhy(why)}</p>}
      {able && <Carry left={left} carry={carry ?? []} busy={busy} onChange={(next) => send(url, { carry: next })} />}
      <Remaining copies={copies} place={place} busy={busy} onRemove={(copy) => (copy.state === 'merged' ? remove(copy) : setAsking(copy))} />
      {failed}
      {asking && <AlertDialog isOpen onOpenChange={() => setAsking(null)} width={480} title="합치지 않은 사본 지우기" description={`'${asking.title || asking.name}' 의 사본에는 프로젝트 폴더에 아직 합치지 않은 내용이 들어 있${asking.state === 'kept' ? '습니다' : '을 수 있습니다'}. 지우면 그 내용도 함께 사라집니다. 프로젝트 폴더의 파일은 그대로입니다.`} actionLabel="내용까지 지우기" cancelLabel="그만두기" onAction={() => remove(asking)} />}
    </div>
  );
}
