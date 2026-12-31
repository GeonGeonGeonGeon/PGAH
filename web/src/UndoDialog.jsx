// 되돌리기 전에 묻는 창. 파일마다 무엇이 빠지고 누구의 변경이 남는지 보이고, 겹쳐서 떼어 낼 수 없는 파일은 어떻게 할지 고르게 한다.
import { useCallback, useEffect, useId, useMemo, useState } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { CodeDiff } from '@astryxdesign/core/CodeDiff';
import { Dialog } from '@astryxdesign/core/Dialog';
import { Layout, LayoutContent, LayoutFooter } from '@astryxdesign/core/Layout';
import { RadioList, RadioListItem } from '@astryxdesign/core/RadioList';
import { call } from './api.js';
import { act } from './store.js';

const NOTE = { busy: '지금은 되돌릴 수 없습니다', lost: '보관본이 없어 그대로 둡니다', same: '뺄 내용이 남아 있지 않습니다', changed: '함께 돌던 다른 일의 변경이 섞였을 수 있습니다' };
const OLD_CHANGED = '그 뒤에 또 바뀐 내용까지 사라집니다'; // stays 를 주지 않는 옛 서버는 작업 전 내용으로 통째로 바꾼다
const SHOWN = 12;
const AGAIN_MS = 600; // '다시 확인' 을 두 번 누른 것이 그 자리에 새로 뜬 되돌리기 단추에 닿지 않게, 확인하는 표시를 잠깐 남긴다
const GOAL = 90;

// ── 무엇을 할지 ──
const canUndo = (item) => item.state === 'ready' || item.state === 'changed';
// 되돌리면 지워지는 파일: 작업 전에는 없었고 지금은 있는 것. 되돌리지 못하는 파일(lost, busy, stuck)도 original 이 null 일 수 있어 상태를 함께 본다
const isGone = (item) => canUndo(item) && item.original === null && item.now !== null;
// 겹친 파일을 '뒤에 고친 것까지' 되돌리면 지워지는가. 서버가 그때 적는 작업 전 내용(start)으로 가린다. 줄은 글이 아니거나 너무 크면 오지 않아 믿을 수 없다
const isGoneWhole = (item) => item.start === null && item.now !== null;
// 고른 것과 본 것은 그때의 내용(now)에 묶는다. 다시 확인한 사이 파일이 또 바뀌었으면 처음부터 다시 보고 고른다
export const keyOf = (item) => `${item.path}:${item.now}`;

// 고른 것(picks)과, 사라지는 줄이나 줄로 보일 수 없다는 알림을 본 것(seen)으로 지금 되돌릴 수 있는지와 무엇을 되돌릴지를 정한다
export function planOf(items, picks = {}, seen = {}) {
  const pick = (item) => { const value = picks[keyOf(item)]; return item.choices?.includes(value) ? value : null; };
  const stuck = items.filter((item) => item.state === 'stuck');
  const whole = stuck.filter((item) => pick(item) === 'whole');
  const skip = stuck.filter((item) => pick(item) === 'skip');
  const open = stuck.filter((item) => !pick(item));
  const touched = [...items.filter(canUndo), ...whole];
  const busy = items.filter((item) => item.state === 'busy');
  const unread = whole.filter((item) => !seen[keyOf(item)]); // 사라지는 줄이나, 줄로 보일 수 없다는 알림이 화면에 나온 뒤에만 되돌린다
  const gone = [...items.filter(isGone), ...whole.filter(isGoneWhole)];
  return { pick, stuck, whole, skip, open, touched, busy, unread, gone, isReady: !busy.length && !open.length && !unread.length && touched.length > 0 };
}
export function requestOf(scope, items, picks) {
  const { whole, skip } = planOf(items, picks);
  return { ...scope, force: items.some((item) => item.state === 'changed'), whole: Object.fromEntries(whole.map((item) => [item.path, item.now])), skip: skip.map((item) => item.path) };
}

// ── 누구의 변경인지 ──
const isKnown = (owner) => owner.assignmentId !== null;
const nameOf = (owner) => (isKnown(owner) ? owner.name : '직접 고쳤거나 누구인지 모르는 변경');
const briefly = (goal) => { const line = goal.split('\n')[0]; return line.length > GOAL ? `${line.slice(0, GOAL)}…` : line; };
const different = (owners) => [...new Map(owners.map((owner) => [owner.assignmentId, owner])).values()];
function Owners({ of: owners, issueId }) {
  if (!owners.length) return <span className="owners">누구의 변경인지 알 수 없습니다</span>;
  return <span className="owners">{owners.map((owner) => <span key={owner.assignmentId}><b>{nameOf(owner)}</b>{isKnown(owner) && owner.goal && ` · ${briefly(owner.goal)}`}{isKnown(owner) && owner.issueId !== issueId && ` (문제 #${owner.issueId})`}</span>)}</span>;
}

// ── 줄 ── side: out 은 빠지는 것, stay 는 남는 남의 변경, whole 은 작업 전으로 통째로 돌릴 때 사라지는 것
// 글이 아니거나 너무 큰 파일. 통째로 돌릴 때는 줄이 없어도 남의 변경까지 사라진다는 것을 알린다. 시험이 바로 그려 본다
export function NoLines({ why, side }) {
  if (side !== 'whole') return <span className="quiet">줄로 보일 수 없습니다: {why}</span>;
  return <span className="tone-ask">무엇이 사라지는지 줄로 보일 수 없습니다: {why}. 여기에 보이지 않아도, 뒤에 고친 내용까지 모두 사라집니다.</span>;
}
function Lines({ scope, item, side, onRead }) {
  const { path } = item;
  const [data, setData] = useState(null);
  const [turn, setTurn] = useState(0);
  useEffect(() => {
    let live = true;
    setData(null);
    call('/undo/preview/diff', { ...scope, path, side }).then((value) => { if (live) { setData(value); onRead?.(item, value); } }, (error) => { if (live) setData({ error: error.message }); });
    return () => { live = false; };
  }, [turn]);
  // CodeDiff 는 그릴 때마다 모든 줄을 다시 그린다. 다른 파일에서 고를 때마다 그러지 않게 붙들어 둔다
  return useMemo(() => {
    if (!data) return <span className="quiet">바뀌는 줄을 읽는 중입니다…</span>;
    if (data.error) return <span className="again"><span className="tone-ask">바뀌는 줄을 읽지 못했습니다: {data.error}</span><Button size="sm" label="다시 읽기" onClick={() => setTurn(turn + 1)} /></span>;
    if (data.why) return <NoLines why={data.why} side={side} />;
    if ((data.before ?? '') === (data.after ?? '')) return <span className="quiet">달라지는 줄이 없습니다.</span>;
    return <CodeDiff source={{ before: data.before, after: data.after, path }} collapsible={false} isWrapped maxHeight={260} />;
  }, [data, turn, path, side]);
}

// 누르면 펼친다. 안은 펼쳤을 때만 그린다
function Peek({ title, className, children }) {
  const [open, setOpen] = useState(false);
  return <details className={className} open={open} onToggle={(event) => setOpen(event.currentTarget.open)}><summary>{title}</summary>{open && children}</details>;
}

const countText = ({ added, removed }) => [removed > 0 && `${removed}줄 없어짐`, added > 0 && `${added}줄 되살아남`].filter(Boolean).join(' · ');
// 펼쳤을 때 보이는 것. 시험이 펼친 모양을 바로 그려 본다
export function FileDetail({ item, scope }) {
  return (
    <div className="inside">
      {item.state === 'changed' && item.why && <span className="tone-ask">{item.why}</span>}
      <b>되돌리면 빠지는 것</b>
      <span className="quiet">{isGone(item) ? '작업 전에 없던 파일이라 파일째 지워집니다.' : '− 줄은 없어지고 + 줄은 되살아납니다.'}</span>
      <Lines scope={scope} item={item} side="out" />
      <b>되돌려도 남는 다른 변경</b>
      {item.stays.length > 0 ? <>
        <Owners of={item.stays} issueId={scope.issueId} />
        <span className="quiet">작업 전과 견준 것입니다. 되돌린 뒤에도 아래처럼 바뀐 채로 남습니다.</span>
        <Lines scope={scope} item={item} side="stay" />
      </> : <span className="quiet">없습니다.</span>}
    </div>
  );
}
function FileRow({ item, scope }) {
  const note = item.state === 'changed' && !item.stays ? OLD_CHANGED : NOTE[item.state];
  const title = <span className="mono">{item.path}{isGone(item) && <span className="tone-ask"> · 지워집니다</span>}{note && <span className={item.state === 'changed' ? 'tone-ask' : 'quiet'}> · {note}</span>}</span>;
  if (!canUndo(item) || !item.stays) return <div className="file">{title}</div>;
  const facts = [item.out && countText(item.out), item.stays.length > 0 && `남는 변경: ${item.stays.map(nameOf).join(', ')}`].filter(Boolean).join(' · ');
  return <Peek className="file" title={<>{title}{facts && <span className="facts">{facts}</span>}</>}><FileDetail item={item} scope={scope} /></Peek>;
}

// 뒤에 고친 일을 먼저 되돌리는 길. 어디서 하는지까지 알린다. 그 문제에 바뀐 파일로 보이지 않는 일(isHidden)은 먼저 되돌릴 수 없어 권하지 않는다
function wayOut(by, issueId) {
  const known = by.filter(isKnown);
  const here = [...new Set(known.filter((owner) => owner.issueId === issueId).map((owner) => owner.name))];
  const others = [...new Set(known.filter((owner) => owner.issueId !== issueId).map((owner) => `문제 #${owner.issueId}`))];
  const places = [here.length > 0 && `이 화면의 파일 목록 아래에서 ${here.join(', ')}의 일`, others.length > 0 && `${others.join(', ')} 의 변경 파일 화면에서 그 일`].filter(Boolean);
  if (!places.length) return '이 일의 변경만 빼고 싶으면 창을 닫고 파일을 직접 고쳐 주세요.';
  return `뒤에 고친 일을 먼저 되돌리는 길도 있습니다. 창을 닫고 ${places.join(', 또는 ')}을 먼저 되돌린 뒤 이 창을 다시 열어 주세요.`;
}

function StuckFile({ item, scope, pick, onPick, onRead }) {
  const by = item.by ?? [];
  const losing = different([...by, ...(item.stays ?? [])]); // 통째로 돌리면 겹친 것뿐 아니라 남을 수 있던 남의 변경까지 모두 사라진다
  const choices = item.choices ?? [];
  return (
    <div className="stuck">
      <span className="mono">{item.path}</span>
      <span>{item.why ?? '같은 곳을 뒤에 또 고쳐, 이 일의 변경만 떼어 낼 수 없습니다.'}</span>
      {!item.isMoving && <><span>같은 곳을 뒤에 고친 것:</span><Owners of={by} issueId={scope.issueId} /></>}
      {choices.length > 0 ? (
        <RadioList label={`${item.path} 을 어떻게 할까요?`} isLabelHidden size="sm" value={pick ?? ''} onChange={(value) => onPick([item], value)}>
          {choices.includes('skip') && <RadioListItem align="first-line" value="skip" label="이 파일은 그대로 두기" description="이 파일은 바꾸지 않고 나머지만 되돌립니다." />}
          {choices.includes('whole') && <RadioListItem align="first-line" value="whole" label="뒤에 고친 것까지 함께 되돌리기" description={<span className="losing"><span className="tone-ask">{isGoneWhole(item) ? '이 파일이 지워지고' : '이 파일이 작업 전 내용으로 돌아가고'}, 아래의 변경도 함께 사라집니다.</span><Owners of={losing} issueId={scope.issueId} /></span>} />}
        </RadioList>
      ) : !item.isMoving && <span className="tone-ask">이 파일은 여기서 고를 수 있는 길이 없어, 지금은 함께 되돌릴 수 없습니다. 다른 파일은 그 파일을 열어 하나씩 되돌릴 수 있습니다.</span>}
      {pick === 'whole' && <div className="inside"><b>이 파일에서 빠지는 것 모두</b>{isGoneWhole(item) && <span className="tone-ask">작업 전에 없던 파일이라 파일째 지워집니다.</span>}<Lines scope={scope} item={item} side="whole" onRead={onRead} /></div>}
      {!item.isMoving && <span className="quiet">{wayOut(item.isHidden ? [] : by, scope.issueId)}</span>}
    </div>
  );
}

// ── 창 ── 고른 것은 밖에서 받는다. 시험이 브라우저 없이 상태마다 그려 본다
export function UndoBox({ ask, picks, seen, sending, onPick, onRead, onRun, onAgain, onClose }) {
  const [titleId, aboutId] = [useId(), useId()];
  const { items, scope } = ask;
  const plan = planOf(items, picks, seen);
  const { stuck, open, touched, busy, unread, gone, whole } = plan;
  // AI 가 도는 동안 사용자가 만든 파일도 함께 지워질 수 있다. 목록이 잘려도 이름이 보이게 지워지는 파일을 앞에 두고, 눈여겨볼 것을 그다음에 둔다
  const rank = (item) => (isGone(item) ? 0 : item.state === 'changed' ? 1 : 2);
  const files = items.filter((item) => item.state !== 'stuck').toSorted((a, b) => rank(a) - rank(b));
  const rest = files.slice(SHOWN);
  const restGone = rest.filter(isGone).length;
  const changed = items.filter((item) => item.state === 'changed').length;
  const keeps = items.every((item) => item.stays); // 남의 변경을 남기는 서버인지
  // 까닭은 서버가 안다(도는 중인지, 멈춘 뒤 꺼지는 중인지). 막은 배정마다 하나씩 보이고, 까닭을 주지 않는 옛 서버면 여기 있는 글을 쓴다
  const reasons = [...Map.groupBy(busy, (item) => item.busyId).values()].map(([item]) => item.why ?? `${item.path} 는 지금 실행 중인 일이 고칠 수 있어 되돌릴 수 없습니다. 끝나거나 멈춘 뒤에 다시 눌러 주세요.`);
  const skippable = open.filter((item) => item.choices?.includes('skip'));
  const row = (item) => <FileRow key={`${keyOf(item)}:${item.original}`} item={item} scope={scope} />;
  // 살피는 사이에도 바뀌는 파일(isMoving)은 겹친 것이 아니다. 쓰는 프로그램을 끄고 다시 확인하면 풀린다
  const moving = stuck.filter((item) => item.isMoving).length;
  const clashing = stuck.length - moving;
  const kind = open.some((item) => item.isMoving) ? '' : '겹친 ';
  const isRetry = busy.length > 0 || stuck.some((item) => item.isMoving && !item.choices?.length); // 다시 확인하는 것 말고는 할 것이 없다

  const [label, action] = isRetry ? ['다시 확인', onAgain] : touched.length ? [`파일 ${touched.length}개 되돌리기`, onRun] : stuck.length ? ['되돌리기', onRun] : ['확인', onClose];
  const isBlocked = !isRetry && (touched.length > 0 || stuck.length > 0) && !plan.isReady;
  const need = !isBlocked ? null
    : open.some((item) => !item.choices?.length) ? '고를 길이 없는 파일이 있어 함께 되돌릴 수 없습니다.'
    : open.length ? `${kind}파일 ${open.length}개를 어떻게 할지 골라 주세요.`
    : unread.length ? '빠지는 줄이 보이면 누를 수 있습니다.' : '모두 그대로 두기로 해 되돌릴 파일이 없습니다.';
  return (
    <Dialog isOpen onOpenChange={onClose} width={640} maxHeight="82dvh" purpose="form" role="alertdialog" aria-labelledby={titleId} aria-describedby={aboutId} className="undo">
      <Layout
        content={<LayoutContent>
          <h2 id={titleId}>{ask.what} 되돌리기</h2>
          <div className="undo-list">
            <div className="undo-list" id={aboutId}>
              {busy.length > 0 && <>{reasons.map((why) => <span key={why}>{why}</span>)}<span className={ask.isAgain ? 'tone-ask' : undefined} role="status">{ask.isAgain ? '방금 다시 확인했지만 아직 되돌릴 수 없습니다. 조금 더 있다가 다시 눌러 주세요.' : "되돌릴 수 있게 됐는지는 아래 '다시 확인' 을 누르면 알 수 있습니다."}</span></>}
              {moving > 0 && <span className="tone-ask" role="status">파일 {moving}개는 {ask.isAgain ? '방금 다시 확인했지만 아직도' : '지금도'} 바뀌고 있어, 무엇을 빼야 할지 셈하지 못했습니다. 그 파일을 쓰는 프로그램이 있으면 끄고 '다시 확인' 을 눌러 주세요. 지금은 어떤 파일도 바꾸지 않았습니다.</span>}
              {clashing > 0 && <span className="tone-ask">파일 {clashing}개는 뒤에 고친 내용과 같은 곳이 겹쳐, 고른 일의 변경만 뺄 수 없습니다. 어떻게 할지 고르기 전에는 어떤 파일도 바꾸지 않습니다.</span>}
              {!busy.length && !touched.length && !stuck.length && <span>되돌릴 수 있는 파일이 없습니다.</span>}
              {!busy.length && touched.length > 0 && <>
                {gone.length < touched.length && <span>{!keeps ? '아래 파일을 AI 가 고치기 전 내용으로 바꿉니다.' : `고른 일이 바꾼 내용만 뺍니다. 다른 일이나 직접 고친 내용은 남습니다.${whole.length ? ` 다만 '뒤에 고친 것까지' 를 고른 파일 ${whole.length}개는 모두 작업 전으로 돌아갑니다.` : ''}`}</span>}
                {gone.length > 0 && <span className="tone-ask">{gone.length < touched.length ? '그 가운데 ' : '아래 파일 '}{gone.length}개는 작업 전에 없던 파일이라 지워집니다. 그동안 직접 만든 파일이 섞여 있지 않은지 봐 주세요.</span>}
                {keeps && changed > 0 && <span className="tone-ask">파일 {changed}개는 함께 돌던 다른 일의 변경이 섞였을 수 있습니다. 파일을 눌러 빠지는 줄을 봐 주세요.</span>}
                <span>커밋은 건드리지 않고, 되돌리기도 취소할 수 있습니다.{gone.length > 0 && ' 취소하면 지워진 파일도 다시 생깁니다.'}</span>
              </>}
            </div>
            {moving > 0 && !isRetry && <div><Button size="sm" label="다시 확인" isLoading={sending} onClick={onAgain} /></div>}
            {skippable.length > 1 && <div><Button size="sm" label={`${kind}파일 ${skippable.length}개 모두 그대로 두기`} onClick={() => onPick(skippable, 'skip')} /></div>}
            {stuck.map((item) => <StuckFile key={keyOf(item)} item={item} scope={scope} pick={plan.pick(item)} onPick={onPick} onRead={onRead} />)}
            {stuck.length > 0 && files.length > 0 && <span className="quiet">{moving ? '나머지 파일' : '겹치지 않은 파일'}</span>}
            {files.slice(0, SHOWN).map(row)}
            {rest.length > 0 && <Peek title={<span className="quiet">외 {rest.length}개{restGone > 0 && <span className="tone-ask"> · 그 가운데 {restGone}개도 지워집니다</span>}</span>}><div className="undo-list">{rest.map(row)}</div></Peek>}
          </div>
        </LayoutContent>}
        footer={<LayoutFooter><div className="acts">
          <span className="need" role="status">{need}</span>
          <Button variant="ghost" label="그만두기" onClick={onClose} data-autofocus />
          <Button variant={isRetry ? 'primary' : 'destructive'} label={label} isDisabled={isBlocked} isLoading={sending} onClick={action} />
        </div></LayoutFooter>}
      />
    </Dialog>
  );
}

export function UndoDialog({ ask, onClose, onDone, onAgain }) {
  const [picks, setPicks] = useState({});
  const [seen, setSeen] = useState({});
  const [sending, setSending] = useState(false); // 창은 다 되돌린 뒤에 닫힌다. 그동안 또 누르면 오류가 뜬다
  const pick = (items, value) => setPicks((old) => ({ ...old, ...Object.fromEntries(items.map((item) => [keyOf(item), value])) }));
  const read = useCallback((item) => setSeen((old) => ({ ...old, [keyOf(item)]: true })), []);
  const run = async () => { setSending(true); const body = requestOf(ask.scope, ask.items, picks); const done = await act(() => call('/undo', body)); onClose(); if (done) onDone(done, body.skip); };
  // 언제 풀리는지 화면은 모른다. 되풀이해 묻지 않고 누를 때만 서버에 다시 묻는다
  const again = async () => { setSending(true); await Promise.all([onAgain(), new Promise((resolve) => { setTimeout(resolve, AGAIN_MS); })]); setSending(false); };
  return <UndoBox ask={ask} picks={picks} seen={seen} sending={sending} onPick={pick} onRead={read} onRun={run} onAgain={again} onClose={onClose} />;
}
