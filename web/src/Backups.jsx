// 설정의 '백업': 마지막 백업과 실패한 까닭, 백업할 곳, 복구하는 법. 만들고 복구하는 일은 서버와 명령이 하고 여기서는 보이고 시키기만 한다.
import { useEffect, useRef, useState } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { Spinner } from '@astryxdesign/core/Spinner';
import { TextInput } from '@astryxdesign/core/TextInput';
import { call } from './api.js';
import { backupKind, sameDrive, size, when } from './format.js';
import { Fold, copy } from './parts.jsx';
import { FolderPicker } from './Projects.jsx';
import { act, useHub } from './store.js';
import { toast } from './toasts.js';

// 다시 읽는 간격. 백업이 끝났다는 알림(change)이 와도 store 의 자료는 그대로라 이 칸은 알 수 없다
const [RUNNING_MS, IDLE_MS] = [2000, 30_000];

// 이 주소가 아직 없는 허브면 null. call 은 응답 번호를 알려 주지 않아 여기서 읽는다
export async function readBackups() {
  const response = await fetch('/api/backups').catch(() => { throw new Error('허브에 닿지 않습니다'); });
  if (response.status === 404) return null;
  const value = await response.json().catch(() => null);
  if (!response.ok || !value) throw new Error(value?.error ?? `요청이 실패했습니다(${response.status})`);
  return value;
}

const sized = (bytes) => (Number.isFinite(bytes) ? ` · ${size(bytes)}` : '');

function Risk({ folder, defaultFolder }) {
  const same = sameDrive(folder, defaultFolder);
  if (same === false) return null;
  return (
    <div className="what">{same
      ? <><span className="tone-ask">허브의 자료와 같은 드라이브에 있습니다.</span> 이 디스크가 고장 나면 자료와 백업을 함께 잃습니다. 외장 디스크처럼 다른 디스크의 폴더로 바꾸면 안전합니다.</>
      : '허브의 자료와 같은 디스크에 있는 폴더라면, 그 디스크가 고장 날 때 자료와 백업을 함께 잃습니다. 다른 디스크의 폴더가 안전합니다.'}</div>
  );
}

function FolderForm({ folder, defaultFolder, busy, onSave, onClose }) {
  const isDefault = folder === defaultFolder;
  const [path, setPath] = useState(isDefault ? '' : folder);
  const [picking, setPicking] = useState(false);
  const isReady = Boolean(path.trim()) && path.trim() !== folder && !busy;
  const onKeyDown = (event) => { if (event.key === 'Enter' && event.target.tagName === 'INPUT' && !event.nativeEvent.isComposing && !picking && isReady) { event.preventDefault(); onSave(path.trim()); } };
  return (
    <div className="form" onKeyDown={onKeyDown}>
      <div className="pick-folder"><div className="grow"><TextInput label="백업할 폴더" hasAutoFocus placeholder="D:\허브 백업" value={path} onChange={setPath} /></div><Button label="폴더 고르기" onClick={() => setPicking(true)} /></div>
      <div className="acts" style={{ marginTop: 0 }}>
        <Button size="sm" variant="primary" label="여기로 바꾸기" isDisabled={!isReady} onClick={() => onSave(path.trim())} />
        {!isDefault && <Button size="sm" label="기본 자리로 되돌리기" isDisabled={busy} onClick={() => onSave('')} />}
        <Button size="sm" variant="ghost" label="그만두기" onClick={onClose} />
      </div>
      {/* 다른 드라이브를 고르러 온 것이라, 기본 자리를 쓰고 있으면 드라이브 목록부터 연다 */}
      {picking && <FolderPicker start={isDefault ? '' : folder} onClose={() => setPicking(false)} onPick={(picked) => { setPath(picked); setPicking(false); }} />}
    </div>
  );
}

function Command({ text, label }) {
  const take = () => copy(text).then(
    () => toast({ title: '명령을 복사했습니다', ms: 2500, key: 'copied' }),
    () => toast({ title: '복사하지 못했습니다', text: '보이는 명령을 직접 골라 복사해 주세요', ms: 6000, key: 'copied' }),
  );
  return <><pre className="code mono" tabIndex={0}>{text}</pre><div className="acts"><Button size="sm" label={label} onClick={take} /></div></>;
}

// command 는 옵션이 없어 그대로 실행하면 목록만 나온다. 옵션과 알리는 말은 scripts/restore.js 에 맞춘다
export function RestoreSteps({ command, list }) {
  const newest = list.length ? Math.max(...list.map((item) => item.at)) : null;
  return (
    <>
      {newest === null ? <p>지금은 복구할 백업이 보이지 않습니다. 백업한 적이 없으면 먼저 백업해 주세요. 백업할 곳이 외장 디스크처럼 뺄 수 있는 것이면 연결되어 있는지 확인해 주세요.</p> : (
        <>
          <p className="quiet">백업한 때의 대화·담당·기억으로 되돌립니다. 그 뒤에 생긴 대화와 기억은 화면에서 사라지지만, 복구하기 전의 자료도 남겨 두어 되돌릴 수 있습니다.</p>
          <ol className="restore-steps">
            <li>허브를 끕니다. 윈도우에서는 허브 폴더의 <span className="mono">stop.bat</span> 을 누릅니다.</li>
            <li>터미널을 열고 아래 명령을 실행합니다. 가장 새 백업({when(newest)})으로 복구합니다.<Command text={`${command} --latest`} label="복구 명령 복사" /></li>
            <li><b>'복구했습니다'</b> 라고 나온 것을 본 뒤에 허브를 켭니다. 윈도우에서는 <span className="mono">start.bat</span> 을 누릅니다. 다른 말이 나오면 복구되지 않은 것이니, 나온 말대로 한 뒤 2번을 다시 합니다.</li>
          </ol>
          <h3 style={{ marginTop: 16 }}>다른 백업으로 복구하기</h3>
          <p>같은 순서로 하되, 2번에서 아래 명령을 실행합니다. 끝의 '이름' 은 위의 '남아 있는 백업' 에 보이는 이름으로 바꿉니다.</p>
          <Command text={`${command} 이름`} label="고른 백업 명령 복사" />
        </>
      )}
      <h3 style={{ marginTop: 16 }}>방금 한 복구 되돌리기</h3>
      <p>허브를 끄고 아래 명령을 실행합니다. '복구를 되돌렸습니다' 라고 나온 것을 본 뒤에 허브를 켭니다.</p>
      <Command text={`${command} --undo`} label="되돌리기 명령 복사" />
      <p className="quiet">허브가 켜지지 않으면 이 화면도 볼 수 없으니, 명령을 다른 곳에 적어 두세요.</p>
    </>
  );
}

// data: 서버의 답. undefined 는 아직 읽지 못한 것, null 은 이 기능이 아직 없는 허브다
export function BackupBox({ data, error = null, busy = false, onRun, onFolder, onReload }) {
  const [editing, setEditing] = useState(false);
  const unread = error && <p className="quiet"><span className="tone-fail" role="alert">백업 상태를 읽지 못했습니다: {error}</span> <button type="button" className="mdlink" onClick={onReload}>다시 읽기</button></p>;
  const box = (inside) => (
    <section className="box backups">
      <h2>백업</h2>
      <p className="quiet">대화·담당·기억을 하루 한 번 저절로 백업합니다. 허브가 켜져 있을 때만 합니다.</p>
      {inside}
    </section>
  );
  if (data === null) return box(<p>허브를 재시작하면 쓸 수 있습니다.</p>);
  if (!data) return box(unread || <p className="quiet" role="status">읽는 중</p>);
  const { folder, defaultFolder, running, last, list, restoreCommand } = data;
  // 실패한 뒤에 성공했으면 지난 일이다
  const failed = !running && data.failed && !(last?.at > data.failed.at) ? data.failed : null;
  const save = async (path) => { if (await onFolder(path)) setEditing(false); };
  return box(
    <>
      {failed && (
        <div className="box bad" role="alert">
          <b className="tone-fail">백업하지 못했습니다</b> <span className="small">{when(failed.at)}</span>
          <p className="reason">까닭: {failed.reason || '알 수 없습니다'}</p>
          <p>할 일: 백업할 폴더의 디스크가 연결되어 있는지, 빈 공간이 있는지 확인한 뒤 '다시 백업' 을 눌러 주세요. 그래도 안 되면 백업할 곳을 바꿔 주세요.</p>
        </div>
      )}
      <div className="rows">
        <div className="row">
          <div className="grow">마지막 백업<div className="what">{last ? `${when(last.at)}${sized(last.bytes)}` : <span className="tone-ask">아직 백업한 적이 없습니다</span>}</div></div>
          {running ? <span className="backing" role="status"><Spinner size="sm" /> 백업하는 중</span> : <Button size="sm" variant={failed || !last ? 'primary' : 'secondary'} label={failed ? '다시 백업' : '지금 백업'} isLoading={busy} onClick={onRun} />}
        </div>
        <div className="row">
          <div className="grow">백업할 곳{folder === defaultFolder && <span className="quiet"> · 기본 자리</span>}<div className="what mono">{folder}</div><Risk folder={folder} defaultFolder={defaultFolder} /></div>
          {!editing && <Button size="sm" label="바꾸기" aria-label="백업할 곳 바꾸기" isDisabled={busy || running} onClick={() => setEditing(true)} />}
        </div>
      </div>
      {editing && <FolderForm folder={folder} defaultFolder={defaultFolder} busy={busy || running} onSave={save} onClose={() => setEditing(false)} />}
      <div className="folds">
        {list.length > 0 && <Fold title={`남아 있는 백업 ${list.length}개`}><div className="rows">{[...list].sort((a, b) => b.at - a.at).map((item) => <div className="row" key={item.name}><div className="grow">{when(item.at)}<div className="what">{backupKind(item.kind)}{sized(item.bytes)} · <span className="mono">{item.name}</span></div></div></div>)}</div></Fold>}
        {restoreCommand && <Fold title="복구하는 방법"><RestoreSteps command={restoreCommand} list={list} /></Fold>}
      </div>
      {unread}
    </>,
  );
}

export function Backups() {
  const { online } = useHub();
  const [data, setData] = useState(undefined);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const turn = useRef(0); // 먼저 물은 것의 늦은 답이 새 값을 덮지 않게 한다
  const load = async () => {
    const mine = turn.current += 1;
    const [value, failure] = await readBackups().then((got) => [got, null], (caught) => [undefined, caught.message]);
    if (mine !== turn.current) return;
    if (!failure) setData(value);
    setError(failure);
  };
  const every = data?.running ? RUNNING_MS : IDLE_MS;
  useEffect(() => { load(); return () => { turn.current += 1; }; }, [online]);
  useEffect(() => { const timer = setInterval(() => { if (!document.hidden) load(); }, every); return () => clearInterval(timer); }, [every]);
  const send = async (route, body) => {
    setBusy(true);
    const value = await act(async () => { const next = await call(`/backups/${route}`, body); turn.current += 1; setData(next); setError(null); return next; });
    setBusy(false);
    if (!value) load();
    return value;
  };
  const move = async (path) => {
    const value = await send('folder', { path });
    if (value) toast({ title: '백업할 곳을 바꿨습니다', text: value.folder, ms: 4000, key: 'backups' });
    return value;
  };
  return <BackupBox data={data} error={error} busy={busy} onRun={() => send('run', {})} onFolder={move} onReload={load} />;
}
