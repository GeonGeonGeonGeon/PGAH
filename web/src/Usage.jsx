// 사용량 화면: 하루 또는 한 주에 쓴 금액(달러)을 막대 하나로 보인다. 묶고 더하는 일은 서버(/api/usage)가 하고 여기서는 그리기만 한다.
import { useEffect, useState } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl';
import { call } from './api.js';
import { date, priceOf, unknown } from './format.js';
import { isTouch } from './narrow.js';
import { Top } from './parts.jsx';
import { useHub } from './store.js';
import { useStored } from './stored.js';

const UNITS = { day: { name: '하루', now: '오늘', every: 5 }, week: { name: '주', now: '이번 주', every: 1 } }; // every: 날짜를 몇 칸마다 적을지
const REFRESH_MS = 30_000;

// 칸은 { start, cost: 달러, runs: 실행 수, unpriced: 금액을 모르는 실행 수 }. 금액을 모르는 실행은 cost 에 들어 있지 않다
const sum = (items) => items.reduce((all, item) => ({ cost: all.cost + item.cost, unpriced: all.unpriced + item.unpriced }), { cost: 0, unpriced: 0 });

const WEEKDAYS = '일월화수목금토';
const dayName = (at) => `${date(at)} (${WEEKDAYS[new Date(at).getDay()]})`;
const lastDay = (at) => { const day = new Date(at); return new Date(day.getFullYear(), day.getMonth(), day.getDate() + 6).getTime(); };
const short = (at) => { const day = new Date(at); return `${day.getMonth() + 1}/${day.getDate()}`; };
const nameOf = (unit, { start }, isLast) => `${isLast ? `${UNITS[unit].now} · ` : ''}${unit === 'day' ? dayName(start) : `${dayName(start)} ~ ${dayName(lastDay(start))}`}`;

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

// 하루 막대들이 속한 주. 앞에서 잘린 첫 주도 합계가 맞도록 막대를 더하지 않고 서버가 준 주 칸을 쓴다.
// 어느 주인지는 시작 시각의 앞뒤로만 가린다. 보는 기기의 시간대가 서버와 달라도 맞는다
function weeksOf(bars, weeks) {
  const found = [];
  for (const { start } of bars) {
    const week = weeks.findLast((item) => item.start <= start);
    if (!week) continue;
    if (found.at(-1)?.start === week.start) found.at(-1).days += 1;
    else found.push({ ...week, days: 1, isNow: week === weeks.at(-1), cut: week.start < start });
  }
  return found;
}

// 날짜 아래에 주마다 줄을 긋고 합계를 적는다. 하루보다 훨씬 큰 금액이라 같은 눈금에 그리면 하루 막대가 납작해진다.
// 양 끝의 주는 하루 너비뿐일 수 있어 한 줄 아래에 적는다
const Weeks = ({ weeks, on }) => (
  <div className="weeks" role="group" aria-label="주별 합계 금액">
    {weeks.map((week) => (
      <div key={week.start} role="img" className={['week', week.cut && 'cut', week.isNow && 'now', week === on && 'on'].filter(Boolean).join(' ')} style={{ flexGrow: week.days }}
        aria-label={[nameOf('week', week, week.isNow), week.isNow && '아직 끝나지 않은 주', `합계 ${priceOf(week)}`, unknown(week)].filter(Boolean).join(', ')}>
        <span>{week.isNow ? <>이번 주 <i>지금까지 </i></> : week.cut && `${short(week.start)}부터 `}{priceOf(week)}</span>
      </div>
    ))}
  </div>
);

// allWeeks: 주 단위의 칸들. 하루 단위일 때만 온다
function Chart({ unit, bars, allWeeks = [] }) {
  const [picked, setPicked] = useState(null); // 가리키는 막대의 시작 시각. 없으면 맨 끝(오늘·이번 주)
  const found = bars.findIndex((bar) => bar.start === picked);
  const at = found < 0 ? bars.length - 1 : found;
  const bar = bars[at];
  const ticks = ticksFor(Math.max(...bars.map((item) => item.cost)));
  const top = ticks.at(-1).value || 1;
  const weeks = weeksOf(bars, allWeeks);
  const week = weeks.findLast((item) => item.start <= bar.start);
  const { every } = UNITS[unit];
  const onKeyDown = (event) => {
    const next = { ArrowLeft: at - 1, ArrowRight: at + 1, Home: 0, End: bars.length - 1 }[event.key];
    if (next === undefined || event.altKey || event.ctrlKey) return;
    event.preventDefault();
    event.currentTarget.children[Math.max(0, Math.min(bars.length - 1, next))].focus();
  };
  // 마우스가 떠나면 초점이 있는 막대로, 없으면 맨 끝으로 돌아간다
  const leave = (event) => setPicked(event.currentTarget.contains(document.activeElement) ? Number(document.activeElement.dataset.start) : null);
  // 휴대폰에서는 막대가 가늘어 손가락을 대고 옆으로 밀어 고른다
  const slide = ({ touches: [finger] }) => { const under = document.elementFromPoint(finger.clientX, finger.clientY)?.closest('[data-start]'); if (under) setPicked(Number(under.dataset.start)); };
  return (
    <section className="box tokens-chart">
      <div className="picked">
        <h2>{nameOf(unit, bar, at === bars.length - 1)}</h2>
        <div><b>{priceOf(bar)}</b> <span className="quiet">{[`실행 ${bar.runs}번`, unknown(bar)].filter(Boolean).join(' · ')}</span></div>
        {week && <div className="of-week">{week.isNow ? '이번 주' : '이 주'} 합계 <b>{priceOf(week)}</b> <span className="quiet">{[`${short(week.start)} ~ ${short(lastDay(week.start))}`, week.isNow && '아직 끝나지 않은 주', unknown(week)].filter(Boolean).join(' · ')}</span></div>}
      </div>
      <div className={weeks.length ? 'plot with-weeks' : 'plot'}>
        {ticks.map(({ value, text }) => <div key={value} className="tick" style={{ bottom: `${value / top * 100}%` }} aria-hidden="true"><span>{text}</span></div>)}
        <div className="bars" role="group" aria-label={`${UNITS[unit].name} 단위 사용 금액. 왼쪽·오른쪽 화살표 키로 옮깁니다`} onKeyDown={onKeyDown} onMouseLeave={leave} onTouchMove={slide}>
          {bars.map((item, index) => {
            const isLast = index === bars.length - 1;
            return (
              <button key={item.start} type="button" data-start={item.start} className={index === at ? 'on' : undefined} tabIndex={index === at ? 0 : -1} onMouseEnter={() => setPicked(item.start)} onFocus={() => setPicked(item.start)}
                aria-label={[nameOf(unit, item, isLast), priceOf(item), `실행 ${item.runs}번`, unknown(item)].filter(Boolean).join(', ')}>
                {item.unpriced > 0 && <span className="unknown" aria-hidden="true">?</span>}
                {item.cost > 0 && <span className="bar" style={{ height: `${item.cost / top * 100}%` }} />}
                {(bars.length - 1 - index) % every === 0 && <span className="day" aria-hidden="true">{isLast ? UNITS[unit].now : short(item.start)}</span>}
              </button>
            );
          })}
        </div>
        {weeks.length > 0 && <Weeks weeks={weeks} on={week} />}
        {bars.every((item) => !item.runs && !item.cost && !item.unpriced) && <p className="none quiet">이 기간에는 쓴 기록이 없습니다. 허브에 일을 맡기면 여기에 막대가 생깁니다</p>}
      </div>
      <p className="small">{isTouch() ? '막대를 누르거나 손가락을 대고 옆으로 밀면' : '막대에 마우스를 올리거나, 막대를 고른 뒤 ← → 키를 누르면'} 위의 날짜와 금액이 바뀝니다.</p>
      {weeks.length > 0 && <p className="small">날짜 아래의 금액은 월요일부터 일요일까지 한 주의 합계입니다. 이번 주는 아직 끝나지 않아 더 늘 수 있습니다.{weeks[0].cut && ' 맨 앞 주에는 그래프보다 앞선 날에 쓴 금액도 들어 있습니다.'}</p>}
      {bars.some((item) => item.unpriced) && <p className="small">? 표시는 금액을 모르는 실행이 있다는 뜻입니다. Codex 처럼 금액을 알려 주지 않는 AI 도 있고, 그런 실행은 금액에 더하지 않았습니다.</p>}
</section>
  );
}

const Sum = ({ name, of }) => <section className="box"><h2>{name}</h2><b>{priceOf(of)}</b> <span className="quiet">{unknown(of)}</span></section>;

export function UsagePage() {
  const { online } = useHub();
  const [stored, setUnit] = useStored('usage-unit', 'day');
  const unit = stored in UNITS ? stored : 'day';
  const [read, setRead] = useState({}); // 단위 → 마지막으로 읽은 칸들. 오갈 때 깜빡이지 않게 둘 다 둔다
  const [error, setError] = useState(null);
  const [turn, setTurn] = useState(0);
  // 보고 있는 동안 새로 끝난 일이 더해지고, 자정이 지나면 칸도 넘어간다
  useEffect(() => {
    let gone = false;
    const load = async () => {
      try {
        // 하루 단위 그래프에는 주별 합계도 함께 보인다
        const [{ items }, weeks] = await Promise.all([call(`/usage?unit=${unit}`), unit === 'day' ? call('/usage?unit=week') : null]);
        // 화면만 새로 빌드되고 서버는 아직 앞의 것이면 금액이 오지 않는다
        if (items[0]?.cost === undefined) throw new Error('서버가 아직 금액을 보내지 않습니다. 왼쪽 아래의 서버 재시작을 눌러 주세요');
        if (!gone) { setRead((old) => ({ ...old, ...(weeks && { week: weeks.items }), [unit]: items })); setError(null); }
      } catch (failure) { if (!gone) setError(failure.message); }
    };
    load();
    const timer = setInterval(load, REFRESH_MS);
    return () => { gone = true; clearInterval(timer); };
  }, [unit, online, turn]);
  const items = read[unit];
  return (
    <main className="main">
      <Top title="사용량"><SegmentedControl label="막대 하나의 기간" size="sm" value={unit} onChange={setUnit}><SegmentedControlItem value="day" label="하루 단위" /><SegmentedControlItem value="week" label="주 단위" /></SegmentedControl></Top>
      <div className="body" data-scroll tabIndex={-1}>
        <div className="tokens">
          {error && <div className="box bad" role="alert">사용량을 읽지 못했습니다: {error}{items && <div className="quiet">아래는 앞서 읽은 내용입니다.</div>}<div className="acts"><Button size="sm" label="다시 읽기" onClick={() => setTurn(turn + 1)} /></div></div>}
          {!items && !error && <p className="quiet" role="status">사용량을 읽는 중</p>}
          {items?.length > 0 && <>
            <div className="sums"><Sum name={UNITS[unit].now} of={items.at(-1)} /><Sum name={`최근 ${items.length}${unit === 'day' ? '일' : '주'}`} of={sum(items)} /></div>
            <Chart key={unit} unit={unit} bars={items} allWeeks={unit === 'day' ? read.week : undefined} />
          </>}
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
