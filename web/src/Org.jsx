// 오른쪽 패널의 조직도와, 배정 하나를 자세히 보는 창. 볼 수만 있고 말은 오너에게만 건다.
import { useEffect, useState } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { Dialog, DialogHeader } from '@astryxdesign/core/Dialog';
import { Tab, TabList } from '@astryxdesign/core/TabList';
import { call } from './api.js';
import { CloudOrg } from './CloudTask.jsx';
import { EFFORT, chargeAt, paidText, unknown, when } from './format.js';
import { LogLines } from './Messages.jsx';
import { Blocker, Level, Mark, Paid, Since, Total, useTotal } from './parts.jsx';
import { Rich } from './Rich.jsx';
import { act } from './store.js';

function Node({ item, all, onDetail }) {
  const below = all.filter((other) => other.parentId === item.id);
  const stop = item.parentId && item.canStop;
  const spent = useTotal(item.spent);
  const task = item.goal?.split('\n')[0]; // 같은 담당이 여러 일을 함께 하면 이름만으로는 구별되지 않는다
  return (
    <>
      <div className={`node${stop ? ' stoppable' : ''}`}>
        <button type="button" className="open" onClick={() => onDetail(item.id)}>
          <Mark is={item.stall ? 'ask' : item.mark} /><span className="name">{item.name}</span>
          <span className={`w${item.stall ? ' tone-ask' : item.mark === 'stop' ? ' tone-stop' : ''}${item.hold ? ' whole' : ''}${item.blocker ? ' below' : ''}`} title={(item.hold ? [item.line, item.goal].filter(Boolean).join('\n') : item.goal) ?? undefined}>{item.stall ? '헛도는 것 같음' : item.resetsAt ? `${chargeAt(item.resetsAt)} 에 이어서` : item.line}<Since at={item.since} /></span>
          <Level is={item.level} />
          <span className="task"><span className="no">배정 #{item.id}</span>{spent && ' · '}<Total spent={item.spent} />{paidText(item.paid) && ' · '}<Paid paid={item.paid} />{task && ` · ${task}`}</span>
        </button>
        {item.blocker && <Blocker of={item.blocker} />}
        {stop && <span className="halt"><Button size="sm" variant="ghost" label="중단" tooltip={`${item.name}만 멈춥니다`} onClick={() => act(() => call(`/assignments/${item.id}/stop`, {}))} /></span>}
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

function Reports({ reports }) {
  if (!reports.length) return <p className="quiet">아직 보고가 없습니다</p>;
  return reports.map((report) => (
    <div key={report.id} className="box" style={{ marginTop: 10 }}>
      <div className="acts" style={{ margin: '0 0 6px' }}><Level is={report.level} /><span className="small">{when(report.at)}</span></div>
      <Rich level={4}>{report.summary}</Rich>
      {report.body.details && <Part title="자세한 내용"><Rich level={4}>{report.body.details}</Rich></Part>}
      {report.checks.map((check) => <div className="row" key={check.id}><Level is={check.level} /><div className="grow">{check.what ?? check.id}<div className="what">{check.command && <span className="mono">{check.command}</span>}{check.reason && ` · ${check.reason}`}</div></div></div>)}
      {report.body.unverified?.length > 0 && <Part title="미확인">{report.body.unverified.map((text) => <div key={text}>{text}</div>)}</Part>}
      {report.body.findings && <Judged {...report.body} />}
      {COMPARED.some(([key]) => report.files[key].length > 0) && <Part title="허브가 실제 파일과 견준 결과">{COMPARED.map(([key, name, tone]) => report.files[key].length > 0 && <div key={key}><span className={tone}>{name}</span> <span className="mono">{report.files[key].join(', ')}</span></div>)}</Part>}
    </div>
  ));
}

export function AssignmentDialog({ id, version, onClose }) {
  const [data, setData] = useState(null);
  const [log, setLog] = useState(null);
  const [tab, setTab] = useState('task');
  const spent = useTotal(data?.spent);
  useEffect(() => { call(`/assignments/${id}`).then(setData, onClose); }, [id, version]);
  useEffect(() => { if (tab === 'log') call(`/assignments/${id}/log`).then(setLog, () => {}); }, [id, tab, version]);
  if (!data) return null;
  const about = [`배정 #${id}`, data.statusLabel, data.model && [data.model.label, EFFORT[data.model.effort]].filter(Boolean).join(' · '), spent, paidText(data.paid), data.paid && unknown(data.paid), data.sendBacks > 0 && `되돌려 보냄 ${data.sendBacks}번`].filter(Boolean).join(' · ');
  return (
    <Dialog isOpen onOpenChange={onClose} width={760} maxHeight="82dvh" aria-label={data.name}>
      <DialogHeader title={data.name} subtitle={about} onOpenChange={onClose} />
      <TabList value={tab} onChange={setTab} size="sm" hasDivider><Tab value="task" label={data.parentId ? '맡은 일' : '문제 카드'} /><Tab value="reports" label="보고 원문" endContent={data.reports.length > 0 ? <span className="small">{data.reports.length}</span> : undefined} /><Tab value="log" label="진행 기록" /></TabList>
      <div className="detail">{tab === 'task' ? <Task data={data} /> : tab === 'reports' ? <Reports reports={data.reports} /> : log && <LogLines {...log} />}</div>
    </Dialog>
  );
}
