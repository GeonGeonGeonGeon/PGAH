// 내가 답해야 하는 카드. 카드마다 첫 단추에 data-first 를 두어 열면 초점이 그리로 간다.
import { useEffect, useState } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { Selector } from '@astryxdesign/core/Selector';
import { TextArea } from '@astryxdesign/core/TextArea';
import { TextInput } from '@astryxdesign/core/TextInput';
import { LEAVE } from '../../server/shared/answers.js';
import { call } from './api.js';
import { answerOf, dangerWords, fillAnswers } from './cardWords.js';
import { PROVIDER, ROLES, chargeAt, clock, modelName } from './format.js';
import { ModelSelect } from './ModelPicker.jsx';
import { isTouch } from './narrow.js';
import { Rich } from './Rich.jsx';
import { act, useHub } from './store.js';
import { useStored, writeStored } from './stored.js';
import { toast } from './toasts.js';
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

// 무슨 일이 생기는지를 쉬운 말로 먼저. 허브가 모르는 종류이면 서버의 까닭을 그대로 보인다
function Danger({ reason }) {
  const { known, unknown } = dangerWords(reason);
  return (
    <div className="danger-words">
      {known.length > 0 && <><b>허용하면 이런 일이 생깁니다</b><ul>{known.map(({ what, undo }) => <li key={what}>{what}<div className="quiet">{undo}</div></li>)}</ul></>}
      {(unknown.length > 0 || !known.length) && (
        <div>
          <b>{known.length ? '이런 까닭도 있습니다' : '허브가 멈춘 까닭'}</b>: {unknown.join(' · ') || '적혀 있지 않습니다'}
          <div className="quiet">허브가 쉬운 말로 풀지 못하는 종류라, 무슨 일이 생기는지 알려 드리지 못합니다. 모르겠으면 거부하고 AI 에게 물어보세요.</div>
        </div>
      )}
    </div>
  );
}

function DangerCard({ issueId, approval }) {
  const [busy, decide] = useDecide(issueId, approval);
  const form = useNote(`approval:${approval.id}`);
  const canRemember = approval.body.canRemember === true; // 서버가 된다고 한 것만. 매번 물어야 하는 명령에는 오지 않는다
  return (
    <Card todo={`approval:${approval.id}`} by={approval.by} title="되돌리기 어려운 명령입니다">
      <Danger reason={approval.body.reason} />
      <div className="quiet">실행할 명령</div>
      <pre className="code mono whole-command">{approval.body.command}</pre>
      <div style={{ marginTop: 7 }}>답할 때까지 {approval.by}만 기다립니다.</div>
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

// 오너가 맡긴 일의 실패. 옮기면 서버가 이 카드를 거둔다. all: 문제의 배정 모두
function FailureCard({ issueId, approval, all }) {
  const [busy, decide] = useDecide(issueId, approval);
  const { name, cause, assignments, failedId } = approval.body;
  return (
    <Card todo={`approval:${approval.id}`} by={name} title="실패했습니다" tone="bad">
      <div><b>원인</b>: {cause}</div>
      {assignments?.length > 0 && <div><b>줄인 지시</b>: {assignments.map((item) => item.goal).join(' / ')}</div>}
      <SwitchActs issueId={issueId} assignments={all.filter((item) => item.id === failedId)} run={(work) => settle(issueId, work)}>
        <Button data-first size="sm" variant="primary" label="다시 시도" isDisabled={busy} onClick={() => decide({ approve: true, choice: 'retry' })} />
        {assignments?.length > 0 && <Button size="sm" label="범위 줄여 다시" isDisabled={busy} onClick={() => decide({ approve: true, choice: 'smaller' })} />}
        <Button size="sm" variant="ghost" label="여기서 멈추기" isDisabled={busy} onClick={() => decide({ approve: false })} />
      </SwitchActs>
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
  const ready = questions.filter((item) => answerOf(picks[item.id]));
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
        <Button data-send size="sm" variant="primary" label="답 보내기" isDisabled={busy || ready.length < questions.length} onClick={() => send(questions.map((item) => ({ id: item.id, answer: answerOf(picks[item.id]) })))} />
        <span className="quiet">{questions.length}개 중 {ready.length}개 골랐습니다</span>
        <span className="end"><Button size="sm" label={ready.length ? '나머지는 추천대로' : '모두 추천대로'} isDisabled={busy || ready.length === questions.length} onClick={() => send(fillAnswers(questions, picks))} /></span>
      </div>
    </Card>
  );
}

// ── 승인도 질문도 아닌 것: 헛돌기, 멈춘 오너, 쓸 모델 없음 ──
// 방향은 배정마다 하나씩 저장한다. 헛도는 까닭이 바뀌면 카드(todo.key)가 새것이 되는데 그때도 적던 글이 이어진다. 칸을 닫아도 글은 남는다
function StallCard({ issueId, todo }) {
  const [text, setText] = useStored(`note:steer:${todo.assignmentId}`, '');
  const [opened, setOpened] = useStored(`~steer:${todo.assignmentId}`, null);
  const [busy, setBusy] = useState(false);
  const post = async (what, body = {}) => {
    setBusy(true);
    // 보내는 사이 더 적은 글은 지우지 않는다
    if (await settle(issueId, () => call(`/assignments/${todo.assignmentId}/${what}`, body))) { setText((now) => (now === text ? null : now)); setOpened(null); }
    setBusy(false);
  };
  const steer = () => { if (text.trim() && !busy) post('steer', { text: text.trim() }); };
  const onKeyDown = (event) => {
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing && !isTouch()) { event.preventDefault(); steer(); }
    if (event.key === 'Escape') { event.stopPropagation(); setOpened(false); }
  };
  const [name, ...why] = todo.text.split(' · ');
  return (
    <Card todo={todo.key} by={name} title="헛도는 것 같습니다">
      {why.join(' · ')}
      <div className="quiet">방향을 적어 보내면 일을 중단하지 않고, 그 말을 듣고 이어서 합니다.</div>
      {opened ?? Boolean(text) ? (
        <div className="form">
          <TextArea label={`${name}에게 보낼 방향`} isLabelHidden hasAutoFocus={opened === true} rows={2} placeholder="예: 그 방법은 그만두고, 설정 파일부터 확인해 줘" value={text} onChange={setText} onKeyDown={onKeyDown} />
          <div className="acts" style={{ marginTop: 0 }}><Button size="sm" variant="primary" label="방향 보내기" isDisabled={!text.trim() || busy} onClick={steer} /><Button size="sm" variant="ghost" label="닫기" isDisabled={busy} onClick={() => setOpened(false)} /></div>
        </div>
      ) : (
        <div className="acts"><Button data-first size="sm" variant="primary" label="방향 적어 보내기" isDisabled={busy} onClick={() => setOpened(true)} /><Button size="sm" label={`${name}만 중단`} isDisabled={busy} onClick={() => post('stop')} /><Button size="sm" label="그대로 두기" isDisabled={busy} onClick={() => post('keep')} /></div>
      )}
    </Card>
  );
}
// 고른 모델로 옮기면 무엇이 이어지는지. 옮기기를 확정하기 전에 보인다. 아직 시작하지 않은 일은 지금 쓰는 회사(from)가 비어 있을 수 있다
const KEEPS = '맡은 일, 지금까지 한 일의 기록, 고친 파일, 아직 전하지 않은 말과 답은 이어받습니다.';
function SwitchNote({ items, pick }) {
  const { state } = useHub();
  const to = state.models.find((model) => model.id === pick.id)?.provider;
  const from = [...new Set(items.map((item) => item.provider).filter(Boolean))];
  if (!from.length) return `지금까지 쓰던 AI 와 다른 회사의 모델이면 지금까지의 대화 내용은 이어지지 않습니다. ${KEEPS}`;
  if (from.some((provider) => provider !== to)) return `다른 회사의 AI(${PROVIDER[to] ?? to})로 옮깁니다. 지금까지의 대화 내용은 이어지지 않습니다. ${KEEPS}`;
  // 서비스와 로그인은 회사 전체가 막힌 것이라 같은 회사로 옮겨서는 풀리지 않을 수 있다
  const still = items.some((item) => item.mark === 'lim') ? ' 고른 모델의 사용량도 찼으면 충전될 때까지 기다립니다.' : items.some((item) => item.status !== 'failed') ? ' 이 회사의 서비스나 로그인 문제가 남아 있으면 옮긴 뒤에도 기다립니다.' : '';
  return `같은 회사의 모델이라 지금까지의 대화가 그대로 이어집니다.${still}`;
}
// 단추 줄과 '다른 모델로 이어 가기'. 카드와 배정 창(Org.jsx)이 함께 쓴다. 서버가 옮길 수 있다고 한 배정(canSwitch)만 보낸다. 고르기만 해서는 옮기지 않는다
export function SwitchActs({ issueId, assignments, run, children = null }) {
  const [isOpen, setOpen] = useState(false);
  const [pick, setPick] = useState(null);
  const [busy, setBusy] = useState(false);
  const movable = assignments.filter((item) => item.canSwitch === true);
  if (!children && !movable.length) return null;
  const close = () => { setOpen(false); setPick(null); };
  const send = async () => {
    setBusy(true);
    if (await run(() => call(`/issues/${issueId}/switch-model`, { model: pick, assignmentIds: movable.map((item) => item.id) }))) close();
    setBusy(false);
  };
  return (
    <>
      <div className="acts">{children}{movable.length > 0 && <Button size="sm" label="다른 모델로 이어 가기" aria-expanded={isOpen} isDisabled={busy} onClick={() => (isOpen ? close() : setOpen(true))} />}</div>
      {isOpen && movable.length > 0 && (
        <div className="switch-model" role="group" aria-label="다른 모델로 이어 가기">
          <div>이어 갈 모델을 골라 주세요. 옮길 일: {movable.map((item) => item.name).join(', ')}. {movable.length < assignments.length && '나머지는 그대로 기다립니다.'}</div>
          <div className="pick"><ModelSelect label="이어 갈 모델" width="100%" value={pick} onChange={setPick} /></div>
          <div role="status">{pick && <SwitchNote items={movable} pick={pick} />}</div>
          <div className="acts"><Button size="sm" variant="primary" label="이 모델로 이어 가기" isDisabled={!pick || busy} onClick={send} /><Button size="sm" variant="ghost" label="그만두기" isDisabled={busy} onClick={close} /></div>
        </div>
      )}
    </>
  );
}

const FailedCard = ({ issueId, todo, assignment }) => (
  <Card todo={todo.key} by="오너" title="실패했습니다" tone="bad">
    <b>원인</b>: {todo.text}
    <SwitchActs issueId={issueId} assignments={assignment ? [assignment] : []} run={(work) => settle(issueId, work)}>
      <Button data-first size="sm" variant="primary" label="다시 시도" onClick={() => settle(issueId, () => call(`/assignments/${todo.assignmentId}/retry`, {}))} />
    </SwitchActs>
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

// ── 사용 한도 ──
// 그 시각까지 남은 초. 지났거나 없으면 0
function useLeft(at) {
  const [, tick] = useState(0);
  const left = at ? Math.max(0, Math.ceil((at - Date.now()) / 1000)) : 0;
  useEffect(() => {
    if (!left) return undefined;
    const timer = setTimeout(() => tick((count) => count + 1), 1000);
    return () => clearTimeout(timer);
  });
  return left;
}
const sameTime = (a, b) => (a.resetsAt ?? null) === (b.resetsAt ?? null);
// 같은 한도에 막힌 배정끼리 묶는다. 화면에는 한도의 번호가 오지 않아 회사와 충전 시각이 같으면 같은 한도로 본다.
// 시작하기 전에 막힌 배정은 회사가 비어 있고, 시험하는 배정은 기다림에서 빠져 충전 시각이 없다. 둘 다 제 짝에 붙인다
function groupsOf(held) {
  const groups = [];
  const rank = (item) => (item.mark !== 'lim' ? 2 : item.provider ? 0 : 1);
  for (const item of held.toSorted((a, b) => rank(a) - rank(b))) {
    const own = groups.find(([first, ...rest]) => (rank(item) === 2 ? first.provider === item.provider && [first, ...rest].some((other) => other.probe?.trying)
      : sameTime(first, item) && (!item.provider || first.provider === item.provider)));
    if (own) own.push(item); else groups.push([item]);
  }
  return groups;
}

// 한도 하나. 앞의 배정 하나로 시험하면 같은 한도를 기다리던 일이 모두 이어진다. 둘 이상 나가지 않게 막는 것은 서버이고, 여기서는 누를 수 없는 때를 알린다
function LimitGroup({ issueId, items, isMany }) {
  const [busy, setBusy] = useState(false);
  const probes = items.map((item) => item.probe).filter(Boolean);
  const left = useLeft(Math.max(0, ...probes.map((probe) => probe.againAt ?? 0)));
  const trying = probes.some((probe) => probe.trying);
  const failed = trying ? null : probes.map((probe) => probe.failed).filter(Boolean).sort((a, b) => b.at - a.at)[0];
  const [{ provider, resetsAt }] = items;
  const name = PROVIDER[provider] ?? provider ?? 'AI';
  const probe = async () => {
    setBusy(true);
    const answer = await act(() => call(`/assignments/${items[0].id}/probe`, {}));
    // 다른 기기가 먼저 눌렀거나 다른 까닭으로 시작할 수 없으면 서버가 시험하지 않고 까닭만 답한다. 알리지 않으면 눌러도 아무 일이 없는 것처럼 보인다
    if (answer?.started === false) toast({ title: '새로 시험하지 않았습니다', text: answer.why, key: 'probe' });
    setBusy(false);
  };
  return (
    <div className="limit" role="group" aria-label={`${name} 사용량`}>
      {isMany && <div><b>{name}</b> · {resetsAt ? `${chargeAt(resetsAt)} 충전` : trying ? '해 보는 중' : '충전 시각 모름'} · {items.map((item) => item.name).join(', ')}</div>}
      <div role="status">
        {trying && <div>지금 되는지 해 보는 중입니다. 되면 기다리던 일이 모두 이어집니다.</div>}
        {failed && <div>{clock(failed.at)}에 다시 해 봤지만 아직 안 됩니다. 까닭: {failed.why}<br />원래대로 {resetsAt ? `${chargeAt(resetsAt)} 충전을` : '충전을'} 기다립니다.</div>}
      </div>
      <SwitchActs issueId={issueId} assignments={trying ? [] : items} run={act}>
        {canProbe(items) && <Button size="sm" label={trying ? '해 보는 중' : '지금 다시 해 보기'} isDisabled={busy || trying || left > 0} onClick={probe} />}
      </SwitchActs>
      {!trying && left > 0 && <div className="quiet">{left < 60 ? `${left}초` : `${Math.ceil(left / 60)}분`} 뒤에 다시 누를 수 있습니다.</div>}
    </div>
  );
}
// 앞 버전의 서버는 이 칸을 주지 않고 시험해 달라는 말도 받지 못한다
const canProbe = (items) => items.some((item) => item.probe !== undefined);

function LimitCard({ issueId, assignments }) {
  // 시험하는 배정은 기다림에서 빠지지만, 될지 알 때까지 카드에 남긴다
  const held = assignments.filter((item) => item.mark === 'lim' || item.probe?.trying);
  if (!held.length) return null;
  const waiting = held.filter((item) => item.mark === 'lim');
  const at = Math.min(...waiting.map((item) => item.resetsAt ?? Infinity));
  const names = [...new Set(held.map((item) => PROVIDER[item.provider] ?? item.provider).filter(Boolean))].join(', ') || 'AI';
  const others = assignments.some((item) => item.mark === 'run' && item.status === 'running' && !held.includes(item));
  const groups = groupsOf(held);
  const can = canProbe(held);
  // 충전 시각을 모르면 크레딧을 다 쓴 것일 수 있어 할 일이 없다고 하지 않는다. 대화에 남는 안내(server/core/limits.js WAIT.limit.say)와 뜻을 맞춘다
  const next = !waiting.length ? ''
    : waiting.every((item) => item.resetsAt) ? `기다리면 저절로 이어서 하니 꼭 하실 일은 없습니다.${can ? " 크레딧을 더 샀다면 '지금 다시 해 보기' 를 누르세요. 충전 시각 전이라도 되면 바로 이어 갑니다." : ''}`
      : `${Number.isFinite(at) ? '일부는 ' : ''}언제 충전되는지 알 수 없습니다. 크레딧을 다 쓴 것이면 충전해 주세요. 충전되면 저절로 이어서 합니다.${can ? " 크레딧을 더 산 뒤 '지금 다시 해 보기' 를 누르면 바로 해 봅니다." : ''}`;
  return (
    <div className="box lim said">
      <b className="tone-lim">‖ 충전 뒤 이어서 진행{Number.isFinite(at) ? ` · ${chargeAt(at)}` : ''}</b>
      <div>{names} 사용량이 다 찼습니다. 멈춘 자리를 저장했습니다. {next}</div>
      {others && <div className="quiet">다른 AI 를 쓰는 일은 계속 진행합니다.</div>}
      {groups.map((items) => <LimitGroup key={`${items[0].provider}:${items[0].resetsAt}`} issueId={issueId} items={items} isMany={groups.length > 1} />)}
    </div>
  );
}

export function Cards({ view }) {
  const { issue, approvals, questions, todos, assignments } = view;
  return (
    <>
      <LimitCard issueId={issue.id} assignments={assignments} />
      {approvals.map((approval) => { const Kind = APPROVAL[approval.kind]; return <Kind key={approval.id} issueId={issue.id} projectId={issue.projectId} approval={approval} all={assignments} />; })}
      {todos.map((todo) => {
        if (todo.kind === 'stall') return <StallCard key={todo.key} issueId={issue.id} todo={todo} />;
        if (todo.kind === 'model') return <ModelCard key={todo.key} issue={issue} todo={todo} role={assignments.find((item) => item.id === todo.assignmentId)?.role} />;
        // 클로드 코드 웹에서 하는 일의 실패는 다시 시도할 배정이 없어 CloudTask 가 보인다
        return todo.kind === 'failure' && !todo.approvalId && !view.cloud ? <FailedCard key={todo.key} issueId={issue.id} todo={todo} assignment={assignments.find((item) => item.id === todo.assignmentId)} /> : null;
      })}
      {questions.length > 0 && <QuestionCard key={questions.map((item) => item.id).join()} issueId={issue.id} questions={questions} />}
    </>
  );
}
