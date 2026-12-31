// 사용량 화면: 하루 또는 한 주에 쓴 금액(달러)을 막대 하나로 보이고, 프로젝트·역할로 나눠 보고, 앞선 기간으로 넘긴다. 한도와 금액 알림도 여기서 본다.
// 묶고 더하는 일은 서버(/api/usage)가 하고 여기서는 그리기만 한다.
import { useEffect, useRef, useState } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl';
import { TextInput } from '@astryxdesign/core/TextInput';
import { call } from './api.js';
import { PROVIDER, ROLES, chargeAt, date, dollars, madeOf, priceOf, shortPrice, span, spentOf, unknown, when } from './format.js';
import { isTouch } from './narrow.js';
import { Top, WINDOWS, useNow } from './parts.jsx';
import { act, useHub } from './store.js';
import { useStored } from './stored.js';

const UNITS = { day: { name: '하루', now: '오늘', count: '일', every: 5 }, week: { name: '주', now: '이번 주', count: '주', every: 1 } }; // every: 날짜를 몇 칸마다 적을지
const SPLITS = { project: '프로젝트', role: '역할' };
const REFRESH_MS = 30_000;
const RESTART = '허브를 재시작하면 쓸 수 있습니다.';

// 칸은 { start, runs: 실행 수, cost: AI 가 알려 준 달러, estimated: 추정한 달러, unpriced: 금액을 모르는 실행 수, crossed: 칸이 시작하기 전에 시작한 실행 수 }.
// estimated 와 crossed 는 0 이거나 앞 버전 서버면 오지 않는다. 금액을 모르는 실행은 어느 금액에도 들어 있지 않다
const COUNTS = ['runs', 'cost', 'estimated', 'unpriced', 'crossed'];
export const sum = (cells) => Object.fromEntries(COUNTS.map((key) => [key, cells.reduce((all, cell) => all + (cell[key] ?? 0), 0)]));
const isUsed = (cell) => Boolean(cell.runs || spentOf(cell) || cell.unpriced);

const WEEKDAYS = '일월화수목금토';
const yearOf = (at) => (new Date(at).getFullYear() === new Date().getFullYear() ? '' : `${new Date(at).getFullYear()}년 `); // 올해가 아니면 해도 적는다
const dayName = (at) => `${yearOf(at)}${date(at)} (${WEEKDAYS[new Date(at).getDay()]})`;
const lastDay = (at) => { const day = new Date(at); return new Date(day.getFullYear(), day.getMonth(), day.getDate() + 6).getTime(); };
const short = (at) => { const day = new Date(at); return `${day.getMonth() + 1}/${day.getDate()}`; };
const nameOf = (unit, { start }, isNow) => `${isNow ? `${UNITS[unit].now} · ` : ''}${unit === 'day' ? dayName(start) : `${dayName(start)} ~ ${dayName(lastDay(start))}`}`;
const rangeOf = (unit, items) => { const { start } = items.at(-1); return `${dayName(items[0].start)} ~ ${dayName(unit === 'day' ? start : lastDay(start))}`; };

// 눈금은 1·2·5 로 시작하는 금액으로 네 칸 안팎. 1센트보다 좁은 간격도 있어 소수 자리는 간격에 맞춘다
function ticksFor(max) {
  if (!max) return [{ value: 0, text: '$0' }];
  const rough = max / 4;
  const power = Math.floor(Math.log10(rough));
  const times = [1, 2, 5].find((value) => value * 10 ** power >= rough) ?? 10;
  const step = times * 10 ** power;
  const places = Math.max(0, times === 10 ? -power - 1 : -power);
  const digits = places && Math.max(2, places); // $0.5 가 아니라 $0.50
  return Array.from({ length: Math.ceil(max / step) + 1 }, (_, index) => ({ value: index * step, text: index ? `$${(index * step).toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits })}` : '$0' }));
}

// 하루 막대들이 속한 주. 양 끝에서 잘린 주도 합계가 맞도록 막대를 더하지 않고 서버가 준 주 칸을 쓴다. weeks 의 맨 끝은 늘 이번 주다.
// 어느 주인지는 시작 시각의 앞뒤로만 가린다. 보는 기기의 시간대가 서버와 달라도 맞는다. 하루가 25시간인 날도 있어 넉넉히 견준다
const OVER_A_DAY = 36 * 60 * 60_000;
export function weeksOf(bars, weeks) {
  const found = [];
  for (const { start } of bars) {
    const at = weeks.findLastIndex((item) => item.start <= start);
    if (at < 0) continue;
    const week = weeks[at];
    if (found.at(-1)?.start === week.start) found.at(-1).days += 1;
    else found.push({ ...week, days: 1, isNow: at === weeks.length - 1, cut: week.start < start, tail: weeks[at + 1]?.start - bars.at(-1).start > OVER_A_DAY });
  }
  return found;
}

// 첫 막대가 든 주까지 주 칸을 모은다. known 은 시작 시각 → 칸이고 다음에도 이어 쓴다. 지난주는 더 바뀌지 않으므로 없는 것만 읽고, latest(막 읽은 최근 주들)는 덮어쓴다.
// 앞의 주는 서버가 준 주의 시작 시각으로만 묻는다. 기기의 시간대로 월요일을 셈하면 서버와 어긋날 수 있다. 모자라면 undefined
export async function gatherWeeks(known, first, latest, ask) {
  const add = (cells) => { for (const cell of cells) known.set(cell.start, cell); };
  add(latest ?? []);
  while (Math.min(...known.keys()) > first) {
    const oldest = Math.min(...known.keys());
    add((await ask(oldest)).items);
    if (!(Math.min(...known.keys()) < oldest)) return undefined;
  }
  return [...known.values()].sort((a, b) => a.start - b.start);
}

// 휴대폰에서는 한 주의 칸이 좁아 '추정' 을 붙이면 옆 주와 겹친다. 큰 추정은 센트를 빼고 적고, 정확한 금액은 위의 고른 막대 자리에 보인다
const weekPrice = (week) => (week.estimated && spentOf(week) >= 100 ? `추정 $${Math.round(spentOf(week)).toLocaleString('en-US')}` : shortPrice(week));

// 날짜 아래에 주마다 줄을 긋고 합계를 적는다. 하루보다 훨씬 큰 금액이라 같은 눈금에 그리면 하루 막대가 납작해진다.
// 양 끝의 주는 하루 너비뿐일 수 있어 한 줄 아래에 적는다
const Weeks = ({ weeks, on }) => (
  <div className="weeks" role="group" aria-label="주별 합계 금액">
    {weeks.map((week) => (
      <div key={week.start} role="img" className={['week', week.cut && 'cut', (week.isNow || week.tail) && 'last', week === on && 'on'].filter(Boolean).join(' ')} style={{ flexGrow: week.days }}
        aria-label={[nameOf('week', week, week.isNow), week.isNow && '아직 끝나지 않은 주', `합계 ${priceOf(week)}`, unknown(week)].filter(Boolean).join(', ')}>
        <span>{week.isNow ? <>이번 주 <i>지금까지 </i></> : week.cut ? `${short(week.start)}부터 ` : week.tail && `${short(lastDay(week.start))}까지 `}{weekPrice(week)}</span>
      </div>
    ))}
  </div>
);

// allWeeks: 주 단위의 칸들. 하루 단위일 때만 온다. at: 고른 막대의 자리. isNow: 맨 끝 막대가 오늘·이번 주인지
export function Chart({ unit, bars, allWeeks = [], isNow, at, onPick }) {
  const bar = bars[at];
  const ticks = ticksFor(Math.max(...bars.map(spentOf)));
  const top = ticks.at(-1).value || 1;
  const weeks = weeksOf(bars, allWeeks);
  const week = weeks.findLast((item) => item.start <= bar.start);
  const all = sum(bars);
  const { every } = UNITS[unit];
  const crossedOver = unit === 'day' ? '자정을 넘겨' : '앞 주에서 이어져';
  const onKeyDown = (event) => {
    const next = { ArrowLeft: at - 1, ArrowRight: at + 1, Home: 0, End: bars.length - 1 }[event.key];
    if (next === undefined || event.altKey || event.ctrlKey) return;
    event.preventDefault();
    event.currentTarget.children[Math.max(0, Math.min(bars.length - 1, next))].focus();
  };
  // 마우스가 떠나면 초점이 있는 막대로, 없으면 맨 끝으로 돌아간다
  const leave = (event) => onPick(event.currentTarget.contains(document.activeElement) ? Number(document.activeElement.dataset.start) : null);
  // 휴대폰에서는 막대가 가늘어 손가락을 대고 옆으로 밀어 고른다
  const slide = ({ touches: [finger] }) => { const under = document.elementFromPoint(finger.clientX, finger.clientY)?.closest('[data-start]'); if (under) onPick(Number(under.dataset.start)); };
  return (
    <section className="box tokens-chart">
      <div className="picked">
        <h2>{nameOf(unit, bar, isNow && at === bars.length - 1)}</h2>
        <div><b>{priceOf(bar)}</b> <span className="quiet">{[`실행 ${bar.runs}번`, madeOf(bar), unknown(bar), bar.crossed && `${crossedOver} 끝난 실행 ${bar.crossed}번`].filter(Boolean).join(' · ')}</span></div>
        {week && <div className="of-week">{week.isNow ? '이번 주' : '이 주'} 합계 <b>{priceOf(week)}</b> <span className="quiet">{[`${short(week.start)} ~ ${short(lastDay(week.start))}`, week.isNow && '아직 끝나지 않은 주', unknown(week)].filter(Boolean).join(' · ')}</span></div>}
      </div>
      <div className={weeks.length ? 'plot with-weeks' : 'plot'}>
        {ticks.map(({ value, text }) => <div key={value} className="tick" style={{ bottom: `${value / top * 100}%` }} aria-hidden="true"><span>{text}</span></div>)}
        <div className="bars" role="group" aria-label={`${UNITS[unit].name} 단위 사용 금액. 왼쪽·오른쪽 화살표 키로 옮깁니다`} onKeyDown={onKeyDown} onMouseLeave={leave} onTouchMove={slide}>
          {bars.map((item, index) => {
            const isLast = isNow && index === bars.length - 1;
            return (
              <button key={item.start} type="button" data-start={item.start} className={index === at ? 'on' : undefined} tabIndex={index === at ? 0 : -1} onMouseEnter={() => onPick(item.start)} onFocus={() => onPick(item.start)}
                aria-label={[nameOf(unit, item, isLast), priceOf(item), `실행 ${item.runs}번`, unknown(item)].filter(Boolean).join(', ')}>
                {item.unpriced > 0 && <span className="unknown" aria-hidden="true">?</span>}
                {item.estimated > 0 && <span className="bar guess" style={{ height: `${item.estimated / top * 100}%` }} />}
                {item.cost > 0 && <span className="bar" style={{ height: `${item.cost / top * 100}%` }} />}
                {(bars.length - 1 - index) % every === 0 && <span className="day" aria-hidden="true">{isLast ? UNITS[unit].now : short(item.start)}</span>}
              </button>
            );
          })}
        </div>
        {weeks.length > 0 && <Weeks weeks={weeks} on={week} />}
        {!isUsed(all) && <p className="none quiet">이 기간에는 쓴 기록이 없습니다.{isNow && ' 허브에 일을 맡기면 여기에 막대가 생깁니다'}</p>}
      </div>
      <p className="small">{isTouch() ? '막대를 누르거나 손가락을 대고 옆으로 밀면' : '막대에 마우스를 올리거나, 막대를 고른 뒤 ← → 키를 누르면'} 위의 날짜와 금액이 바뀝니다.</p>
      {weeks.length > 0 && <p className="small">날짜 아래의 금액은 월요일부터 일요일까지 한 주의 합계입니다.{isNow && ' 이번 주는 아직 끝나지 않아 더 늘 수 있습니다.'}{weeks[0].cut && ' 맨 앞 주에는 그래프보다 앞선 날에 쓴 금액도 들어 있습니다.'}{weeks.at(-1).tail && ' 맨 뒤 주에는 그래프보다 뒤의 날에 쓴 금액도 들어 있습니다.'}</p>}
      {all.estimated > 0 && <p className="small"><span className="guess-key" aria-hidden="true" /> 빗금 막대와 '추정' 은 금액을 알려 주지 않는 AI(Codex)의 몫입니다. 쓴 토큰에 모델별 공식 단가를 곱해 계산해서 실제와 다를 수 있습니다.</p>}
      {all.unpriced > 0 && <p className="small">? 표시는 금액을 모르는 실행이 있다는 뜻입니다. AI가 금액을 알려 주지 않았고 추정한 금액도 없는 실행이며, 금액에 더하지 않았습니다.</p>}
      {all.crossed > 0 && <p className="small">{unit === 'day' ? '자정을 넘긴 일은 끝난 날에 모두 넣었습니다.' : '일요일 자정을 넘긴 일은 끝난 날이 든 주에 모두 넣었습니다.'} 이 기간에는 그런 실행이 {all.crossed}번 있습니다.</p>}
    </section>
  );
}

const groupName = (by, { key, name }) => (by === 'role' ? (ROLES.find((role) => role.id === key)?.name ?? (key === 'tidy' ? '기억 정리' : name)) : name) || String(key);
const Money = ({ of }) => <td><b>{priceOf(of)}</b><span className="small">{[of.runs > 0 && `실행 ${of.runs}번`, of.cost > 0 && of.estimated > 0 && `추정 ${dollars(of.estimated)}`, unknown(of)].filter(Boolean).join(' · ')}</span></td>;

// 보이는 기간 전체와 고른 막대 하나를 나란히 나눠 보인다. groups 의 cells 는 items 와 순서와 개수가 같다. 앞 버전 서버면 groups 가 없다
export function Split({ by, items, groups, at, period, barName, onBy }) {
  const rows = (groups ?? []).map((group) => ({ ...group, all: sum(group.cells), one: group.cells[at] })).filter((row) => isUsed(row.all)).sort((a, b) => spentOf(b.all) - spentOf(a.all) || b.all.unpriced - a.all.unpriced || b.all.runs - a.all.runs);
  return (
    <section className="box shares">
      <div className="shares-head"><h2>나누어 보기</h2><SegmentedControl label="나누는 기준" size="sm" value={by} onChange={onBy}>{Object.entries(SPLITS).map(([id, name]) => <SegmentedControlItem key={id} value={id} label={`${name}별`} />)}</SegmentedControl></div>
      {!groups ? <p className="quiet">{RESTART}</p> : !rows.length ? <p className="quiet">이 기간에는 쓴 기록이 없습니다.</p> : <>
        <table>
          <thead><tr><th scope="col">{SPLITS[by]}</th><th scope="col">{period}</th><th scope="col">{barName}</th></tr></thead>
          <tbody>{rows.map((row) => <tr key={row.key}><th scope="row">{groupName(by, row)}{row.removed && <span className="small"> 제거한 프로젝트</span>}</th><Money of={row.all} /><Money of={row.one} /></tr>)}</tbody>
          <tfoot><tr><th scope="row">합계</th><Money of={sum(items)} /><Money of={items[at]} /></tr></tfoot>
        </table>
        <p className="small">맨 오른쪽 칸은 위 그래프에서 고른 막대입니다. 막대를 누르면 그대로 머뭅니다.{by === 'role' && rows.some((row) => row.key === 'tidy') && ' 기억 정리는 담당의 기억을 다듬을 때 쓴 금액입니다.'}</p>
      </>}
    </section>
  );
}

const Sum = ({ name, of }) => <section className="box"><h2>{name}</h2><b>{priceOf(of)}</b> <span className="quiet">{[madeOf(of), unknown(of)].filter(Boolean).join(' · ')}</span></section>;

// 읽은 자료 하나를 그린다. view = { unit, before, by, items, older, groups, weeks }
export function Shown({ view, onBy }) {
  const { unit, before, by, items, groups, weeks } = view;
  const [picked, setPicked] = useState(null); // 가리키는 막대의 시작 시각. 없으면 맨 끝(오늘·이번 주)
  const isNow = !before;
  const found = items.findIndex((item) => item.start === picked);
  const at = found < 0 ? items.length - 1 : found;
  const recent = `최근 ${items.length}${UNITS[unit].count}`;
  return (
    <>
      <div className={isNow ? 'sums' : 'sums past'}>{isNow && <Sum name={UNITS[unit].now} of={items.at(-1)} />}<Sum name={isNow ? recent : rangeOf(unit, items)} of={sum(items)} /></div>
      <Chart unit={unit} bars={items} allWeeks={weeks} isNow={isNow} at={at} onPick={setPicked} />
      <Split by={by} items={items} groups={groups} at={at} period={isNow ? recent : '보이는 기간'} barName={nameOf(unit, items[at], isNow && at === items.length - 1)} onBy={onBy} />
    </>
  );
}

// ── 한도 ── 뜻은 맨 위 줄의 Usage(parts.jsx)와 같다. 읽은 때를 늘 적는 것만 다르다
function Limit({ name, of: item, now }) {
  if (!item) return <div className="row"><div className="grow">{name}<div className="what">아직 읽은 적이 없습니다</div></div></div>;
  // 충전 시각이 지났으면 그 전에 읽은 값은 더는 맞지 않는다
  const isOld = Boolean(item.resetsAt) && item.resetsAt <= now;
  const used = Math.round(item.used * 100);
  return (
    <div className="row">
      <div className="grow">
        {name} {isOld ? '충전됨' : <b className={item.used >= 1 ? 'tone-lim' : undefined}>{used}% 씀</b>}
        {!isOld && <span className="meter" aria-hidden="true"><i style={{ width: `${Math.min(100, used)}%` }} /></span>}
        <div className="what">{isOld ? `${chargeAt(item.resetsAt)}에 충전되었습니다. 그 뒤의 값은 아직 읽지 못했습니다` : item.resetsAt ? `${chargeAt(item.resetsAt)} 충전 · ${span(Math.max(60_000, item.resetsAt - now))} 뒤` : '충전 시각을 모릅니다'}</div>
        <div className="what">읽은 때 {when(item.at)}</div>
      </div>
    </div>
  );
}
const HOW_READ = { claude: 'Claude 의 한도는 Claude 가 일하는 동안에만 새로워집니다.', codex: 'Codex 의 한도는 허브가 켜져 있으면 이따금 다시 읽습니다.' };
export function Limits({ usage = [], now }) {
  const providers = [...new Set(['claude', 'codex', ...usage.map((item) => item.provider)])];
  return (
    <section className="box limits">
      <h2>한도</h2>
      <div className="limit-of">{providers.map((provider) => (
        <div key={provider}>
          <h3>{PROVIDER[provider] ?? provider}</h3>
          <div className="rows">{WINDOWS.map(([id, name]) => <Limit key={id} name={name} now={now} of={usage.find((item) => item.provider === provider && item.window === id)} />)}</div>
          {HOW_READ[provider] && <p className="small">{HOW_READ[provider]}</p>}
        </div>
      ))}</div>
    </section>
  );
}

// ── 금액 알림 ──
// 쓴 글을 달러로. 0보다 큰 수가 아니면 null
export function amountOf(text) {
  const plain = text.replace(/[$,\s]/g, '');
  const amount = /^(\d+\.?\d*|\.\d+)$/.test(plain) ? Number(plain) : 0;
  return amount > 0 && Number.isFinite(amount) ? amount : null;
}
// 이 주소가 아직 없는 허브면 null. call 은 응답 번호를 알려 주지 않아 여기서 읽는다
export async function readBudget() {
  const response = await fetch('/api/usage/budget').catch(() => { throw new Error('허브에 닿지 않습니다'); });
  if (response.status === 404) return null;
  const value = await response.json().catch(() => null);
  if (!response.ok || !value) throw new Error(value?.error ?? `요청이 실패했습니다(${response.status})`);
  return value;
}

const PERIODS = { day: ['하루', '오늘'], week: ['한 주', '이번 주'] };
function BudgetForm({ data, busy, onSave, onClose }) {
  const [unit, setUnit] = useState(data.unit in PERIODS ? data.unit : 'day');
  const [text, setText] = useState(data.amount ? String(data.amount) : '');
  const amount = amountOf(text);
  const save = () => { if (amount && !busy) onSave({ unit, amount }); };
  return (
    <div className="form">
      <SegmentedControl label="금액을 세는 기간" size="sm" value={unit} onChange={setUnit}>{Object.entries(PERIODS).map(([id, [name]]) => <SegmentedControlItem key={id} value={id} label={name} />)}</SegmentedControl>
      <TextInput label="알림을 받을 금액(달러)" placeholder="예: 10" inputMode="decimal" hasAutoFocus value={text} onChange={setText} onEnter={save} />
      {text.trim() && !amount && <p className="small tone-ask" role="status">0보다 큰 숫자로 적어 주세요.</p>}
      <div className="acts"><Button size="sm" variant="primary" label="이 금액으로 알림 받기" isDisabled={!amount} isLoading={busy} onClick={save} /><Button size="sm" variant="ghost" label="그만두기" onClick={onClose} /></div>
    </div>
  );
}

// data: 서버의 답. undefined 는 아직 읽지 못한 것, null 은 이 기능이 아직 없는 허브다. isMuted: 알림 설정이 모두 꺼져 있음
export function BudgetBox({ data, error = null, busy = false, isMuted = false, onSave }) {
  const [editing, setEditing] = useState(false);
  const isOn = Boolean(data?.amount);
  const [name, now] = PERIODS[data?.unit] ?? PERIODS.day;
  const spent = data?.spent ?? { cost: 0, unpriced: 0 };
  const isOver = isOn && spentOf(spent) > data.amount;
  const save = async (value) => { if (await onSave(value)) setEditing(false); };
  return (
    <section className={isOver ? 'box need budget' : 'box budget'}>
      <h2>금액 알림</h2>
      {data === null ? <p>{RESTART}</p> : !data ? !error && <p className="quiet" role="status">읽는 중</p> : <>
        <div className="row">
          <div className="grow">{isOn ? <>{name}에 <b>{dollars(data.amount)}</b> 를 넘으면 알립니다</> : '꺼져 있습니다'}</div>
          {!editing && <Button size="sm" label={isOn ? '바꾸기' : '금액 정하기'} aria-label={isOn ? '알림 금액 바꾸기' : undefined} onClick={() => setEditing(true)} />}
          {isOn && !editing && <Button size="sm" variant="ghost" label="끄기" aria-label="금액 알림 끄기" isLoading={busy} onClick={() => onSave({ unit: data.unit, amount: null })} />}
        </div>
        {isOn && <div className="so-far">
          <div>{now} 쓴 금액 <b>{priceOf(spent)}</b>{isOver && <span className="tone-ask"> · 정한 금액을 넘었습니다</span>}</div>
          <span className={isOver ? 'meter over' : 'meter'} aria-hidden="true"><i style={{ width: `${Math.min(100, spentOf(spent) / data.amount * 100)}%` }} /></span>
          {spent.unpriced > 0 && <div className="small">{unknown(spent)}은 들어 있지 않아 실제로는 더 썼을 수 있습니다.</div>}
        </div>}
        {editing && <BudgetForm data={data} busy={busy} onSave={save} onClose={() => setEditing(false)} />}
        {isOn && isMuted && <p className="small tone-ask">설정에서 알림이 모두 꺼져 있어 넘어도 알리지 못합니다.</p>}
      </>}
      {error && <p className="tone-fail" role="alert">금액 알림을 읽지 못했습니다: {error}</p>}
      <p className="small">정한 금액을 넘으면 기간마다 한 번 알립니다. 추정 금액도 더해서 봅니다. 넘어도 AI의 일은 멈추지 않습니다.</p>
    </section>
  );
}

function Budget() {
  const { state, online } = useHub();
  const [data, setData] = useState(undefined);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const turn = useRef(0); // 먼저 물은 것의 늦은 답이 새 값을 덮지 않게 한다
  const load = async () => {
    const mine = turn.current += 1;
    const [value, failure] = await readBudget().then((got) => [got, null], (caught) => [undefined, caught.message]);
    if (mine !== turn.current) return;
    if (!failure) setData(value);
    setError(failure);
  };
  useEffect(() => { load(); const timer = setInterval(load, REFRESH_MS); return () => { turn.current += 1; clearInterval(timer); }; }, [online, state?.overBudget]);
  const save = async (value) => {
    setBusy(true);
    const isDone = await act(() => call('/usage/budget', value));
    await load();
    setBusy(false);
    return isDone; // 켜고 끈 것은 상자에 바로 보인다. 카드로 알리면 하나만 보이는 휴대폰에서 '넘었습니다' 를 가린다
  };
  const notify = state?.settings.notify;
  return <BudgetBox data={data} error={error} busy={busy} isMuted={Boolean(notify) && !notify.card && !notify.browser && !notify.sound} onSave={save} />;
}

function LimitsNow() {
  const { state } = useHub();
  return <Limits usage={state?.usage} now={useNow()} />;
}

export function UsagePage() {
  const { online } = useHub();
  const [stored, setUnit] = useStored('usage-unit', 'day');
  const unit = Object.hasOwn(UNITS, stored) ? stored : 'day';
  const [split, setBy] = useStored('usage-split', 'project');
  const by = Object.hasOwn(SPLITS, split) ? split : 'project';
  const [trail, setTrail] = useState([]); // 앞선 기간으로 넘어온 자취. 넘길 때마다 그때의 첫 칸을 더한다. 비었으면 최근이다
  const before = trail.at(-1) ?? null;
  const [view, setView] = useState(null); // 마지막으로 읽은 것. 다른 기간을 읽는 동안에도 앞의 것을 보여 깜빡이지 않게 한다
  const weeks = useRef(new Map());
  const [error, setError] = useState(null);
  const [turn, setTurn] = useState(0);
  // 보고 있는 동안 새로 끝난 일이 더해지고, 자정이 지나면 칸도 넘어간다
  useEffect(() => {
    let gone = false;
    const ask = (of, from) => call(`/usage?${new URLSearchParams({ unit: of, ...(from && { before: from }), ...(of === unit && { split: by }) })}`);
    const load = async () => {
      try {
        // 하루 단위 그래프에는 주별 합계도 함께 보인다
        const isDay = unit === 'day';
        const [{ items, older = false, groups = null }, latest] = await Promise.all([ask(unit, before), isDay && (!before || !weeks.current.size) ? ask('week') : null]);
        // 화면만 새로 빌드되고 서버는 아직 앞의 것이면 금액이 오지 않는다
        if (items[0]?.cost === undefined) throw new Error('서버가 아직 금액을 보내지 않습니다. 왼쪽 아래의 서버 재시작을 눌러 주세요');
        const all = isDay ? await gatherWeeks(weeks.current, items[0].start, latest?.items, (from) => ask('week', from)) : undefined;
        if (!gone) { setView({ unit, before, by, items, older, groups, weeks: all }); setError(null); }
      } catch (failure) { if (!gone) setError(failure.message); }
    };
    load();
    const timer = setInterval(load, REFRESH_MS);
    return () => { gone = true; clearInterval(timer); };
  }, [unit, before, by, online, turn]);
  const isTurning = view && (view.unit !== unit || view.before !== before);
  const nav = view && (view.older || trail.length > 0) && (
    <div className="period" role="group" aria-label="보는 기간">
      <Button size="sm" label="‹ 앞선 기간" isDisabled={!view.older} onClick={() => { if (!isTurning) setTrail([...trail, view.items[0].start]); }} />
      <Button size="sm" label="다음 기간 ›" isDisabled={!trail.length} onClick={() => setTrail(trail.slice(0, -1))} />
      <Button size="sm" variant="ghost" label="최근으로" isDisabled={!trail.length} onClick={() => setTrail([])} />
      <span className="quiet" role="status">{isTurning && !error ? '읽는 중' : rangeOf(view.unit, view.items)}</span>
    </div>
  );
  return (
    <main className="main">
      <Top title="사용량"><SegmentedControl label="막대 하나의 기간" size="sm" value={unit} onChange={(next) => { setTrail([]); setUnit(next); }}><SegmentedControlItem value="day" label="하루 단위" /><SegmentedControlItem value="week" label="주 단위" /></SegmentedControl></Top>
      <div className="body" data-scroll tabIndex={-1}>
        <div className="tokens">
          {error && <div className="box bad" role="alert">사용량을 읽지 못했습니다: {error}{view && <div className="quiet">아래는 앞서 읽은 내용입니다.</div>}<div className="acts"><Button size="sm" label="다시 읽기" onClick={() => setTurn(turn + 1)} /></div></div>}
          {!view && !error && <p className="quiet" role="status">사용량을 읽는 중</p>}
          {nav}
          {view && <Shown key={`${view.unit}:${view.before}`} view={view} onBy={setBy} />}
          <LimitsNow />
          <Budget />
          <div className="quiet">
            <p>이 허브를 거쳐 쓴 것만 셉니다. Claude 나 Codex 를 허브 밖에서 따로 쓴 것은 들어 있지 않습니다.</p>
            <p>금액은 AI 회사의 사용량별 요금으로 계산한 값입니다. 월 구독으로 쓰고 있다면 실제로 청구되는 금액과 다릅니다.</p>
            <p>실제로 쓴 것보다 조금 적게 보일 수 있습니다. 도중에 멈춘 일은 빠지고, 하고 있는 일은 AI의 실행이 끝날 때 더해집니다.{unit === 'week' && ' 한 주는 월요일에 시작합니다.'}</p>
          </div>
        </div>
      </div>
    </main>
  );
}
