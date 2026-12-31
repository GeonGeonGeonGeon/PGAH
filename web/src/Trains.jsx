// 순환선(홈과 순환선 화면이 함께 쓴다): 프로젝트마다 고리 하나를 두고 담당을 기차로 보인다. 일하는 기차는 고리를 돌고, 멈춘 기차는 서서 까닭을 보인다.
// 레일과 기차는 캔버스에(trains/look.js), 이름과 하는 일은 진짜 단추로 그린다. 기차의 자리는 trains/yard.js 가 정한다.
import { useCallback, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { isTouch } from './narrow.js';
import { Since, Top } from './parts.jsx';
import { go, issuePath } from './route.js';
import { useHub, useTrains } from './store.js';
import { ICON, drawGround, drawTrains, themeNow, trainAt, unitsOf } from './trains/look.js';
import { makeLoop } from './trains/loop.js';
import { modelOf } from './trains/model.js';
import { clamp, columnsOf, planOf } from './trains/rail.js';
import { Yard } from './trains/yard.js';

const BETWEEN = 14;
const [LEAST, WIDEST] = [500, 860]; // 고리 하나의 폭. 이만큼은 돼야 선로를 두 줄로 놓는다
const MOVED = 10;
const LONG_MS = 450; // 길게 누른 것은 설명을 보려는 것이다(narrow.js 의 useHints)

const CALM = '(prefers-reduced-motion: reduce)';
const onCalm = (listener) => { const query = matchMedia(CALM); query.addEventListener('change', listener); return () => query.removeEventListener('change', listener); };
const useCalm = () => useSyncExternalStore(onCalm, () => matchMedia(CALM).matches);

const Sign = ({ st }) => <svg className="sign" viewBox="0 0 14 14" aria-hidden="true">{ICON[st].map(([d, w]) => <path key={d} d={d} {...(w ? { fill: 'none', stroke: 'currentColor', strokeWidth: w, strokeLinecap: 'round', strokeLinejoin: 'round' } : { fill: 'currentColor' })} />)}</svg>;
const Task = ({ task }) => <><Sign st={task.st} /><b>{task.label}</b><span>{task.detail}<Since at={task.since} /></span></>;

// ── 안내판의 한 자리 ── 이름을 누르면 지금 볼 만한 일의 대화로, 일을 누르면 그 일의 대화로 간다
function Row({ train, spot, going, isOpen }) {
  const { key, name, tasks, shown, more, need } = train;
  const rest = tasks.length ? '' : going ? '차고로 가는 중' : '쉬는 중';
  return (
    <div className={`train-row${need ? ` need st-${need}` : ''}`} data-key={key} style={{ left: spot.x - 5, top: spot.top + 3, width: spot.w + 8, height: spot.h - 5 }}>
      <div className="who"><button type="button" data-go={train.go ?? undefined} data-focus={`name:${key}`} aria-disabled={!train.go} tabIndex={train.go ? 0 : -1} title={train.go ? `${name}: 대화 열기` : name}>{name}</button>{rest && <span>{rest}</span>}</div>
      {(isOpen ? tasks : shown).map((task) => <button key={task.id} type="button" className={`task st-${task.st}`} data-go={task.issueId} data-focus={`task:${task.id}`} title={[`${task.label} · ${task.detail}`, task.goal, `#${task.issueId} ${task.issue}`, `배정 #${task.id}`].filter(Boolean).join('\n')}><Task task={task} /></button>)}
      {more > 0 && <button type="button" className="task more" data-open={key} data-focus={`more:${key}`} aria-expanded={isOpen}>{isOpen ? '접기' : `일 ${more}개 더 보기`}</button>}
    </div>
  );
}

function YardView({ item: { yard, plan, place, kept }, going, open }) {
  const keep = (name) => (element) => { kept[name] = element; };
  return (
    <section ref={keep('box')} className={`yard${plan.w < LEAST ? ' slim' : ''}`} data-yard={yard.id} aria-label={`${yard.name}의 기차`} style={{ left: place.x, top: place.y, width: plan.w, height: plan.h }}>
      <canvas ref={keep('under')} aria-hidden="true" />
      <header>
        <div><h2 title={yard.name}>{yard.name}</h2><span>담당 {yard.crew}명</span></div>
        <ul aria-label="상태마다 기차 수">{yard.tally.map(({ st, count, word, hint }) => <li key={st} className={`st-${st}`} title={hint}><Sign st={st} /><span className="hidden-word">{word}</span> {count}</li>)}</ul>
      </header>
      {yard.trains.map((train, i) => <Row key={train.key} train={train} spot={plan.rows[i]} going={going.split('\n').includes(train.key)} isOpen={open.has(train.key)} />)}
      <canvas ref={keep('over')} aria-hidden="true" />
    </section>
  );
}

// 가리킨 기차의 설명. 무엇을 가리키는지만 기억하고 글은 늘 지금 자료에서 가져온다
function Tip({ ref, model }) {
  const [at, setAt] = useState(null);
  useImperativeHandle(ref, () => ({ show: setAt }), []);
  const train = at && model?.trains.get(at.key);
  if (!train) return null;
  const isLow = at.y > innerHeight * 0.6;
  return (
    <div className="train-tip" style={{ left: clamp(at.x + 14, 6, Math.max(6, innerWidth - 316)), ...(isLow ? { bottom: innerHeight - at.y + 12 } : { top: at.y + 18 }) }}>
      <b>{train.name}</b> <span>{train.project}</span>
      {train.tasks.map((task) => <div key={task.id} className={`st-${task.st}`}><div className="task"><Task task={task} /></div><span>#{task.issueId} · 배정 #{task.id}{task.goal && task.goal !== task.detail && ` · ${task.goal}`}</span></div>)}
      {!train.tasks.length && <div><span>맡은 일이 없어 쉬고 있습니다</span></div>}
    </div>
  );
}

// 프로젝트마다 고리의 폭과 자리, 안내판의 자리를 정한다. 한 번 정한 자리는 화면을 연 동안 기억해 옆 프로젝트가 바뀌어도 옮기지 않는다
function layOut(yards, width, cells, open) {
  const cols = clamp(Math.floor((width + BETWEEN) / (LEAST + BETWEEN)), 1, Math.min(4, yards.length));
  const each = Math.floor((width - BETWEEN * (cols - 1)) / cols);
  const w = Math.min(each, WIDEST);
  const { longest } = columnsOf(w);
  const pitch = isTouch() ? 26 : 16;
  const items = yards.map((yard) => {
    if (!cells.has(yard.id)) cells.set(yard.id, { yard: new Yard(), sides: new Map() });
    const kept = cells.get(yard.id);
    const rows = yard.trains.map((train) => ({ key: train.key, work: train.work, idle: !train.tasks.length, lines: Math.max(1, (open.has(train.key) ? train.tasks : train.shown).length + (train.more ? 1 : 0)), ...unitsOf(train, longest) }));
    return { yard, rows, plan: planOf(rows, w, pitch, kept.sides), kept };
  });
  const tops = new Array(cols).fill(0);
  for (const { kept, plan } of items) if (kept.cols === cols) tops[kept.col] += plan.h + BETWEEN;
  for (const { kept, plan } of items) if (kept.cols !== cols) { kept.cols = cols; kept.col = tops.indexOf(Math.min(...tops)); tops[kept.col] += plan.h + BETWEEN; }
  const ends = new Array(cols).fill(0);
  for (const item of items) { const { col } = item.kept; item.place = { x: col * (each + BETWEEN) + (each - w) / 2, y: ends[col] }; ends[col] += item.plan.h + BETWEEN; }
  return { items, h: Math.max(...ends) - BETWEEN };
}

// 고리 하나를 그린다. 움직이는 것이 보이면 true
function paint(cell, trains, clock, hot) {
  const { yard, box, under, over, color } = cell; const { ground } = yard;
  if (!ground) return false;
  const { top, bottom } = box.getBoundingClientRect();
  if (bottom < -40 || top > innerHeight + 40) return false;
  const scale = Math.min(2, devicePixelRatio || 1); const look = [ground, themeNow(), color, scale];
  const [w, h] = [Math.ceil(ground.plan.w * scale), Math.ceil(Math.max(ground.plan.h, yard.target.h) * scale)];
  const start = (canvas) => {
    if (canvas.width !== w || canvas.height !== h) { Object.assign(canvas, { width: w, height: h }); Object.assign(canvas.style, { width: `${w / scale}px`, height: `${h / scale}px` }); }
    const c = canvas.getContext('2d'); c.setTransform(scale, 0, 0, scale, 0, 0); c.clearRect(0, 0, w, h); return c;
  };
  if (look.some((item, i) => cell.look?.[i] !== item)) { drawGround(start(under), ground, color); cell.look = look; }
  return drawTrains(start(over), yard, trains, clock, hot);
}

function Board({ model, isStill, isHome }) {
  const [width, setWidth] = useState(0);
  const [fonts, setFonts] = useState(0);
  const [open, setOpen] = useState(() => new Set());
  const [going, setGoing] = useState('');
  const [cells] = useState(() => new Map()); // 프로젝트 → 움직임과 캔버스
  const stage = useRef(null);
  const tip = useRef(null);
  const live = useRef({}); // 화면을 다시 그리지 않고 움직임과 누르기가 보는 지금 값
  const plan = useMemo(() => (width ? layOut(model.yards, width, cells, open) : null), [model, width, cells, open, fonts]);

  // 새 자료를 움직임에 넘긴다
  useLayoutEffect(() => {
    const { loop, eye } = Object.assign(live.current, { model, isStill });
    if (!plan) return;
    loop.catchUp();
    for (const id of cells.keys()) if (!model.yards.some((yard) => yard.id === id)) cells.delete(id);
    for (const { yard, rows, plan: shape, kept } of plan.items) {
      kept.color = yard.color;
      kept.yard.sync(rows, shape, isStill);
      eye.observe(kept.box);
    }
    loop.poke();
  }, [plan, model, isStill, cells]);

  // 마우스 밑의 기차나 안내판
  const under = useCallback((x, y, margin) => {
    const target = document.elementFromPoint(x, y); const box = target?.closest('[data-yard]');
    if (!box) return null;
    const { left, top } = box.getBoundingClientRect();
    const hit = trainAt(cells.get(Number(box.dataset.yard)).yard, x - left, y - top, target.closest('button') ? 0 : margin);
    const key = target.closest('[data-key]')?.dataset.key;
    return hit || (key ? { key, isRow: true } : null);
  }, [cells]);
  const look = useCallback(() => {
    if (!stage.current) return; // 대화로 넘어가는 중이다
    const now = live.current; const hot = now.mouse ? under(now.mouse.x, now.mouse.y, 3) : null;
    const isSame = hot?.key === now.hot?.key && hot?.isRow === now.hot?.isRow; const isTrain = hot && !hot.isRow;
    now.hot = hot;
    stage.current.style.cursor = isTrain && now.model.trains.get(hot.key)?.go ? 'pointer' : '';
    if (!isSame || (isTrain && now.hasMoved)) tip.current?.show(isTrain ? { key: hot.key, ...now.mouse } : null);
    now.hasMoved = false;
    if (!isSame) now.loop?.poke();
  }, [under]);

  // 달리기와 지켜보기. 쉬는 동안 보이는 것이 달라질 수 있으면(스크롤, 창의 크기, 위의 것이 줄어 고리가 보이게 됨, 테마) 깨운다. 화면을 닫으면 함께 멈춘다
  useLayoutEffect(() => {
    const now = live.current; const off = new AbortController(); const { signal } = off; let clock = 0;
    const loop = makeLoop({
      step: (seconds) => { clock += seconds; for (const { yard } of cells.values()) yard.step(seconds); },
      paint: () => [...cells.values()].map((cell) => paint(cell, now.model.trains, now.isStill ? 1.2 : clock, now.hot)).some(Boolean),
      look() { look(); setGoing([...cells.values()].flatMap(({ yard }) => yard.list.filter((train) => train.idle && train.mode !== 'home').map((train) => train.key)).join('\n')); },
    });
    const eye = new IntersectionObserver(loop.poke); const theme = new MutationObserver(loop.poke); const size = new ResizeObserver(([entry]) => setWidth(Math.floor(entry.contentRect.width)));
    theme.observe(document.documentElement, { attributeFilter: ['data-theme'] });
    size.observe(stage.current);
    Object.assign(now, { loop, eye });
    addEventListener('scroll', loop.poke, { capture: true, signal });
    addEventListener('resize', loop.poke, { signal });
    document.addEventListener('visibilitychange', () => { if (document.hidden) loop.leave(); }, { signal });
    document.fonts.addEventListener('loadingdone', () => { setFonts((count) => count + 1); }, { signal });
    return () => { now.loop = null; loop.stop(); for (const watch of [eye, theme, size]) watch.disconnect(); off.abort(); };
  }, [cells, look]);

  // ── 누르기 ── 누르는 사이 기차가 지나가고 단추의 자리가 바뀔 수 있어, 누른 순간의 것을 기억했다가 떼면 연다
  const toggle = (key) => setOpen((old) => { const next = new Set(old); if (!next.delete(key)) next.add(key); return next; });
  const runOf = (element) => { const button = element.closest('[data-go], [data-open]'); if (!button) return null; const { go: issue, open: key } = button.dataset; return key ? () => toggle(key) : () => go(issuePath(issue)); };
  const onPointerDown = (event) => {
    if (event.button !== 0 || !event.isPrimary) return;
    const { clientX: x, clientY: y, timeStamp, target } = event; const isTouched = event.pointerType === 'touch';
    const hit = under(x, y, isTouched ? 10 : 3); const issue = hit && !hit.isRow ? hit.task?.issueId ?? live.current.model.trains.get(hit.key)?.go : null;
    live.current.press = { x, y, until: isTouched ? timeStamp + LONG_MS : Infinity, run: issue ? () => go(issuePath(issue)) : runOf(target) };
  };
  const release = () => { const { press } = live.current; live.current.press = null; press?.run?.(); };
  // 바로 옮기면 뒤따르는 click 이 새 화면의 단추를 누를 수 있어 click 에서 연다. 누르는 사이 단추가 없어지면 click 이 오지 않으므로 잠시 뒤에 연다
  const onPointerUp = (event) => {
    const { press } = live.current;
    if (press && Math.hypot(event.clientX - press.x, event.clientY - press.y) <= MOVED && event.timeStamp <= press.until) setTimeout(release, 80); else live.current.press = null;
  };
  const onClick = (event) => { if (event.detail) release(); else runOf(event.target)?.(); }; // detail 이 0 이면 키보드로 누른 것
  const onPointerMove = (event) => { if (event.pointerType !== 'mouse') return; Object.assign(live.current, { mouse: { x: event.clientX, y: event.clientY }, hasMoved: true }); look(); };
  const onPointerLeave = () => { live.current.mouse = null; look(); };

  // ── 키보드 초점 ── 초점이 있던 단추가 없어지면 옆의 것으로 옮긴다
  const focused = useRef(null); // { id, key: 안내판의 단추면 그 기차, index: 몇 번째 단추인지 }
  const focusables = () => [...stage.current.parentElement.querySelectorAll('[data-focus]')];
  const onFocus = ({ target }) => { const id = target.dataset.focus; focused.current = id ? { id, key: target.closest('[data-key]')?.dataset.key, index: focusables().indexOf(target) } : null; };
  const onBlur = (event) => { if (event.relatedTarget) focused.current = null; };
  useLayoutEffect(() => {
    const was = focused.current; if (!was) return;
    const all = focusables(); const find = (id) => all.findIndex((element) => element.dataset.focus === id);
    const same = find(was.id);
    if (same >= 0) { was.index = same; return; }
    if (document.activeElement && document.activeElement !== document.body) return;
    const chips = all.filter((element) => !element.closest('[data-key]')); // '내가 볼 기차' 의 단추. 모두 안내판보다 앞에 있다
    const next = was.key ? all[find(`name:${was.key}`)] : chips[was.index] ?? chips.at(-1);
    (next ?? stage.current.closest('.body')).focus({ preventScroll: true });
  }, [model, open]);

  const { needs, yards } = model;
  return (
    <div className="trains" onPointerDown={onPointerDown} onPointerUp={onPointerUp} onPointerMove={onPointerMove} onPointerLeave={onPointerLeave} onClick={onClick} onFocus={onFocus} onBlur={onBlur}>
      {/* 홈에는 바로 위의 '내가 답할 것' 에 같은 일이 모두 있다 */}
      {!isHome && <div className="train-needs" role="group" aria-label="내가 볼 기차">
        {needs.length > 0 ? <b>내가 볼 기차 {needs.length}</b> : <span className="quiet">{yards.length ? '지금 내가 볼 기차가 없습니다' : ''}</span>}
        <div>{needs.map((task) => <button key={task.id} type="button" className={`st-${task.st}`} data-go={task.issueId} data-focus={`chip:${task.id}`} title={`${task.label} · ${task.detail}\n#${task.issueId} ${task.issue}`}><Sign st={task.st} /><b>{task.label}</b><span>{task.project} · {task.name}</span></button>)}</div>
      </div>}
      <div ref={stage} className={`yards${isStill ? ' still' : ''}`} style={{ height: plan && yards.length ? plan.h : 0 }}>
        {plan?.items.map((item) => <YardView key={item.yard.id} item={item} going={going} open={open} />)}
      </div>
      <Tip ref={tip} model={model} />
    </div>
  );
}

// 화면의 틀을 뺀 순환선. isHome: 홈의 요청칸 아래에 놓인 것
export function Loops({ isHome = false }) {
  const { state } = useHub();
  const { trains, error, reload } = useTrains();
  const isStill = useCalm();
  const model = useMemo(() => (trains ? modelOf(state.projects, state.agents, trains) : null), [trains, state.projects, state.agents]);
  return (
    <>
      {error && <div className="box bad" role="alert">기차를 읽지 못했습니다: {error}{model && <div className="quiet">아래는 앞서 읽은 내용입니다.</div>}<div className="acts"><Button size="sm" label="다시 읽기" onClick={reload} /></div></div>}
      {!model && !error && <p className="quiet" role="status">기차를 부르는 중</p>}
      {model && !model.yards.length && (isHome ? <p className="quiet">지금은 일이 없습니다. 위에서 일을 맡기면 맡은 담당이 여기에서 기차로 돕니다.</p> : <div className="box"><h2>지금은 일이 없습니다</h2><p className="quiet">홈에서 일을 맡기면 그 프로젝트의 순환선이 생기고, 맡은 담당이 기차로 돕니다.</p></div>)}
      {model && <Board model={model} isStill={isStill} isHome={isHome} />}
      {model?.resting.length > 0 && <div className="train-rest"><b>일이 없는 프로젝트 {model.resting.length}</b><ul tabIndex={0} aria-label="일이 없는 프로젝트">{model.resting.map((project) => <li key={project.id}><i style={{ background: project.color }} />{project.name} <span>담당 {project.crew}명</span></li>)}</ul></div>}
    </>
  );
}

export function Trains() {
  return (
    <main className="main">
      <Top title="순환선" />
      <div className="body at-trains-body" data-scroll tabIndex={-1}><Loops /></div>
    </main>
  );
}
