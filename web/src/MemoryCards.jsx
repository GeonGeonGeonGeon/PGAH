// 기억에 관한 카드: 담당이 제안한 것을 저장할지, 쌓인 것을 정리할지. 완료한 문제에서도 답할 수 있다.
import { useState } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { CheckboxInput } from '@astryxdesign/core/CheckboxInput';
import { TextArea } from '@astryxdesign/core/TextArea';
import { call } from './api.js';
import { Card } from './Cards.jsx';
import { Fold } from './parts.jsx';
import { act } from './store.js';
import { useStored } from './stored.js';
import { settle } from './todos.js';

// ── 제안한 기억 ──
const NOTHING = {};
const LIMIT = 200; // 서버가 받는 길이
const oneLine = (text) => text.replace(/\s+/g, ' ').trim(); // 기억은 한 문장이라 줄을 바꾸지 않는다
const isChanged = (item, edit) => edit !== undefined && oneLine(edit) !== item.text;

const USES = { rule: '앞으로 이 담당이 늘 지킵니다', fact: '비슷한 일을 할 때 참고합니다' };
const useOf = ({ why, kind }) => why?.trim() || (USES[kind] ?? USES.fact);

// 고친 문장을 저장할 수 없는 까닭. 고치지 않은 것은 언제나 저장할 수 있다
function wrongWith(item, edit) {
  if (!isChanged(item, edit)) return null;
  const { length } = oneLine(edit);
  if (!length) return '비어 있으면 기억할 수 없습니다';
  return length > LIMIT ? `${LIMIT}자까지 적을 수 있습니다. 지금 ${length}자입니다` : null;
}

function Suggestion({ item, no, by, edit, isOnly, busy, onEdit, onSend }) {
  const [opened, setOpened] = useState(false); // 눌러서 열었을 때만 칸으로 초점을 옮긴다. 쓰다 만 칸이 다시 그려질 때는 빼앗지 않는다
  const isEditing = edit !== undefined;
  const wrong = wrongWith(item, edit);
  const save = isEditing ? '고친 글로 기억하기' : '기억하기';
  const close = () => {
    const card = document.activeElement?.closest('[data-todo]');
    onEdit(undefined);
    requestAnimationFrame(() => card?.querySelector(`[data-edit="${item.id}"]`)?.focus());
  };
  const onKeyDown = (event) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === 'Enter') event.preventDefault();
    if (event.key === 'Escape') { event.stopPropagation(); close(); }
  };
  return (
    <div className="memory">
      <div><b>{useOf(item)}</b>{by && <span className="quiet"> · {by}</span>}</div>
      {isEditing ? <TextArea label={`${no}번 기억할 문장`} isLabelHidden hasAutoFocus={opened} rows={2} value={edit} isDisabled={busy} status={wrong ? { type: 'error', message: wrong } : undefined} onChange={(text) => onEdit(text.replace(/\s*\n\s*/g, ' '))} onKeyDown={onKeyDown} />
        : <div>{item.text}</div>}
      {item.where?.length > 0 && <Fold title={`근거 ${item.where.length}개`}><ul className="mono">{item.where.map((place) => <li key={place}>{place}</li>)}</ul></Fold>}
      <div className="acts">
        <Button data-first={isOnly ? '' : undefined} size="sm" variant={isOnly ? 'primary' : 'secondary'} label={save} aria-label={`${no}번 ${save}`} isDisabled={busy || Boolean(wrong)} onClick={() => onSend([item.id], [])} />
        {isEditing ? <Button size="sm" variant="ghost" label="고치기 취소" aria-label={`${no}번 고치기 취소`} isDisabled={busy} onClick={close} />
          : <Button data-edit={item.id} size="sm" label="고치기" aria-label={`${no}번 고치기`} isDisabled={busy} onClick={() => { setOpened(true); onEdit(item.text); }} />}
        <Button size="sm" variant="ghost" label="버리기" aria-label={`${no}번 버리기`} isDisabled={busy} onClick={() => onSend([], [item.id])} />
      </div>
    </div>
  );
}

function Suggested({ issueId, items }) {
  const [busy, setBusy] = useState(false);
  const [edits, setEdits] = useStored(`memory-edits:${issueId}`, NOTHING); // 고치는 중인 문장. 저장하거나 버릴 때까지 남는다
  const forget = (ids) => setEdits((old) => { const left = Object.entries(old).filter(([id]) => !ids.includes(Number(id))); return left.length ? Object.fromEntries(left) : null; });
  // 남은 것이 있으면 이 카드에 머물고, 다 정했으면 이 문제에 남은 다음 카드로 간다
  const send = async (save, drop) => {
    setBusy(true);
    const changed = items.filter((item) => save.includes(item.id) && isChanged(item, edits[item.id])).map((item) => [item.id, oneLine(edits[item.id])]);
    const work = () => call(`/issues/${issueId}/memories`, { save, drop, edits: Object.fromEntries(changed) });
    if (await (save.length + drop.length < items.length ? act(work) : settle(issueId, work))) forget([...save, ...drop]);
    setBusy(false);
  };
  const ids = items.map((item) => item.id);
  const names = [...new Set(items.map((item) => item.by))];
  const many = items.length > 1;
  const isWrong = items.some((item) => wrongWith(item, edits[item.id]));
  return (
    <Card todo={`memory:${issueId}`} by={names.join(', ')} title="다음을 위해 기억해 둘까요?">
      <div className="quiet">기억하기를 누른 것만 저장합니다. 문장을 고쳐서 기억할 수도 있습니다.</div>
      <div className="rows">{items.map((item, index) => (
        <Suggestion key={item.id} item={item} no={index + 1} by={names.length > 1 ? item.by : null} edit={edits[item.id]} isOnly={!many} busy={busy} onSend={send}
          onEdit={(text) => (text === undefined ? forget([item.id]) : setEdits((old) => ({ ...old, [item.id]: text })))} />
      ))}</div>
      {many && (
        <div className="acts">
          <Button data-first size="sm" variant="primary" label="모두 기억하기" isDisabled={busy || isWrong} onClick={() => send(ids, [])} /><Button size="sm" label="모두 버리기" isDisabled={busy} onClick={() => send([], ids)} />
          {isWrong && <span className="quiet">고치던 문장을 마저 고치면 누를 수 있습니다</span>}
        </div>
      )}
    </Card>
  );
}

// ── 쌓인 기억 정리 ──
const KIND = { rule: '규칙', fact: '사실' };
// 묶음 하나를 고르면 무슨 일이 생기는지
function whatOf({ removed, added }) {
  const [from, to] = [removed.length, added.length];
  if (!from) return `${to}개를 새로 더합니다`;
  if (!to) return `${from}개를 뺍니다`;
  if (from > 1) return to === 1 ? `${from}개를 하나로 합칩니다` : `${from}개를 ${to}개로 다시 씁니다`;
  if (to > 1) return `하나를 ${to}개로 나눕니다`;
  if (removed[0].text !== added[0].text) return '문장을 고쳐 씁니다';
  return removed[0].kind === added[0].kind ? '근거만 고칩니다' : `${KIND[removed[0].kind]}에서 ${KIND[added[0].kind]}로 옮깁니다`;
}

const Sign = ({ is }) => <span className="mono" role="img" aria-label={is === '−' ? '빼는 줄' : '더하는 줄'}>{is}</span>;
function Lines({ removed, added }) {
  const sides = [['−', removed], ['+', added]];
  const places = sides.flatMap(([sign, items]) => [...new Set(items.flatMap((item) => item.where ?? []))].map((place) => [sign, place]));
  return (
    <>
      {sides.flatMap(([sign, items]) => items.map((item, index) => <div key={sign + index} className={sign === '−' ? 'line-gone' : undefined}><Sign is={sign} /> {item.text}</div>))}
      {places.length > 0 && <Fold title={`근거 ${new Set(places.map(([, place]) => place)).size}개`}><ul className="mono">{places.map(([sign, place]) => <li key={sign + place}><Sign is={sign} /> {place}</li>)}</ul></Fold>}
    </>
  );
}

function Tidy({ issueId, tidy }) {
  const [busy, setBusy] = useState(false);
  const [off, setOff] = useStored(`tidy-off:${tidy.id}`, null); // 빼 둔 묶음의 자리. 처음에는 모두 골라져 있다
  const changes = tidy.changes?.length ? tidy.changes : null; // 묶음이 없는 옛 응답이면 통째로 정리한다
  const picked = changes?.map((_, index) => index).filter((index) => !off?.includes(index));
  const count = (side) => picked.reduce((sum, index) => sum + changes[index][side].length, 0);
  const after = changes ? tidy.before - count('removed') + count('added') : tidy.after;
  const isNone = picked?.length === 0;
  const pick = (index, on) => setOff((old) => { const left = (old ?? []).filter((item) => item !== index); if (!on) left.push(index); return left.length ? left : null; });
  const decide = async (approve) => {
    setBusy(true);
    if (await settle(issueId, () => call(`/tidies/${tidy.id}`, { approve, ...(approve && changes && { changes: picked }) }))) setOff(null);
    setBusy(false);
  };
  return (
    <Card todo={`tidy:${tidy.id}`} by={tidy.by} title={isNone ? `쌓인 기억 ${tidy.before}개에서 정리할 것을 골라 주세요` : `쌓인 기억 ${tidy.before}개를 ${after}개로 정리할까요?`}>
      <div className="quiet">겹치거나 낡은 것을 줄인 안입니다. {changes ? '고른 것만 정리하고, 고르지 않은 기억은 그대로 둡니다.' : '아래에 없는 기억은 그대로 둡니다.'}</div>
      <div className="rows">{changes ? changes.map((change, index) => (
        <div key={index} className="memory" role="group" aria-label={`${index + 1}번 묶음`}>
          <CheckboxInput size="sm" label={`${index + 1}. ${whatOf(change)}`} value={picked.includes(index)} isDisabled={busy} onChange={(on) => pick(index, on)} />
          <Lines removed={change.removed} added={change.added} />
        </div>
      )) : <div className="memory"><Lines removed={tidy.removed} added={tidy.added} /></div>}</div>
      <div className="acts">
        <Button data-first size="sm" variant="primary" label="정리하기" isDisabled={busy || isNone} onClick={() => decide(true)} /><Button size="sm" label="그대로 두기" isDisabled={busy} onClick={() => decide(false)} />
        {changes && <span className="quiet" aria-live="polite">{changes.length}묶음 중 {picked.length}묶음 골랐습니다</span>}
      </div>
    </Card>
  );
}

export const MemoryCards = ({ view }) => <>{view.memories.length > 0 && <Suggested issueId={view.issue.id} items={view.memories} />}{view.tidies.map((tidy) => <Tidy key={tidy.id} issueId={view.issue.id} tidy={tidy} />)}</>;
