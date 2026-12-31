// 순환선의 그림. 레일과 기차는 캔버스에 그리고, 글은 Trains.jsx 가 단추로 적는다.
import { OFF, lerp, mod } from './rail.js';

const TAU = Math.PI * 2;
const wave = (t, every, shift = 0) => Math.sin((t / every + shift) * TAU);
const mix = (a, b, k) => { const [x, y] = [a, b].map((hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16))); return `#${x.map((v, i) => Math.round(lerp(v, y[i], k)).toString(16).padStart(2, '0')).join('')}`; };

// ── 상태 모양과 색 ── [길, 선 굵기(0 이면 채움)]. 글에 쓰는 색은 trains.css 에 있다
export const ICON = {
  work: [['M2.2 7a4.8 4.8 0 109.6 0 4.8 4.8 0 10-9.6 0Z', 0]], turn: [['M3 1.5h8L7 7l4 5.500H3L7 7Z', 0]], ask: [['M7 1L13 7 7 13 1 7Z', 0]], verify: [['M2 6a4 4 0 108 0 4 4 0 10-8 0Z', 2], ['M9 9l4 4', 2.2]],
  done: [['M1.8 7.4l3.600 3.7 6.800-8', 2.6]], fail: [['M2 2h10v10H2Z', 0]], lim: [['M8 .8L2.8 8H6.5L5.6 13.200 11.200 5.800H7.300Z', 0]], cancel: [['M3 3l8 8M11 3l-8 8', 2.2]], kids: [['M2.2 7h.01M7 7h.01M11.8 7h.01', 3.4]],
};
const CAR = { work: '#3f86f0', turn: '#7b838d', ask: '#f5b800', verify: '#9a5fe0', done: '#3f9f35', fail: '#e0403f', lim: '#1f9c8c', cancel: '#5c6167', kids: '#5d7896' };
const PAL = {
  dark: { grass: '#22382f', grass2: '#2a4438', panel: '#262b2a', line: '#ffffff1c', bed: '#141b18', tie: '#74664f', rail: '#aab4b8', sub: '#bdc3c4', house: '#7b6a70', lit: '#ffdf80', shed: '#1c2120', spot: '#ffffff', beam: 0.34 },
  light: { grass: '#cfe8bd', grass2: '#dcf0cc', panel: '#fbfdf8', line: '#0000001a', bed: '#a39d90', tie: '#e9dfcf', rail: '#6d757b', sub: '#4a4f50', house: '#fff3e2', lit: '#8fb8cf', shed: '#ffffff', spot: '#111111', beam: 0 },
};
export const themeNow = () => (document.documentElement.dataset.theme === 'light' ? 'light' : 'dark');
const pal = () => PAL[themeNow()];

// ── 이름칸의 글 ──
let family = null;
let ruler = null;
const font = (px, bold) => { family ??= getComputedStyle(document.body).fontFamily; return `${bold} ${px}px ${family}`; };
const widthOf = (text) => { ruler ??= document.createElement('canvas').getContext('2d'); ruler.font = font(11.5, 700); return ruler.measureText(text).width; };
function fit(text, max) {
  const letters = [...text]; let short = text;
  while (letters.length > 1 && widthOf(short) > max) { letters.pop(); short = `${letters.join('')}…`; }
  return short;
}

const [NOSE, CARRIAGE, JOINT] = [9, 14, 1.5];
const LONGEST_NAME = 62; // 더 길면 모퉁이를 돌 때 옆 선로에 닿는다
// 기차 한 대의 칸들: 운전석, 이름칸, 일마다 한 칸, 운전석. 이름은 선로에 들어갈 만큼만 적는다. 온전한 이름은 안내판에 있다
export function unitsOf(train, longest) {
  const cars = train.shown.map((task) => ({ id: `task${task.id}`, kind: 'car', len: CARRIAGE, st: task.st, task }));
  if (train.more) cars.push({ id: 'more', kind: 'car', len: CARRIAGE, st: 'cancel', more: `+${train.more}` });
  const room = longest - NOSE * 2 - 10 - JOINT * 2 - cars.length * (CARRIAGE + JOINT);
  const text = fit(train.name, Math.min(LONGEST_NAME, room));
  const units = [{ id: 'front', kind: 'nose', len: NOSE }, { id: 'name', kind: 'name', len: Math.ceil(widthOf(text)) + 10, text }, ...cars, { id: 'back', kind: 'nose', len: NOSE, tail: true }];
  let at = 0;
  for (const unit of units) { unit.mid = at + unit.len / 2; at += unit.len + JOINT; }
  return { units, len: at - JOINT };
}

// ── 그림 도구 ── 색은 c 바로 뒤에 준다
const fill = (c, color) => { c.fillStyle = color; c.fill(); };
const stroke = (c, color, width) => { c.strokeStyle = color; c.lineWidth = width; c.stroke(); };
const trace = (c, points) => { c.beginPath(); points.forEach(([x, y], i) => (i ? c.lineTo(x, y) : c.moveTo(x, y))); };
const circle = (c, x, y, r) => { c.beginPath(); c.arc(x, y, r, 0, TAU); };
const dot = (c, color, x, y, r) => { circle(c, x, y, r); fill(c, color); };
const shape = (c, color, points) => { trace(c, points); c.closePath(); fill(c, color); };
const bar = (c, color, ...box) => { c.fillStyle = color; c.fillRect(...box); };
const block = (c, color, ...box) => { c.beginPath(); c.roundRect(...box); fill(c, color); }; // x, y, w, h, 모퉁이
const write = (c, color, text, x, y, px, bold = 800) => { c.font = font(px, bold); c.fillStyle = color; c.textAlign = 'center'; c.textBaseline = 'middle'; c.fillText(text, x, y); };
const paths = {}; // Path2D 는 화면이 있어야 만들 수 있어 처음 그릴 때 만든다
function drawIcon(c, color, st, x, y, size) {
  paths[st] ??= ICON[st].map(([d, w]) => [new Path2D(d), w]);
  c.save(); c.translate(x - size / 2, y - size / 2); c.scale(size / 14, size / 14); c.fillStyle = color; c.strokeStyle = color; c.lineCap = 'round'; c.lineJoin = 'round';
  for (const [path, w] of paths[st]) if (w) { c.lineWidth = w; c.stroke(path); } else c.fill(path);
  c.restore();
}
const smoke = (c, x, y, t) => { for (let i = 0; i < 4; i += 1) { const k = mod(t / 1.8 + i / 4, 1); c.globalAlpha = 0.5 * (1 - k) * Math.min(1, k * 6); dot(c, '#6b7078', x + Math.sin(k * 5 + i * 2) * 7 * k, y - k * 20, 3 * (0.6 + k * 1.7)); } c.globalAlpha = 1; };
function halo(c, st, x, y, t, isStill, r, grow) {
  const k = isStill ? 0.35 : mod(t / 1.5, 1);
  c.globalAlpha = isStill ? 0.8 : 1 - k; circle(c, x, y, r + k * grow); stroke(c, CAR[st], 2.5); c.globalAlpha = 1;
}
// draw 가 놓은 길에 자갈, 침목, 레일을 겹쳐 칠한다
function rails(c, draw, k = 0.72) {
  const p = pal(); const tie = (width) => { c.setLineDash([2.2 * k, 4.6 * k]); stroke(c, p.tie, width * k); c.setLineDash([]); };
  c.lineCap = 'butt'; c.lineJoin = 'round'; draw();
  stroke(c, p.bed, 15 * k); tie(11); stroke(c, p.rail, 7.4 * k); stroke(c, p.bed, 5 * k); tie(5);
}

// ── 바탕 ── 잔디, 역, 안내판, 레일. 모양이 바뀔 때만 다시 그린다
export function drawGround(c, ground, color) {
  const p = pal(); const { plan: { w, h, deep, rows }, ring, spurs, box: [x0, y0, x1, y1] } = ground;
  block(c, p.grass, 0, 0, w, h, 16);
  c.save(); c.clip(); c.beginPath(); c.ellipse(w * 0.8, 10, w * 0.34, 40, 0, 0, TAU); fill(c, p.grass2); c.restore();
  bar(c, p.house, 16, 18, 34, 25); shape(c, color, [[11, 19], [33, 6], [55, 19]]); bar(c, p.lit, 21, 25, 7, 7); bar(c, p.lit, 38, 25, 7, 7); bar(c, '#8a6242', 30, 30, 6, 13);
  block(c, p.panel, x0 + 11, y0 + 11, x1 - x0 - 22, y1 - y0 - 22, 18);
  const first = Math.min(...rows.map((row) => row.top));
  for (const { x, top, w: long } of rows) if (top > first + 1) { trace(c, [[x, top + 0.5], [x + long, top + 0.5]]); stroke(c, p.line, 1); }
  rails(c, () => ring.line(c, OFF));
  for (const { into, out, end, s, y } of spurs.values()) { rails(c, () => into.line(c)); rails(c, () => out.line(c)); bar(c, '#c0453c', s > 0 ? x0 + deep : end - 3, y - 6, 3, 12); }
  rails(c, () => ring.line(c), 1);
}

// ── 멈춰 선 까닭을 보이는 소품 ── (0, 0) 은 바닥 가운데, 높이는 약 26. w: 흔들림, on: 깜빡임
const PROPS = {
  turn(c, w, on) { bar(c, '#8b95a0', -1.2, -12, 2.4, 13); block(c, '#20262c', -5, -27, 10, 17, 4); if (on) { c.globalAlpha = 0.3; dot(c, '#ff4d4d', 0, -22.5, 8); c.globalAlpha = 1; } dot(c, on ? '#ff4d4d' : '#6b2a2a', 0, -22.5, 3.3); dot(c, '#28502d', 0, -14.8, 3.3); },
  ask(c, w) { // 승강장에서 손을 흔드는 사람과 물음표
    block(c, '#d9a86a', -9, -3, 18, 4, 1.5); c.lineCap = 'round'; trace(c, [[-3, -9], [-8 + w(0.7) * 1.5, -17]]); stroke(c, '#f7cfa6', 2.4); block(c, '#5f7bd8', -6, -12, 7, 10, 3); dot(c, '#f7cfa6', -2.5, -15, 3.8);
    const up = -19 - Math.abs(w(1.1)) * 3; dot(c, '#ffce2f', 6, up, 7.5); write(c, '#3a2a00', '?', 6, up + 0.8, 12);
  },
  kids(c, w) { block(c, '#dbe6f2', -11, -23, 22, 14, 6); shape(c, '#dbe6f2', [[-4, -10], [3, -10], [-3, -3]]); for (let i = 0; i < 3; i += 1) dot(c, '#4a6484', -5.5 + i * 5.5, -16 - Math.max(0, w(1.5, -i * 0.15)) * 2, 1.9); },
  verify(c, w) { const dx = w(2) * 5; c.lineCap = 'round'; trace(c, [[dx + 4.5, -9.5], [dx + 9.5, -3]]); stroke(c, '#9a5fe0', 3.4); circle(c, dx, -15, 7); fill(c, '#cda0ff66'); stroke(c, '#9a5fe0', 2.6); },
  done(c, w) {
    const a = w(1.2) * 1.6; trace(c, [[-7, 0], [-7, -25]]); stroke(c, '#b58b3a', 2);
    c.beginPath(); c.moveTo(-6, -25); c.quadraticCurveTo(0, -27 + a, 5, -24.5); c.quadraticCurveTo(9, -23 - a, 12, -25); c.lineTo(12, -13); c.quadraticCurveTo(7, -11 - a, 3, -13); c.quadraticCurveTo(-2, -15 + a, -6, -13); fill(c, '#3f9f35'); drawIcon(c, '#fff', 'done', 3, -18.8, 8);
  },
  fail(c, w, on) { c.globalAlpha = on ? 1 : 0.45; c.lineJoin = 'round'; shape(c, '#e0403f', [[0, -23], [11, -4], [-11, -4]]); stroke(c, '#e0403f', 3); write(c, '#fff', '!', 0, -10, 14); c.globalAlpha = 1; },
  lim(c, w) { block(c, '#1f9c8c', -7, -23, 14, 23, 3); block(c, '#0d4640', -4.5, -20.5, 9, 6, 1.5); c.globalAlpha = 0.55 + 0.45 * Math.abs(w(1.6)); drawIcon(c, '#fff27a', 'lim', 0, -8, 11); c.globalAlpha = 1; c.beginPath(); c.moveTo(7, -14); c.quadraticCurveTo(13, -14, 11, -4); stroke(c, '#1f9c8c', 2); },
  cancel(c) { bar(c, '#7d858d', -8, -9, 2.5, 10); bar(c, '#7d858d', 5.5, -9, 2.5, 10); block(c, '#c9ced3', -11, -18, 22, 10, 2); drawIcon(c, '#4a5056', 'cancel', 0, -13, 9); },
  idle(c, w, on, t, isStill) { for (let i = 0; i < 2; i += 1) { const k = isStill ? 0.35 + i * 0.4 : mod(t / 3 + i / 2, 1); c.globalAlpha = Math.sin(k * Math.PI) * 0.8; write(c, pal().sub, 'z', -4 + k * 11, -5 - k * 14, 9 + k * 4, 700); } c.globalAlpha = 1; },
};

// ── 기차 ── 위에서 본 모습
const H = 16;
function drawTrain(c, units, { color, isBroken, isGrey, isLit, flip }, t, isStill) {
  const p = pal(); const lead = flip ? units.at(-1) : units[0];
  if (p.beam && isLit) { c.save(); c.translate(lead.x, lead.y); c.rotate(lead.a); const g = c.createLinearGradient(4, 0, 46, 0); g.addColorStop(0, `rgba(255,240,176,${p.beam})`); g.addColorStop(1, 'rgba(255,240,176,0)'); shape(c, g, [[4, -3], [46, -13], [46, 13], [4, 3]]); c.restore(); }
  units.forEach(({ unit, x, y, a }, i) => {
    c.save(); c.translate(x, y);
    if (isBroken) { c.translate(isStill ? 0 : wave(t, 0.13) * 0.5, i % 2 ? 2.5 : -1.5); c.rotate(a + (i % 2 ? -1 : 1) * 0.13); } else c.rotate(a);
    const l = unit.len; block(c, '#0000003a', -l / 2 + 1, -H / 2 + 2.5, l, H, 4);
    if (unit.kind === 'nose') {
      const isFront = Boolean(unit.tail) === flip; const dir = isFront ? 1 : -1; const lamp = isLit ? (isFront ? '#fff6c4' : '#ff5a4d') : '#8a8f96';
      c.beginPath(); c.moveTo(-dir * l / 2, -H / 2); c.lineTo(dir * l * 0.05, -H / 2); c.quadraticCurveTo(dir * l / 2, -H / 2, dir * l / 2, 0); c.quadraticCurveTo(dir * l / 2, H / 2, dir * l * 0.05, H / 2); c.lineTo(-dir * l / 2, H / 2); c.closePath(); fill(c, mix(color, '#000000', 0.28));
      bar(c, '#d6efff', dir > 0 ? -l * 0.12 : -l * 0.08, -H * 0.28, l * 0.2, H * 0.56); dot(c, lamp, dir * l * 0.3, -H * 0.26, 1.4); dot(c, lamp, dir * l * 0.3, H * 0.26, 1.4);
    } else {
      const isName = unit.kind === 'name'; block(c, isName ? (isGrey ? '#6d737a' : color) : CAR[unit.st], -l / 2, -H / 2, l, H, 3.5); stroke(c, '#ffffff', 1.3);
      if (Math.cos(a) < -0.01) c.rotate(Math.PI); // 글이 뒤집히지 않게
      if (isName) write(c, '#fff', unit.text, 0, 0.8, 11.5, 700); else if (unit.more) write(c, '#fff', unit.more, 0, 0.8, 8.5); else drawIcon(c, unit.st === 'ask' ? '#3a2a00' : '#fff', unit.st, 0, 0, 9);
    }
    c.restore();
  });
}
// 달리는 기차에 봐야 할 일이 섞여 있으면 그 칸을 크게 띄운다. 헛도는 일은 도는 중이어도 실패의 색이다
function pin(c, units, st, t, isStill) {
  const at = units.find(({ unit }) => unit.task?.need && unit.st === st); if (!at) return;
  const { x, y } = at; const tint = st === 'work' ? 'fail' : st; halo(c, tint, x, y, t, isStill, 9, 15); dot(c, '#fff', x, y, 9.5); dot(c, CAR[tint], x, y, 8.2);
  if (st === 'done') drawIcon(c, '#fff', 'done', x, y, 10); else if (st === 'ask') write(c, '#3a2a00', '?', x, y + 0.8, 12.5); else write(c, '#fff', '!', x, y + 0.8, 12.5);
}
function spot(c, units) {
  const [xs, ys] = [units.map((unit) => unit.x), units.map((unit) => unit.y)]; const [l, a] = [Math.min(...xs), Math.min(...ys)];
  c.beginPath(); c.roundRect(l - 14, a - 14, Math.max(...xs) - l + 28, Math.max(...ys) - a + 28, 12); c.setLineDash([5, 4]); stroke(c, pal().spot, 2); c.setLineDash([]);
}

// 기차를 모두 그리고, 움직이는 것이 있으면 true. infos: 이름표 → 기차(model.js)
// hot: { key, isRow }. 안내판을 가리켰을 때만 다른 기차를 흐리게 해 찾기 쉽게 한다. 지나가는 기차를 가리켰을 때 흐리게 하면 화면이 깜빡인다
export function drawTrains(c, yard, infos, t, hot) {
  const { isStill } = yard;
  for (const ramp of yard.ramps()) rails(c, () => trace(c, ramp));
  const list = yard.list.filter((train) => infos.has(train.key));
  for (const train of list) {
    const info = infos.get(train.key); const { main: st, color, need } = info; const isStanding = yard.isStanding(train); const isIdle = isStanding && !(info.work && !isStill); const isDim = hot?.isRow && hot.key !== train.key;
    train.now = train.units.map((unit) => yard.place(train, unit)); c.globalAlpha = isDim ? 0.25 : 1;
    if (st === 'idle' && train.mode === 'home') { const { end, s, y } = yard.spurOf(train); block(c, mix(color, pal().shed, 0.72), s > 0 ? end - train.len - 13 : end + 1, y - 12, train.len + 12, 24, 4); }
    // globalAlpha 는 save 로 이어지므로 기차 한 대를 통째로 흐리게 할 수 있다
    drawTrain(c, train.now, { color, flip: train.flip, isBroken: isIdle && st === 'fail', isGrey: isStanding && st === 'cancel', isLit: !isStanding || info.work }, t, isStill);
    if (isIdle && st !== 'work') {
      const [x, y] = yard.propAt(train); c.save(); c.translate(x, y); c.scale(0.78, 0.78);
      PROPS[st](c, (every, shift = 0) => (isStill ? 0 : wave(t, every, shift)), isStill || mod(t, 1) < 0.6, t, isStill); c.restore();
      if (!isDim && st === 'fail') smoke(c, train.now[1].x, train.now[1].y - 4, isStill ? 0.8 : t);
      if (!isDim && ['ask', 'fail'].includes(st) && need) halo(c, st, x, y - 9, t, isStill, 8, 7);
    }
    c.globalAlpha = 1;
  }
  for (const train of list) { const { need, main, work } = infos.get(train.key); if (need && (!yard.isStanding(train) || main === 'work' || (work && !isStill))) pin(c, train.now, need, t, isStill); if (hot?.key === train.key) spot(c, train.now); }
  return yard.isBusy || (!isStill && list.some((train) => infos.get(train.key).main !== 'cancel')); // 멈춘 까닭의 소품은 취소만 빼고 모두 움직인다
}

// 이 자리의 기차와 칸. margin 만큼 넉넉히 본다
export function trainAt(yard, x, y, margin) {
  let best = null;
  for (const train of yard.trains.values()) for (const place of train.now ?? []) {
    const [dx, dy] = [x - place.x, y - place.y]; const [cos, sin] = [Math.cos(place.a), Math.sin(place.a)];
    const far = Math.max(Math.abs(dx * cos + dy * sin) - place.unit.len / 2, Math.abs(dy * cos - dx * sin) - H / 2);
    if (far <= margin && (!best || far < best.far)) best = { key: train.key, task: place.unit.task ?? null, far };
  }
  return best;
}
