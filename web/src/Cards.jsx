// 내가 답해야 하는 카드. 카드마다 첫 단추에 data-first 를 두어 열면 초점이 그리로 간다.
import { useState } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { Selector } from '@astryxdesign/core/Selector';
import { TextArea } from '@astryxdesign/core/TextArea';
import { TextInput } from '@astryxdesign/core/TextInput';
import { LEAVE } from '../../server/shared/answers.js';
import { call } from './api.js';
import { PROVIDER, ROLES, chargeAt, modelName } from './format.js';
import { ModelSelect } from './ModelPicker.jsx';
import { isTouch } from './narrow.js';
import { Rich } from './Rich.jsx';
import { useHub } from './store.js';
import { useStored, writeStored } from './stored.js';
import { settle } from './todos.js';

export function Card({ todo, by, title, tone = 'need', children }) {
  return <section className="said" data-todo={todo} aria-label={title}><div className="who">{by}</div><div className={`box ${tone}`}><h3>{title}</h3>{children}</div></section>;
}

// 누르면 글 쓰는 칸이 열리는 답. 쓰던 글은 카드마다 남는다
function useNote(key) {
  const [note, setNote] = useStored(`note:${key}`, null);
  return { note, open: () => setNote(note ?? ''), set: setNote, close: () => writeStored(`note:${key}`, null) };
}
function NoteForm({ label, placeholder, action, form, onSend, busy }) {
  return (
    <div className="form">
      <TextArea label={label} isLabelHidden hasAutoFocus rows={2} placeholder={placeholder} value={form.note} onChange={form.set}
        onKeyDown={(event) => { if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing && form.note.trim() && !isTouch()) { event.preventDefault(); onSend(form.note); } if (event.key === 'Escape') { event.stopPropagation(); form.close(); } }} />
      <div className="acts" style={{ marginTop: 0 }}><Button size="sm" variant="primary" label={action} isDisabled={!form.note.trim() || busy} onClick={() => onSend(form.note)} /><Button size="sm" variant="ghost" label="그만두기" onClick={form.close} /></div>
    </div>
  );
}

function useDecide(issueId, approval) {
  const [busy, setBusy] = useState(false);
  const decide = async (body) => { setBusy(true); const done = await settle(issueId, () => call(`/approvals/${approval.id}`, body)); if (done) writeStored(`note:approval:${approval.id}`, null); setBusy(false); };
  return [busy, decide];
}

function AgentCard({ issueId, projectId, approval }) {
  const { state } = useHub();
  const [busy, decide] = useDecide(issueId, approval);
  const [edit, setEdit] = useState(null);
  const { name, area, paths, why } = approval.body;
  const agents = state.agents.filter((agent) => agent.projectId === projectId);
  const give = (agent) => decide({ approve: false, note: `새로 만들지 말고 ${agent} 에게 맡겨 주세요` });
  if (edit) {
    return (
      <Card todo={`approval:${approval.id}`} by={approval.by} title="새 담당을 고쳐서 승인합니다">
        <div className="form">
          <TextInput label="이름" hasAutoFocus value={edit.name} onChange={(value) => setEdit({ ...edit, name: value })} />
          <TextInput label="맡을 영역" value={edit.area} onChange={(value) => setEdit({ ...edit, area: value })} />
          <TextInput label="경로 (쉼표로 나눕니다)" value={edit.paths} onChange={(value) => setEdit({ ...edit, paths: value })} />
        </div>
        <div className="acts"><Button size="sm" variant="primary" label="이대로 승인" isDisabled={busy} onClick={() => decide({ approve: true, edit: { ...edit, paths: edit.paths.split(',').map((item) => item.trim()).filter(Boolean) } })} /><Button size="sm" variant="ghost" label="그만두기" onClick={() => setEdit(null)} /></div>
      </Card>
    );
  }
  return (
    <Card todo={`approval:${approval.id}`} by={approval.by} title="새 담당이 필요합니다">
      <b>{name}</b> · 맡을 영역: {area} {paths.length > 0 && <span className="mono">({paths.join(', ')})</span>}
      <div className="quiet">이유: {why}</div>
      <div className="acts">
        <Button data-first size="sm" variant="primary" label="승인" isDisabled={busy} onClick={() => decide({ approve: true })} />
        {agents.length <= 2 ? agents.map((agent) => <Button key={agent.id} size="sm" label={`${agent.name}에게 맡기기`} isDisabled={busy} onClick={() => give(agent.name)} />)
          : <Selector label="기존 담당에게 맡기기" presentation="adaptive" isLabelHidden size="sm" variant="secondary" placeholder="기존 담당에게 맡기기" value={null} options={agents.map((agent) => ({ value: agent.name, label: agent.name }))} onChange={give} />}
        <Button size="sm" label="고쳐서 승인" isDisabled={busy} onClick={() => setEdit({ name, area, paths: paths.join(', ') })} />
      </div>
    </Card>
  );
}

function PlanCard({ issueId, approval }) {
  const [busy, decide] = useDecide(issueId, approval);
  const form = useNote(`approval:${approval.id}`);
  const { reason, text, paths } = approval.body;
  return (
    <Card todo={`approval:${approval.id}`} by={approval.by} title={approval.kind === 'split' ? '나눠서 진행하려고 합니다' : '계획'}>
      <div className="quiet">{reason}</div>
      <Rich level={4}>{text}</Rich>
      {paths?.length > 0 && <div className="small">고칠 경로 <span className="mono">{paths.join(', ')}</span></div>}
      {form.note === null ? (
        <div className="acts"><Button data-first size="sm" variant="primary" label="이대로 진행" isDisabled={busy} onClick={() => decide({ approve: true })} /><Button size="sm" label="고칠 점 말하기" isDisabled={busy} onClick={form.open} /></div>
      ) : <NoteForm label="고칠 점" placeholder="무엇을 어떻게 바꿀지 적어 주세요" action="고칠 점 보내기" form={form} busy={busy} onSend={(note) => decide({ approve: false, note })} />}
    </Card>
  );
}

function DangerCard({ issueId, approval }) {
  const [busy, decide] = useDecide(issueId, approval);
  const form = useNote(`approval:${approval.id}`);
  const canRemember = approval.body.canRemember === true; // 서버가 된다고 한 것만. 매번 물어야 하는 명령에는 오지 않는다
  return (
    <Card todo={`approval:${approval.id}`} by={approval.by} title="되돌리기 어려운 명령입니다">
      <pre className="code mono">{approval.body.command}</pre>
      <div style={{ marginTop: 7 }}>{approval.body.reason} 답할 때까지 {approval.by}만 기다립니다.</div>
      {form.note === null ? (
        <>
          {canRemember && <div className="quiet">계속 허용하면 이 문제에서는 같은 종류의 명령을 묻지 않고 실행합니다. 인터넷으로 내보내는 명령은 받는 곳까지 같을 때만입니다.</div>}
          <div className="acts">
            <Button data-first size="sm" variant="primary" label="이번만 허용" isDisabled={busy} onClick={() => decide({ approve: true })} />
            {canRemember && <Button size="sm" label="이 문제에서는 계속 허용" isDisabled={busy} onClick={() => decide({ approve: true, remember: true })} />}
            <Button size="sm" label="거부" isDisabled={busy} onClick={() => decide({ approve: false })} />
            <Button size="sm" label="이유를 적고 거부" isDisabled={busy} onClick={form.open} />
          </div>
        </>
      ) : <NoteForm label="거부하는 이유" placeholder="왜 안 되는지, 대신 무엇을 할지 적어 주세요" action="거부하기" form={form} busy={busy} onSend={(note) => decide({ approve: false, note })} />}
    </Card>
  );
}

function FailureCard({ issueId, approval }) {
  const [busy, decide] = useDecide(issueId, approval);
  const { name, cause, assignments } = approval.body;
  return (
    <Card todo={`approval:${approval.id}`} by={name} title="실패했습니다" tone="bad">
      <div><b>원인</b>: {cause}</div>
      {assignments?.length > 0 && <div><b>줄인 지시</b>: {assignments.map((item) => item.goal).join(' / ')}</div>}
      <div className="acts">
        <Button data-first size="sm" variant="primary" label="다시 시도" isDisabled={busy} onClick={() => decide({ approve: true, choice: 'retry' })} />
        {assignments?.length > 0 && <Button size="sm" label="범위 줄여 다시" isDisabled={busy} onClick={() => decide({ approve: true, choice: 'smaller' })} />}
        <Button size="sm" variant="ghost" label="여기서 멈추기" isDisabled={busy} onClick={() => decide({ approve: false })} />
      </div>
    </Card>
  );
}
const APPROVAL = { agent: AgentCard, plan: PlanCard, split: PlanCard, danger: DangerCard, failure: FailureCard };

// ── 질문 ── 모두 고른 뒤 한 번에 보낸다. 고르던 답은 화면을 옮겨도 남는다
const WRITE = 'write';
function Question({ item, index, pick, onPick, isFirst }) {
  const options = [...new Set([...item.options, LEAVE])]; // 오너가 '알아서 판단' 을 선택지로 적기도 한다
  const written = pick?.[0] === WRITE;
  const move = (event) => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
    if (!step || event.altKey || event.target.tagName !== 'BUTTON') return;
    event.preventDefault();
    const all = [...event.currentTarget.querySelectorAll('.opt')];
    all[(all.indexOf(event.target) + step + all.length) % all.length].focus();
  };
  return (
    <div className="question" data-question>
      <b>{index + 1}. {item.text}</b>
      {item.why && <p>{item.why}</p>}
      <div className="opts" role="radiogroup" aria-label={item.text} onKeyDown={move}>
        {options.map((option, at) => (
          <button key={option} type="button" role="radio" className="opt" aria-checked={pick?.[0] === 'pick' && pick[1] === option} data-first={isFirst && at === 0 ? '' : undefined} onClick={() => onPick(['pick', option])}>
            {option}{at === 0 && item.options.length > 0 && <small> 추천</small>}
          </button>
        ))}
        <button type="button" role="radio" className="opt" aria-checked={written} onClick={() => onPick([WRITE, written ? pick[1] : ''])}>직접 쓰기</button>
      </div>
      {written && <TextInput label={`${index + 1}번 답`} isLabelHidden hasAutoFocus placeholder="답을 적어 주세요" value={pick[1]} onChange={(text) => onPick([WRITE, text])} />}
    </div>
  );
}

function QuestionCard({ issueId, questions }) {
  const [picks, setPicks] = useStored(`answers:${issueId}`, {});
  const [busy, setBusy] = useState(false);
  const ready = questions.filter((item) => picks[item.id]?.[1].trim());
  const send = async (answers) => {
    setBusy(true);
    if (await settle(issueId, () => call(`/issues/${issueId}/answers`, { answers }))) writeStored(`answers:${issueId}`, null);
    setBusy(false);
  };
  // 고르면 다음 질문으로, 다 골랐으면 보내기 단추로 초점을 옮긴다
  const pick = (item, index) => (choice) => {
    const [card, wrote] = [document.activeElement?.closest('[data-todo]'), choice[0] === WRITE];
    setPicks((old) => ({ ...old, [item.id]: choice }));
    if (!wrote) requestAnimationFrame(() => (card?.querySelectorAll('[data-question]')[index + 1]?.querySelector('.opt') ?? card?.querySelector('[data-send]'))?.focus());
  };
  return (
    <Card todo={`questions:${questions[0].id}`} by="오너" title={questions.length > 1 ? `${questions.length}가지를 정해 주세요` : '정해 주세요'}>
      {questions.map((item, index) => <Question key={item.id} item={item} index={index} isFirst={index === 0} pick={picks[item.id]} onPick={pick(item, index)} />)}
      <div className="acts">
        <Button data-send size="sm" variant="primary" label="답 보내기" isDisabled={busy || ready.length < questions.length} onClick={() => send(questions.map((item) => ({ id: item.id, answer: picks[item.id][1].trim() })))} />
        <span className="quiet">{questions.length}개 중 {ready.length}개 골랐습니다</span>
        <span className="end"><Button size="sm" label="모두 추천대로" isDisabled={busy} onClick={() => send(questions.map((item) => ({ id: item.id, answer: item.options[0] ?? LEAVE })))} /></span>
      </div>
    </Card>
  );
}

// ── 승인도 질문도 아닌 것: 헛돌기, 멈춘 오너, 쓸 모델 없음 ──
function StallCard({ issueId, todo }) {
  const post = (what) => settle(issueId, () => call(`/assignments/${todo.assignmentId}/${what}`, {}));
  const [name, ...text] = todo.text.split(' · ');
  return (
    <Card todo={todo.key} by={name} title="헛도는 것 같습니다">
      {text.join(' · ')}
      <div className="acts"><Button data-first size="sm" label={`${name}만 중단`} onClick={() => post('stop')} /><Button size="sm" label="그대로 두기" onClick={() => post('keep')} /></div>
    </Card>
  );
}
const FailedCard = ({ issueId, todo }) => (
  <Card todo={todo.key} by="오너" title="실패했습니다" tone="bad">
    <b>원인</b>: {todo.text}
    <div className="acts"><Button data-first size="sm" variant="primary" label="다시 시도" onClick={() => settle(issueId, () => call(`/assignments/${todo.assignmentId}/retry`, {}))} /></div>
  </Card>
);
function ModelCard({ issue, todo, role }) {
  const { state } = useHub();
  return (
    <Card todo={todo.key} by="허브" title="쓸 모델이 없습니다">
      {todo.text}
      <div className="acts"><ModelSelect label="쓸 모델" value={null} fallback={modelName(state.models, state.roles?.[role])} onChange={(choice) => choice && settle(issue.id, () => call(`/issues/${issue.id}/models`, { models: { ...issue.models, [role]: choice } }))} /><span className="small">이번 문제에만 씁니다. {ROLES.find((item) => item.id === role)?.name}의 기본값은 설정에서 바꿉니다.</span></div>
    </Card>
  );
}
function LimitCard({ assignments }) {
  const held = assignments.filter((item) => item.mark === 'lim');
  if (!held.length) return null;
  const at = Math.min(...held.map((item) => item.resetsAt ?? Infinity));
  const names = [...new Set(held.map((item) => PROVIDER[item.provider] ?? item.provider))].join(', ');
  const others = assignments.some((item) => item.mark === 'run' && item.status === 'running');
  // 충전 시각을 모르면 크레딧을 다 쓴 것일 수 있어 할 일이 없다고 하지 않는다. 대화에 남는 안내(server/core/limits.js WAIT.limit.say)와 뜻을 맞춘다
  const next = held.every((item) => item.resetsAt) ? '하실 일은 없습니다.'
    : `${Number.isFinite(at) ? '일부는 ' : ''}언제 충전되는지 알 수 없습니다. 크레딧을 다 쓴 것이면 충전해 주세요. 충전되면 저절로 이어서 합니다.`;
  return (
    <div className="box lim said"><b className="tone-lim">‖ 충전 뒤 이어서 진행{Number.isFinite(at) ? ` · ${chargeAt(at)}` : ''}</b><div>{names} 사용량이 다 찼습니다. 멈춘 자리를 저장했습니다. {next}</div>{others && <div className="quiet">다른 AI 를 쓰는 일은 계속 진행합니다.</div>}</div>
  );
}

export function Cards({ view }) {
  const { issue, approvals, questions, todos, assignments } = view;
  return (
    <>
      <LimitCard assignments={assignments} />
      {approvals.map((approval) => { const Kind = APPROVAL[approval.kind]; return <Kind key={approval.id} issueId={issue.id} projectId={issue.projectId} approval={approval} />; })}
      {todos.map((todo) => {
        if (todo.kind === 'stall') return <StallCard key={todo.key} issueId={issue.id} todo={todo} />;
        if (todo.kind === 'model') return <ModelCard key={todo.key} issue={issue} todo={todo} role={assignments.find((item) => item.id === todo.assignmentId)?.role} />;
        // 클로드 코드 웹에서 하는 일의 실패는 다시 시도할 배정이 없어 CloudTask 가 보인다
        return todo.kind === 'failure' && !todo.approvalId && !view.cloud ? <FailedCard key={todo.key} issueId={issue.id} todo={todo} /> : null;
      })}
      {questions.length > 0 && <QuestionCard key={questions.map((item) => item.id).join()} issueId={issue.id} questions={questions} />}
    </>
  );
}
