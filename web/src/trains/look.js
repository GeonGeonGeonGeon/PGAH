// 순환선의 그림. 레일과 기차는 캔버스에 그리고, 글은 Trains.jsx 가 단추로 적는다.
import { OFF, lerp, mod } from './rail.js';

const TAU = Math.PI * 2;
const wave = (t, every, shift = 0) => Math.sin((t / every + shift) * TAU);
const mix = (a, b, k) => { const [x, y] = [a, b].map((hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16))); return `#${x.map((v, i) => Math.round(lerp(v, y[i], k)).toString(16).padStart(2, '0')).join('')}`; };

// ── 상태 모양과 색 ── [길, 선 굵기(0 이면 채움)]. 글에 쓰는 색은 trains.css 에 있다
export const ICON = {
  work: [['M2.2 7a4.8 4.8 0 109.6 0 4.8 4.8 0 10-9.6 0Z', 0]], turn: [['M3 1.5h8L7 7l4 5.500H3L7 7Z', 0]], ask: [['M7 1L13 7 7 13 1 7Z', 0]], verify: [['M2 6a4 4 0 108 0 4 4 0 10-8 0Z', 2], ['M9 9l4 4', 2.2]],
  done: [['M1.8 7.4l3.600 3.7 6.800-8', 2.6]], fail: [['M2 2h10v10H2Z', 0]], lim: [['M8 .8L2.8 8H6.5L5.6 13.200 11.200 5.800H7.300Z', 0]], cancel: [['M3 3l8 8M11 3l-8 8', 2.2]], idle: [['M3 7a4 4 0 108 0 4 4 0 10-8 0Z', 1.6]], kids: [['M2.2 7h.01M7 7h.01M11.8 7h.01', 3.4]],
};
const CAR = { work: '#3f86f0', turn: '#7b838d', ask: '#f5b800', verify: '#9a5fe0', done: '#3f9f35', fail: '#e0403f', lim: '#1f9c8c', cancel: '#5c6167', idle: '#7b838d', kids: '#5d7896' };
const PAL = {
  dark: { grass: '#22382f', grass2: '#2a4438', panel: '#262b2a', line: '#ffffff1c', bed: '#141b18', tie: '#74664f', rail: '#aab4b8', sub: '#bdc3c4', house: '#7b6a70', lit: '#ffdf80', shed: '#1c2120', spot: '#ffffff', beam: 0.34 },
  light: { grass: '#cfe8bd', grass2: '#dcf0cc', panel: '#fbfdf8', line: '#0000001a', bed: '#a39d90', tie: '#e9dfcf', rail: '#6d757b', sub: '#4a4f50', house: '#fff3e2', lit: '#8fb8cf', shed: '#ffffff', spot: '#111111', beam: 0 },
};
export const themeNow = () => (document.documentElement.dataset.theme === 'light' ? 'light' : 'dark');
const pal = () => PAL[themeNow()];

const paths = {}; // Path2D 는 화면이 있어야 만들 수 있어 처음 그릴 때 만든다
function drawIcon(c, st, x, y, size, color) {
  paths[st] ??= ICON[st].map(([d, w]) => [new Path2D(d), w]);
  c.save(); c.translate(x - size / 2, y - size / 2); c.scale(size / 14, size / 14); c.fillStyle = color; c.strokeStyle = color; c.lineCap = 'round'; c.lineJoin = 'round';
  for (const [path, w] of paths[st]) if (w) { c.lineWidth = w; c.stroke(path); } else c.fill(path);
  c.restore();
}

// ── 이름칸의 글 ──
let family = null;
let ruler = null;
const widths = new Map();
const font = (px, bold = 400) => { family ??= getComputedStyle(document.body).fontFamily; return `${bold} ${px}px ${family}`; };
// 글꼴이 늦게 오면 글의 폭이 달라진다
export const forgetWidths = () => widths.clear();
function widthOf(text) {
  ruler ??= document.createElement('canvas').getContext('2d');
  if (!widths.has(text)) { ruler.font = font(11.5, 700); widths.set(text, ruler.measureText(text).width); }
  return widths.get(text);
}
function fit(text, max) {
  if (widthOf(text) <= max) return text;
  const letters = [...text];
  while (letters.length > 1 && widthOf(`${letters.join('')}…`) > max) letters.pop();
  return `${letters.join('')}…`;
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

// ── 그림 도구 ──
const round = (c, x, y, w, h, r) => { c.beginPath(); c.roundRect(x, y, w, h, r); };
const dot = (c, x, y, r, color) => { c.fillStyle = color; c.beginPath(); c.arc(x, y, r, 0, TAU); c.fill(); };
const shape = (c, points, color) => { c.fillStyle = color; c.beginPath(); points.forEach(([x, y], i) => (i ? c.lineTo(x, y) : c.moveTo(x, y))); c.closePath(); c.fill(); };
const write = (c, text, x, y, f, color) => { c.font = f; c.fillStyle = color; c.textAlign = 'center'; c.textBaseline = 'middle'; c.fillText(text, x, y); };
const cloudy = (c, x, y, t) => { for (let i = 0; i < 4; i += 1) { const k = mod(t / 1.8 + i / 4, 1); c.globalAlpha = 0.5 * (1 - k) * Math.min(1, k * 6); dot(c, x + Math.sin(k * 5 + i * 2) * 7 * k, y - k * 20, 3 * (0.6 + k * 1.7), '#6b7078'); } c.globalAlpha = 1; };
function halo(c, x, y, st, t, isStill, r, grow) {
  const k = isStill ? 0.35 : mod(t / 1.5, 1);
  c.globalAlpha = isStill ? 0.8 : 1 - k; c.strokeStyle = CAR[st]; c.lineWidth = 2.5; c.beginPath(); c.arc(x, y, r + k * grow, 0, TAU); c.stroke(); c.globalAlpha = 1;
}
function rails(c, trace, k = 1) {
  const p = pal(); const ties = [2.2 * k, 4.6 * k];
  c.lineCap = 'butt'; c.lineJoin = 'round'; trace(); c.strokeStyle = p.bed; c.lineWidth = 15 * k; c.stroke();
  c.strokeStyle = p.tie; c.lineWidth = 11 * k; c.setLineDash(ties); c.stroke(); c.setLineDash([]);
  c.strokeStyle = p.rail; c.lineWidth = 7.4 * k; c.stroke(); c.strokeStyle = p.bed; c.lineWidth = 5 * k; c.stroke(); c.strokeStyle = p.tie; c.setLineDash(ties); c.stroke(); c.setLineDash([]);
}

// ── 바탕 ── 잔디, 역, 안내판, 레일. 모양이 바뀔 때만 다시 그린다
export function drawGround(c, ground, color) {
  const p = pal(); const { plan: { w, h, deep, rows }, ring, spurs, box: [x0, y0, x1, y1] } = ground;
  round(c, 0, 0, w, h, 16); c.fillStyle = p.grass; c.fill();
  c.save(); c.clip(); c.fillStyle = p.grass2; c.beginPath(); c.ellipse(w * 0.8, 10, w * 0.34, 40, 0, 0, TAU); c.fill(); c.restore();
  c.fillStyle = p.house; c.fillRect(16, 18, 34, 25); shape(c, [[11, 19], [33, 6], [55, 19]], color); c.fillStyle = p.lit; c.fillRect(21, 25, 7, 7); c.fillRect(38, 25, 7, 7); c.fillStyle = '#8a6242'; c.fillRect(30, 30, 6, 13);
  round(c, x0 + 11, y0 + 11, x1 - x0 - 22, y1 - y0 - 22, 18); c.fillStyle = p.panel; c.fill(); c.strokeStyle = p.line; c.lineWidth = 1;
  const first = Math.min(...rows.map((row) => row.top));
  for (const row of rows) if (row.top > first + 1) { c.beginPath(); c.moveTo(row.x, row.top + 0.5); c.lineTo(row.x + row.w, row.top + 0.5); c.stroke(); }
  rails(c, () => ring.line(c, OFF), 0.72);
  for (const { into, out, end, s, y } of spurs.values()) { rails(c, () => into.line(c), 0.72); rails(c, () => out.line(c), 0.72); c.fillStyle = '#c0453c'; c.fillRect(s > 0 ? x0 + deep : end - 3, y - 6, 3, 12); }
  rails(c, () => ring.line(c));
}

// ── 멈춰 선 까닭을 보이는 소품 ── (x, y) 는 바닥 가운데, 높이는 약 26
function prop(c, st, [x, y], t, isStill) {
  c.save(); c.translate(x, y); c.scale(0.78, 0.78);
  const w = (every, shift = 0) => (isStill ? 0 : wave(t, every, shift)); const on = isStill || mod(t, 1) < 0.6;
  if (st === 'turn') { c.fillStyle = '#8b95a0'; c.fillRect(-1.2, -12, 2.4, 13); round(c, -5, -27, 10, 17, 4); c.fillStyle = '#20262c'; c.fill(); if (on) { c.globalAlpha = 0.3; dot(c, 0, -22.5, 8, '#ff4d4d'); c.globalAlpha = 1; } dot(c, 0, -22.5, 3.3, on ? '#ff4d4d' : '#6b2a2a'); dot(c, 0, -14.8, 3.3, '#28502d'); }
  if (st === 'ask') { // 승강장에서 손을 흔드는 사람과 물음표
    c.fillStyle = '#d9a86a'; round(c, -9, -3, 18, 4, 1.5); c.fill(); c.strokeStyle = '#f7cfa6'; c.lineWidth = 2.4; c.lineCap = 'round'; c.beginPath(); c.moveTo(-3, -9); c.lineTo(-8 + w(0.7) * 1.5, -17); c.stroke(); round(c, -6, -12, 7, 10, 3); c.fillStyle = '#5f7bd8'; c.fill(); dot(c, -2.5, -15, 3.8, '#f7cfa6');
    const up = -19 - Math.abs(w(1.1)) * 3; dot(c, 6, up, 7.5, '#ffce2f'); write(c, '?', 6, up + 0.8, font(12, 800), '#3a2a00'); }
  if (st === 'kids') { // 결과를 기다리는 말풍선
    round(c, -11, -23, 22, 14, 6); c.fillStyle = '#dbe6f2'; c.fill(); shape(c, [[-4, -10], [3, -10], [-3, -3]], '#dbe6f2'); for (let i = 0; i < 3; i += 1) dot(c, -5.500 + i * 5.500, -16 - Math.max(0, w(1.5, -i * 0.15)) * 2, 1.9, '#4a6484'); }
  if (st === 'verify') { const dx = w(2) * 5; c.strokeStyle = '#9a5fe0'; c.lineWidth = 3.4; c.lineCap = 'round'; c.beginPath(); c.moveTo(dx + 4.5, -9.5); c.lineTo(dx + 9.5, -3); c.stroke(); dot(c, dx, -15, 7, '#cda0ff66'); c.lineWidth = 2.6; c.beginPath(); c.arc(dx, -15, 7, 0, TAU); c.stroke(); }
  if (st === 'done') { c.strokeStyle = '#b58b3a'; c.lineWidth = 2; c.beginPath(); c.moveTo(-7, 0); c.lineTo(-7, -25); c.stroke(); const a = w(1.2) * 1.6; c.fillStyle = '#3f9f35'; c.beginPath(); c.moveTo(-6, -25); c.quadraticCurveTo(0, -27 + a, 5, -24.5); c.quadraticCurveTo(9, -23 - a, 12, -25); c.lineTo(12, -13); c.quadraticCurveTo(7, -11 - a, 3, -13); c.quadraticCurveTo(-2, -15 + a, -6, -13); c.fill(); drawIcon(c, 'done', 3, -18.8, 8, '#fff'); }
  if (st === 'fail') { c.globalAlpha = on ? 1 : 0.45; c.lineJoin = 'round'; c.fillStyle = '#e0403f'; c.strokeStyle = '#e0403f'; c.lineWidth = 3; c.beginPath(); c.moveTo(0, -23); c.lineTo(11, -4); c.lineTo(-11, -4); c.closePath(); c.fill(); c.stroke(); write(c, '!', 0, -10, font(14, 800), '#fff'); c.globalAlpha = 1; }
  if (st === 'lim') { round(c, -7, -23, 14, 23, 3); c.fillStyle = '#1f9c8c'; c.fill(); round(c, -4.5, -20.5, 9, 6, 1.5); c.fillStyle = '#0d4640'; c.fill(); c.globalAlpha = 0.55 + 0.45 * Math.abs(w(1.6)); drawIcon(c, 'lim', 0, -8, 11, '#fff27a'); c.globalAlpha = 1; c.strokeStyle = '#1f9c8c'; c.lineWidth = 2; c.beginPath(); c.moveTo(7, -14); c.quadraticCurveTo(13, -14, 11, -4); c.stroke(); }
  if (st === 'cancel') { c.fillStyle = '#7d858d'; c.fillRect(-8, -9, 2.5, 10); c.fillRect(5.5, -9, 2.5, 10); round(c, -11, -18, 22, 10, 2); c.fillStyle = '#c9ced3'; c.fill(); drawIcon(c, 'cancel', 0, -13, 9, '#4a5056'); }
  if (st === 'idle') { for (let i = 0; i < 2; i += 1) { const k = isStill ? 0.35 + i * 0.4 : mod(t / 3 + i / 2, 1); c.globalAlpha = Math.sin(k * Math.PI) * 0.8; write(c, 'z', -4 + k * 11, -5 - k * 14, font(9 + k * 4, 700), pal().sub); } c.globalAlpha = 1; }
  c.restore();
}

// ── 기차 ── 위에서 본 모습. info: { color, main, need, work }
const H = 16;
function drawTrain(c, units, { color, isBroken, isGrey, isLit, flip }, t, isStill) {
  const p = pal(); const lead = flip ? units.at(-1) : units[0];
  if (p.beam && isLit) { c.save(); c.translate(lead.x, lead.y); c.rotate(lead.a); const g = c.createLinearGradient(4, 0, 46, 0); g.addColorStop(0, `rgba(255,240,176,${p.beam})`); g.addColorStop(1, 'rgba(255,240,176,0)'); shape(c, [[4, -3], [46, -13], [46, 13], [4, 3]], g); c.restore(); }
  units.forEach(({ unit, x, y, a }, i) => {
    c.save(); c.translate(x, y);
    if (isBroken) { c.translate(isStill ? 0 : wave(t, 0.13) * 0.5, i % 2 ? 2.5 : -1.5); c.rotate(a + (i % 2 ? -1 : 1) * 0.13); } else c.rotate(a);
    const l = unit.len; round(c, -l / 2 + 1, -H / 2 + 2.5, l, H, 4); c.fillStyle = '#0000003a'; c.fill();
    if (unit.kind === 'nose') {
      const isFront = Boolean(unit.tail) === flip; const dir = isFront ? 1 : -1;
      c.beginPath(); c.moveTo(-dir * l / 2, -H / 2); c.lineTo(dir * l * 0.05, -H / 2); c.quadraticCurveTo(dir * l / 2, -H / 2, dir * l / 2, 0); c.quadraticCurveTo(dir * l / 2, H / 2, dir * l * 0.05, H / 2); c.lineTo(-dir * l / 2, H / 2); c.closePath(); c.fillStyle = mix(color, '#000000', 0.28); c.fill();
      c.fillStyle = '#d6efff'; c.fillRect(dir > 0 ? -l * 0.12 : -l * 0.08, -H * 0.28, l * 0.2, H * 0.56); const lamp = isLit ? (isFront ? '#fff6c4' : '#ff5a4d') : '#8a8f96'; dot(c, dir * l * 0.3, -H * 0.26, 1.4, lamp); dot(c, dir * l * 0.3, H * 0.26, 1.4, lamp);
    } else {
      const isName = unit.kind === 'name'; round(c, -l / 2, -H / 2, l, H, 3.5); c.fillStyle = isName ? (isGrey ? '#6d737a' : color) : CAR[unit.st]; c.fill(); c.strokeStyle = '#ffffff'; c.lineWidth = 1.3; c.stroke();
      if (Math.cos(a) < -0.01) c.rotate(Math.PI); // 글이 뒤집히지 않게
      if (isName) write(c, unit.text, 0, 0.8, font(11.5, 700), '#fff'); else if (unit.more) write(c, unit.more, 0, 0.8, font(8.5, 800), '#fff'); else drawIcon(c, unit.st, 0, 0, 9, unit.st === 'ask' ? '#3a2a00' : '#fff');
    }
    c.restore();
  });
}
// 달리는 기차에 봐야 할 일이 섞여 있으면 그 칸을 크게 띄운다
function pin(c, units, st, t, isStill) {
  const at = units.find(({ unit }) => unit.task?.need && unit.st === st); if (!at) return;
  const color = st === 'work' ? CAR.fail : CAR[st]; halo(c, at.x, at.y, st === 'work' ? 'fail' : st, t, isStill, 9, 15); dot(c, at.x, at.y, 9.5, '#fff'); dot(c, at.x, at.y, 8.2, color);
  if (st === 'done') drawIcon(c, 'done', at.x, at.y, 10, '#fff'); else write(c, st === 'ask' ? '?' : '!', at.x, at.y + 0.8, font(12.5, 800), st === 'ask' ? '#3a2a00' : '#fff');
}
function spot(c, units) {
  const xs = units.map((unit) => unit.x); const ys = units.map((unit) => unit.y); const [l, r, a, b] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  c.strokeStyle = pal().spot; c.lineWidth = 2; c.setLineDash([5, 4]); round(c, l - 14, a - 14, r - l + 28, b - a + 28, 12); c.stroke(); c.setLineDash([]);
}

// hot: { key, isRow }. 안내판을 가리켰을 때만 다른 기차를 흐리게 해 찾기 쉽게 한다. 지나가는 기차를 가리켰을 때 흐리게 하면 화면이 깜빡인다
export function drawTrains(c, yard, infos, t, hot) {
  const { isStill } = yard;
  for (const ramp of yard.ramps()) rails(c, () => { c.beginPath(); ramp.forEach(([x, y], i) => (i ? c.lineTo(x, y) : c.moveTo(x, y))); }, 0.72);
  const list = [...yard.trains.values()].filter((train) => infos.has(train.key));
  for (const train of list) {
    const info = infos.get(train.key); const isStanding = yard.isStanding(train); const isReady = info.work && !isStill; const st = info.main; const alpha = hot?.isRow && hot.key !== train.key ? 0.25 : 1;
    train.now = train.units.map((unit) => yard.place(train, unit)); c.globalAlpha = alpha;
    if (st === 'idle' && train.mode === 'home') { const { end, s, y } = yard.ground.spurs.get(train.key); round(c, s > 0 ? end - train.len - 13 : end + 1, y - 12, train.len + 12, 24, 4); c.fillStyle = mix(info.color, pal().shed, 0.72); c.fill(); }
    // globalAlpha 는 save 로 이어지므로 기차 한 대를 통째로 흐리게 할 수 있다
    drawTrain(c, train.now, { color: info.color, flip: train.flip, isBroken: isStanding && !isReady && st === 'fail', isGrey: isStanding && st === 'cancel', isLit: !isStanding || info.work }, t, isStill);
    if (isStanding && !isReady && st !== 'work') { const at = yard.propAt(train); prop(c, st, at, t, isStill); if (alpha === 1) { if (st === 'fail') cloudy(c, train.now[1].x, train.now[1].y - 4, isStill ? 0.8 : t); if (['ask', 'fail'].includes(st) && info.need) halo(c, at[0], at[1] - 9, st, t, isStill, 8, 7); } }
    c.globalAlpha = 1;
  }
  for (const train of list) { const info = infos.get(train.key); if (info.need && (!yard.isStanding(train) || info.main === 'work' || (info.work && !isStill))) pin(c, train.now, info.need, t, isStill); if (hot?.key === train.key) spot(c, train.now); }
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
