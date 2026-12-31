// 오른쪽 패널의 조직도와, 배정 하나를 자세히 보는 창. 볼 수만 있고 말은 오너에게만 건다.
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { Dialog, DialogHeader } from '@astryxdesign/core/Dialog';
import { Tab, TabList } from '@astryxdesign/core/TabList';
import { call } from './api.js';
import { SwitchActs } from './Cards.jsx';
import { CloudOrg } from './CloudTask.jsx';
import { EFFORT, chargeAt, paidText, unknown, when } from './format.js';
import { LogLines } from './Messages.jsx';
import { Blocker, Level, LevelGuide, Mark, Paid, Since, Total, useTotal } from './parts.jsx';
import { Rich } from './Rich.jsx';
import { currentRoute } from './route.js';
import { act } from './store.js';

// ── 읽기 ── 읽는 중(data 도 error 도 없음)과 못 읽음(error)을 가린다. 새로 읽기만 실패했으면 앞에 읽은 것을 남긴다
export const UNASKED = { route: null, order: 0, again: 0, data: undefined, error: null };
// 나중에 부른 것의 답이 이미 왔으면, 늦게 온 앞의 답은 버린다
export function received(old, { route, order, again, data, error = null }) {
  if (order < old.order) return old;
  return { route, order, again, error, data: error === null ? data : old.route === route ? old.data : undefined };
}
// route 가 null 이면 읽지 않는다. version 이 바뀌면 다시 읽는다
export function useRead(route, version) {
  const [got, setGot] = useState(UNASKED);
  const [again, setAgain] = useState(0);
  const order = useRef(0);
  useEffect(() => {
    if (!route) return;
    const asked = { route, again, order: order.current += 1 };
    // no-store 가 없으면 브라우저가 같은 주소의 앞 요청이 답을 받을 때까지 이 요청을 붙들어 둔다. 앞 요청이 멈춰 있으면 '다시 읽기' 도 멈춘다
    call(route, undefined, { cache: 'no-store' }).then((data) => setGot((old) => received(old, { ...asked, data })), (error) => setGot((old) => received(old, { ...asked, error: error.message })));
  }, [route, version, again]);
  const { data, error, again: answered } = got.route === route ? got : UNASKED;
  return { data, error, busy: again !== answered, onReload: () => setAgain(again + 1) };
}
// hasOld: 앞에 읽은 것이 아래에 남아 보이는지. 읽은 것이 비어 있었으면 '없습니다' 대신 까닭만 보인다
export const Unread = ({ what, read: { error, busy, onReload }, hasOld }) => error !== null && (
  <p className="quiet unread">
    <span className="tone-fail" role="alert">{what} 읽지 못했습니다: {error}</span>{hasOld && ' 아래는 앞에 읽은 내용입니다.'}{' '}
    <button type="button" className="mdlink" aria-disabled={busy || undefined} onClick={busy ? undefined : onReload}>{busy ? '읽는 중' : '다시 읽기'}</button>
  </p>
);
export const Reading = ({ read: { data, error } }) => !data && error === null && <p className="quiet" role="status">읽는 중</p>;

// ── 다시 시도 ── 할 수 있는지는 서버가 준 canRetry 만 믿는다. 같은 배정의 단추가 조직도와 창 두 곳에 있어, 보내는 중인 것은 함께 기억한다
const retrying = new Set();
export function Retry({ id, name, onRefused }) {
  const [busy, setBusy] = useState(false);
  const retry = async () => {
    if (retrying.has(id)) return;
    retrying.add(id);
    setBusy(true);
    onRefused?.(null);
    await act(() => call(`/assignments/${id}/retry`, {}).catch((error) => { onRefused?.(error.message); throw error; }));
    retrying.delete(id);
    setBusy(false);
  };
  return <Button size="sm" label="다시 시도" tooltip={`${name}의 일을 멈춘 곳에서 이어서 합니다`} isLoading={busy} onClick={retry} />;
}

const AGAIN_MS = 600; // '다시 시도' 를 두 번 누른 것이 그 자리에 새로 뜬 '중단' 에 닿아도 멈추지 않는다
function Node({ item, all, onDetail }) {
  const below = all.filter((other) => other.parentId === item.id);
  const { canRetry } = item;
  const stop = !canRetry && item.parentId && item.canStop;
  const retried = useRef({ could: false, at: -AGAIN_MS });
  useLayoutEffect(() => { retried.current = { could: canRetry, at: retried.current.could && !canRetry ? performance.now() : retried.current.at }; }, [canRetry]);
  const halt = () => { if (performance.now() - retried.current.at >= AGAIN_MS) act(() => call(`/assignments/${item.id}/stop`, {})); };
  const spent = useTotal(item.spent);
  const task = item.goal?.split('\n')[0]; // 같은 담당이 여러 일을 함께 하면 이름만으로는 구별되지 않는다
  return (
    <>
      <div className={`node${stop ? ' stoppable' : canRetry ? ' stoppable retryable' : ''}`}>
        <button type="button" className="open" onClick={() => onDetail(item.id)}>
          <Mark is={item.stall ? 'ask' : item.mark} /><span className="name">{item.name}</span>
          <span className={`w${item.stall ? ' tone-ask' : item.mark === 'stop' ? ' tone-stop' : ''}${item.hold ? ' whole' : ''}${item.blocker ? ' below' : ''}`} title={(item.hold ? [item.line, item.goal].filter(Boolean).join('\n') : item.goal) ?? undefined}>{item.stall ? '헛도는 것 같음' : item.resetsAt ? `${chargeAt(item.resetsAt)} 에 이어서` : item.line}<Since at={item.since} /></span>
          <Level is={item.level} />
          <span className="task"><span className="no">배정 #{item.id}</span>{spent && ' · '}<Total spent={item.spent} />{paidText(item.paid) && ' · '}<Paid paid={item.paid} />{task && ` · ${task}`}</span>
        </button>
        {item.blocker && <Blocker of={item.blocker} />}
        {stop && <span className="halt"><Button size="sm" variant="ghost" label="중단" tooltip={`${item.name}만 멈춥니다`} onClick={halt} /></span>}
        {canRetry && <span className="halt"><Retry id={item.id} name={item.name} /></span>}
      </div>
      {below.length > 0 && <div className="kids">{below.map((child) => <Node key={child.id} item={child} all={all} onDetail={onDetail} />)}</div>}
    </>
  );
}
export const Org = ({ view, onDetail }) => (view.cloud ? <CloudOrg cloud={view.cloud} /> : <Node item={view.assignments.find((item) => item.id === view.rootId)} all={view.assignments} onDetail={onDetail} />);

const Part = ({ title, children }) => <div style={{ marginTop: 12 }}><div className="small">{title}</div>{children}</div>;

const REPRO = { where: '어디서', environment: '환경', since: '언제부터', frequency: '얼마나' };
function Task({ data }) {
  const { card, rules, paths, checks } = data;
  return (
    <>
      {data.blocker && <Part title="기다리는 까닭">{data.line}<Blocker of={data.blocker} /></Part>}
      {card ? <Part title="요청"><div style={{ whiteSpace: 'pre-wrap' }}>{card.request}</div></Part> : <Part title="맡은 일"><div style={{ whiteSpace: 'pre-wrap' }}>{data.goal}</div></Part>}
      {card?.level && <Part title="처리 단계">{card.level}{card.levelReason && ` · ${card.levelReason}`}</Part>}
      {card?.repro && <Part title="다시 일으키는 법">{Object.entries(REPRO).map(([key, name]) => card.repro[key] && <div key={key}><span className="quiet">{name}</span> {card.repro[key]}</div>)}</Part>}
      {data.context && <Part title="알려 준 내용"><Rich level={4}>{data.context}</Rich></Part>}
      {rules.length > 0 && <Part title="규칙">{rules.map((rule) => <div key={rule.id}><b>{rule.id}</b> {rule.text}</div>)}</Part>}
      {data.parentId && <Part title={data.readOnly ? '읽기만 하는 일' : '고칠 수 있는 경로'}>{paths.length ? <span className="mono">{paths.join(', ')}</span> : '없음'}</Part>}
      {checks?.length > 0 && <Part title="확인 방법">{checks.map((check) => <div key={check.id}>{check.what ?? check.id}{check.command && <span className="mono"> · {check.command}</span>}</div>)}</Part>}
      {data.open.length > 0 && <Part title="아직 답을 못 받은 것">{data.open.map((item) => <div key={item.tag}>{item.text}</div>)}</Part>}
      {data.reason && <Part title="멈춘 까닭">{data.reason}</Part>}
    </>
  );
}
// 검증자의 보고는 규칙마다의 판단과 지적으로 되어 있다
const KEPT = { yes: ['지킴', undefined], no: ['어김', 'tone-fail'], unknown: ['읽어서는 알 수 없음', 'quiet'] };
const Judged = ({ rules, findings }) => (
  <>
    {findings.length > 0 && <Part title="지적">{findings.map((item, index) => <div key={index}>{item.rule && <b>{item.rule} </b>}{item.what}<div className="what">{item.file && <span className="mono">{item.file}</span>}{item.repro && ` · 재현: ${item.repro}`}</div></div>)}</Part>}
    <Part title="규칙">{rules.map((rule) => <div key={rule.id}><b>{rule.id}</b> <span className={KEPT[rule.kept][1]}>{KEPT[rule.kept][0]}</span> · {rule.why}</div>)}</Part>
  </>
);
const COMPARED = [['outside', '맡은 경로 밖에서 바뀜', 'tone-ask'], ['unreported', '보고에 없는데 바뀜', 'tone-ask'], ['unfounded', '바꿨다고 했지만 그대로임', 'tone-ask'], ['changed', '바뀐 파일', undefined]];

export function Reports({ reports }) {
  if (!reports.length) return <p className="quiet">아직 보고가 없습니다</p>;
  const hasLevel = reports.some((report) => report.level || report.checks.length > 0);
  return <>{hasLevel && <LevelGuide />}{reports.map((report) => (
    <div key={report.id} className="box" style={{ marginTop: 10 }}>
      <div className="acts" style={{ margin: '0 0 6px' }}><Level is={report.level} /><span className="small">{when(report.at)}</span></div>
      <Rich level={4}>{report.summary}</Rich>
      {report.body.details && <Part title="자세한 내용"><Rich level={4}>{report.body.details}</Rich></Part>}
      {report.checks.map((check) => <div className="row" key={check.id}><Level is={check.level} /><div className="grow">{check.what ?? check.id}<div className="what">{check.command && <span className="mono">{check.command}</span>}{check.reason && ` · ${check.reason}`}</div></div></div>)}
      {report.body.unverified?.length > 0 && <Part title="미확인">{report.body.unverified.map((text) => <div key={text}>{text}</div>)}</Part>}
      {report.body.findings && <Judged {...report.body} />}
      {COMPARED.some(([key]) => report.files[key].length > 0) && <Part title="허브가 실제 파일과 견준 결과">{COMPARED.map(([key, name, tone]) => report.files[key].length > 0 && <div key={key}><span className={tone}>{name}</span> <span className="mono">{report.files[key].join(', ')}</span></div>)}</Part>}
    </div>
  ))}</>;
}

// item: 문제 화면이 이미 받아 둔 이 배정의 줄. 창의 내용을 읽기 전이나 못 읽었을 때도 이름을 보이고 다시 시도하거나 다른 모델로 옮길 수 있게 한다
export function AssignmentDialog({ id, version: item, onClose }) {
  const [tab, setTab] = useState('task');
  const task = useRead(`/assignments/${id}`, item);
  const log = useRead(tab === 'log' ? `/assignments/${id}/log` : null, item);
  return <Detail {...{ id, item, task, log, tab, setTab, onClose }} />;
}
export function Detail({ id, item, task, log, tab, setTab, onClose }) {
  const [refused, setRefused] = useState(null);
  const { data } = task;
  const now = item ?? data;
  const refuse = (what) => (why) => setRefused(why && `${what} 못했습니다: ${why}`);
  const move = (work) => { setRefused(null); return act(() => work().catch((error) => { refuse('옮기지')(error.message); throw error; })); };
  const spent = useTotal(data?.spent);
  const name = data?.name ?? item?.name ?? `배정 #${id}`;
  const about = [`배정 #${id}`, ...(data ? [data.statusLabel, data.model && [data.model.label, EFFORT[data.model.effort]].filter(Boolean).join(' · '), spent, paidText(data.paid), data.paid && unknown(data.paid), data.sendBacks > 0 && `되돌려 보냄 ${data.sendBacks}번`] : [])].filter(Boolean).join(' · ');
  return (
    <Dialog isOpen onOpenChange={onClose} width={760} maxHeight="82dvh" aria-label={name}>
      <DialogHeader title={name} subtitle={about} onOpenChange={onClose} />
      {data && <TabList value={tab} onChange={setTab} size="sm" hasDivider><Tab value="task" label={data.parentId ? '맡은 일' : '문제 카드'} /><Tab value="reports" label="보고 원문" endContent={data.reports.length > 0 ? <span className="small">{data.reports.length}</span> : undefined} /><Tab value="log" label="진행 기록" /></TabList>}
      <div className="detail">
        {/* 이 창은 문제 화면에서만 열려 주소의 문제가 이 배정의 문제다 */}
        <SwitchActs issueId={currentRoute().id} assignments={now ? [now] : []} run={move}>{now?.canRetry && <Retry id={id} name={name} onRefused={refuse('다시 시도하지')} />}</SwitchActs>
        {/* 알림은 창에 가려지므로 거절된 까닭을 창 안에도 적는다 */}
        {refused && (now?.canRetry || now?.canSwitch) && <p className="tone-fail" role="alert">{refused}</p>}
        <Unread what="배정을" read={task} hasOld={Boolean(data)} />
        <Reading read={task} />
        {data && (tab === 'task' ? <Task data={data} /> : tab === 'reports' ? <Reports reports={data.reports} /> : <Log read={log} />)}
      </div>
    </Dialog>
  );
}
export function Log({ read }) {
  const hasOld = read.data?.items.length > 0;
  return <><Unread what="진행 기록을" read={read} hasOld={hasOld} /><Reading read={read} />{read.data && (hasOld || read.error === null) && <LogLines {...read.data} />}</>;
}
