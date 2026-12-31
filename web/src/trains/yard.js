// 한 프로젝트의 기차들을 움직인다. 그리지 않고 자리만 계산한다.
// 머리만 앞으로 가고 칸은 머리가 지나온 자취(trail)를 그대로 따라간다. 그래서 어느 선로로 갈아타도 칸이 다른 자리로 튀지 않는다.
// 달리다 멈출 기차는 자기 선로가 멀면 고리 바깥 대피선으로 바로 빠져 선다. 고리를 한참 더 돌지 않는다.
// 대피선에 빈자리가 조각나 있으면 먼저 선 기차들이 앞으로 조금씩 당겨 자리를 내준다. 고리는 모든 기차와 SPACE 를 담을 만큼 길어(rail.js 의 planOf) 당기면 늘 자리가 난다.
import { OFF, between, clamp, groundOf, lerp, mod } from './rail.js';

const SPEED = 62;
const PULL = 95;
const GAP = 9; // 기차 사이의 가장 가까운 거리
const ROLL = (SPEED * SPEED) / (2 * PULL); // 멈추거나 제 빠르기가 될 때까지 가는 거리
const RAMP = 34; // 고리와 대피선을 잇는 길의 길이
const FRONT = 28; // 대피선에 선 기차의 앞자리. 다시 나가는 길과 소품이 들어간다. SPACE 보다 작아야 모두 설 수 있다
const AWAY = 44; // 떠나는 기차의 앞자리. 긴 칸은 돌아 나갈 때 옆으로 더 나온다
const ENTER = RAMP + 8; // 고리를 떠나는 자리에서 다 섰을 때의 꼬리까지. 꼬리가 고리를 비운 다음에 멈춘다
const NOSE = 16; // 뒤에 선 기차의 머리에서 이만큼 떨어지면 대피선으로 들어가는 길이 닿지 않는다
const CLOSE = 12; // 대피선에서 움직이는 동안 앞 기차와 두는 거리
const YIELD = 120; // 대피선에서 빨라지는 정도
const HURRY = 110; // 대피선에서 가장 빠를 때. 뒤에 서려는 기차의 자리를 빨리 내준다
const SLOW = 0.75; // 선 기차가 비켜 가는 동안 달리는 기차는 그 거리의 이만큼을 간다. 서 있다 떠나는 시간까지 어림한 것이다
const PAD = 5;
const GRIP = 0.46; // 칸의 앞뒤 바퀴가 가운데에서 떨어진 정도. 작으면 모퉁이에서 칸의 끝이 밖으로, 크면 가운데가 안으로 많이 나온다
const NEAR = 130; // 자기 선로가 이보다 가까우면 대피선 대신 그리로 간다
const FAR = 220; // 대피선의 자리가 더 멀면 여기까지는 자기 선로로 간다
const TRAIL = 420;
const GROW = 18; // 틈이 1초에 벌어지는 정도. 뒤의 기차가 늦추는 만큼이다
const MOVE_SECONDS = 0.35;

const smooth = (part) => { const k = clamp(part); return k * k * (3 - 2 * k); };
// 떠나기 시작한 뒤 빈자리가 u 만큼 가는 동안 머리가 가는 거리. 서서히 빨라져 빈자리와 만난다
const start = (u) => (u <= 0 ? 0 : u < 2 * ROLL ? (u * u) / (4 * ROLL) : u - ROLL);
const brake = (left) => Math.sqrt(2 * PULL * Math.max(0, left)) + 3; // 멈출 곳이 left 만큼 남았을 때의 가장 빠른 빠르기

// 하는 일(mode)마다 나아가는 함수: 고리를 달림, 차고로 들어감, 대피선으로 들어감, 차고에서 나옴, 대피선에서 나옴, 차고에 섬, 대피선에 섬
const DRIVE = { run: 'run', into: 'goHome', siding: 'goAside', out: 'join', leave: 'join', home: 'wait', berth: 'wait' };

// 기차 { mode, x: 지금 달리는 길에서 머리의 자리, from: 그 길에 들어선 자리, slot: 고리에서 맡은 자리 { s: 머리, len },
//   goal: 대피선에서 머리가 설 자리(달리는 동안은 맡아 둔 것), gone: 대피선에서 막 떠난 자리, next: 바뀔 칸들 }
export class Yard {
  constructor() { this.trains = new Map(); this.ground = null; this.move = null; this.isStill = false; }

  get list() { return [...this.trains.values()]; }
  get onRing() { return this.list.filter((train) => train.slot).sort((a, b) => a.slot.s - b.slot.s); }
  get aside() { return this.list.filter((train) => ['siding', 'berth'].includes(train.mode) || train.gone !== null); }
  get size() { return this.ground.ring.len; }
  span(a, b) { return mod(b - a, this.size) || this.size; } // 고리를 따라 a 에서 b 까지. 저 혼자면 한 바퀴다
  spurOf(train) { return this.ground.spurs.get(train.key); }
  isStanding(train) { return train.mode === 'home' || train.mode === 'berth'; }
  // 화면에 그릴 때 아직 움직일 것이 남았는지. 거짓이면 다음 sync 까지 자리가 그대로다
  get isBusy() {
    const isParked = ({ mode, x, len, idle, goal }) => (mode === 'home' ? x === PAD + len : mode === 'berth' && !idle && x === goal);
    const isSet = (train) => !train.work && isParked(train) && train.next.len === train.len && train.units.every((unit) => unit.mid === unit.to);
    return !this.isStill && (Boolean(this.move) || !this.list.every(isSet));
  }

  // ── 자취 ── 점마다 어느 길의 어디인지(kind, s, off)를 함께 적어, 레일 모양이 바뀌면 자리를 다시 잰다
  point(train, kind, s, off = 0) { return kind === 'ring' ? this.ground.ring.beside(s, off) : this.spurOf(train)[kind].at(s); }
  push(train, kind, s, off = 0) {
    const [x, y] = this.point(train, kind, s, off); const { trail } = train; const last = trail.at(-1);
    const far = last ? Math.hypot(x - last.x, y - last.y) : 0;
    if (last && far < 0.02) return;
    trail.push({ kind, s, off, x, y, c: last ? last.c + far : 0 });
    if (trail.length > 700 && trail[300].c < trail.at(-1).c - TRAIL) trail.splice(0, 300);
  }
  // 멈춰 있거나 처음 놓을 때, 머리에서 뒤로 곧게 깐다
  lay(train, kind) { train.trail = []; for (let s = train.x - train.len - 24; s < train.x; s += 2) this.push(train, kind, s); this.push(train, kind, train.x); }
  at({ trail }, back) {
    const want = trail.at(-1).c - back; const i = clamp(trail.findLastIndex((spot) => spot.c <= want), 0, trail.length - 2);
    const [a, b] = [trail[i], trail[i + 1]]; const part = (want - a.c) / (b.c - a.c);
    return [lerp(a.x, b.x, part), lerp(a.y, b.y, part)];
  }
  place(train, unit) {
    const back = train.flip ? train.len - unit.mid : unit.mid; const q = unit.len * GRIP; const [ax, ay] = this.at(train, back - q); const [bx, by] = this.at(train, back + q);
    return { unit, x: (ax + bx) / 2, y: (ay + by) / 2, a: Math.atan2(ay - by, ax - bx) };
  }

  // ── 자료 맞추기 ── list: [{ key, units, len, work, idle }]
  sync(list, plan, isStill) {
    const isFresh = !this.ground || this.isStill; this.isStill = isStill;
    for (const key of this.trains.keys()) if (!list.some((item) => item.key === key)) this.trains.delete(key);
    if (isFresh || isStill || this.target.w !== plan.w) { this.move = null; this.reshape(groundOf(plan)); } else if (JSON.stringify(this.target) !== JSON.stringify(plan)) {
      // 새로 생긴 줄은 처음부터 제자리에 있어야 그 선로를 쓸 수 있다
      this.move = { from: this.ground.plan, part: 0 }; this.reshape(groundOf(between(this.move.from, plan, 0)));
    }
    this.target = plan;
    for (const { key, units, len, work, idle } of list) {
      const train = this.trains.get(key) ?? { key }; Object.assign(train, { work, idle, next: { units, len } });
      if (!this.trains.has(key) || isFresh || isStill) this.park(train);
      this.trains.set(key, train);
    }
    if (isFresh && !isStill) this.spread();
    this.settle(); for (const train of this.list) this.dress(train);
  }
  // 칸이 늘고 줄 때 다른 칸이 튀지 않게 한다. 머리는 그대로 두고 나머지가 미끄러져 자리를 맞춘다.
  // 선로를 갈아타는 중이거나 뒤에 자리가 없으면 나중에 바꾸고, 지금은 있는 칸의 상태만 바꾼다
  dress(train) {
    const { mode, slot, next: { units, len } } = train; const more = len - train.len; const old = new Map(train.units.map((unit) => [unit.id, unit]));
    const hasRoom = { home: true, run: more <= slot?.len - train.len, berth: more <= 0 || (train.x === train.goal && this.fits(this.seats())) }[mode] ?? !more;
    if (!hasRoom) { for (const { id, st, more: rest, task } of units) if (old.has(id)) Object.assign(old.get(id), { st, more: rest, task }); return; }
    const shift = train.flip && mode !== 'home' ? more : 0;
    train.units = units.map((unit) => ({ ...unit, to: unit.mid, mid: old.has(unit.id) ? old.get(unit.id).mid + shift : unit.mid })); train.len = len;
    if (slot) slot.len = Math.min(slot.len, len);
    if (more && mode === 'home') { if (train.flip) train.x += more; this.lay(train, 'out'); }
  }
  park(train) {
    const { units, len } = train.next;
    Object.assign(train, { units: units.map((unit) => ({ ...unit, to: unit.mid })), len, flip: true }); this.stand(train);
  }
  stand(train) { Object.assign(train, { mode: 'home', x: PAD + train.len, slot: null, goal: null, gone: null, pace: 0 }); this.lay(train, 'out'); }
  // 처음 열었을 때: 일하는 기차는 고리에 고르게, 나머지는 자기 선로에
  spread() {
    const out = this.list.filter((train) => train.work); const gap = (this.size - out.reduce((sum, train) => sum + train.len, 0)) / out.length;
    let x = this.size * 0.3;
    for (const train of out) { Object.assign(train, { mode: 'run', flip: false, x, slot: { s: mod(x, this.size), len: train.len } }); this.lay(train, 'ring'); x -= train.len + gap; }
  }

  // ── 레일 모양 바꾸기 ── 길 위의 자리를 길이에 맞춰 늘이고 줄인다
  reshape(ground) {
    const old = this.ground; this.ground = ground; if (!old) return;
    for (const train of this.list) {
      const [was, now] = [old.spurs.get(train.key), this.spurOf(train)];
      if (was.s !== now.s) { this.park(train); continue; } // 창의 폭이 크게 바뀌어 선로가 건너편으로 갔다
      if (train.mode === 'home') { this.lay(train, 'out'); continue; }
      const by = { ring: ground.ring.len / old.ring.len, into: now.into.len / was.into.len, out: now.out.len / was.out.len };
      if (train.slot) train.slot.s *= by.ring;
      for (const place of ['goal', 'gone']) if (train[place] !== null) train[place] *= by.ring;
      for (const place of ['x', 'from']) train[place] *= by[train.mode] ?? by.ring;
      let last = null;
      for (const spot of train.trail) { spot.s *= by[spot.kind]; [spot.x, spot.y] = this.point(train, spot.kind, spot.s, spot.off); spot.c = last ? last.c + Math.hypot(spot.x - last.x, spot.y - last.y) : 0; last = spot; }
    }
  }

  // ── 달리기 ──
  step(seconds) {
    if (this.isStill || !this.ground) return;
    if (this.move) { const { move } = this; move.part = Math.min(1, move.part + seconds / MOVE_SECONDS); if (move.part === 1) this.move = null; this.reshape(groundOf(between(move.from, this.target, move.part))); }
    const parts = Math.max(1, Math.ceil(seconds / 0.02));
    for (let i = 0; i < parts; i += 1) this.advance(seconds / parts);
  }
  advance(dt) {
    this.settle(); const moves = this.flow(dt);
    for (const train of this.trains.values()) {
      for (const unit of train.units) unit.mid += clamp(unit.to - unit.mid, -50 * dt, 50 * dt);
      this[DRIVE[train.mode]](train, moves.get(train) ?? SPEED * dt, dt);
      if (train.next.len !== train.len) this.dress(train);
    }
  }
  // 고리 위의 자리(slot)들이 서로 고르게 벌어지며 나아간다. 앞자리보다 가까이 가지 않으므로 부딪치지 않는다
  flow(dt) {
    const list = this.onRing; const isGrowing = ({ slot, next }) => slot.len < next.len;
    return new Map(list.map((train, i) => {
      const { slot, mode } = train; const [ahead, behind] = [list[(i + 1) % list.length], list.at(i - 1)];
      const front = this.span(slot.s, ahead.slot.s) - ahead.slot.len; const back = this.span(behind.slot.s, slot.s) - slot.len;
      let speed = SPEED * (1 + clamp((front - back) / 160, -0.35, 0.2));
      if (isGrowing(ahead) && ahead !== train) speed = Math.min(speed, SPEED * 0.65); // 나오려는 기차에 자리를 내준다
      if (DRIVE[mode] !== 'run' && !this.isStanding(train)) speed = SPEED;
      if (isGrowing(train)) slot.len = Math.min(train.next.len, slot.len + clamp(back - GAP, 0, 60 * dt));
      return [train, clamp(front - GAP, 0, speed * dt)];
    }));
  }
  run(train, move) {
    const { slot } = train; const home = mod(this.spurOf(train).from - slot.s, this.size);
    if (train.work || train.idle) train.goal = null;
    if (!train.work && home <= move) { this.push(train, 'ring', slot.s + home); slot.s += move; Object.assign(train, { mode: 'into', goal: null, x: move - home }); this.push(train, 'into', train.x); return; }
    if (!train.work && !train.idle && train.gone === null && this.turnAside(train, home, move)) return;
    slot.s = mod(slot.s + move, this.size); train.x = slot.s; this.push(train, 'ring', slot.s);
    if (train.gone !== null && mod(slot.s - train.len - train.gone - RAMP - 6, this.size) < this.size / 2) train.gone = null;
  }
  goHome(train, move, dt) {
    const left = this.spurOf(train).into.len - PAD - train.x; const go = Math.min(move, left, brake(left) * dt);
    train.x += go; if (train.slot) { train.slot.s += go; if (train.x > train.len + 2) train.slot = null; }
    this.push(train, 'into', train.x);
    if (left - go < 0.3) { train.flip = !train.flip; this.stand(train); }
  }

  // ── 대피선의 자리 ── 섰거나 들어가고 있거나 맡아 둔 자리를 앞쪽으로 가는 차례로. low 는 꼬리, front 는 앞에 비워 둘 거리
  seats() {
    return this.list.filter((train) => train.goal !== null).map((train) => {
      const { mode, goal, from, next, work, idle } = train; const isBerth = mode === 'berth'; const len = isBerth ? Math.max(train.len, next.len) : train.len;
      // 칸을 늘릴 때도 꼬리가 들어온 길을 막지 않게 한다
      return { train, len, low: mod(goal - len, this.size), short: isBerth ? Math.max(0, from + RAMP - goal + len) : 0, front: isBerth && (work || idle) ? AWAY : FRONT };
    }).sort((a, b) => a.low - b.low);
  }
  fits(seats, more = 0) { return seats.reduce((sum, seat) => sum + seat.len + FRONT, more) <= this.size; }
  // i 번째 자리를 앞으로 당기고, 그 앞의 것들도 겹치는 만큼 차례로 당긴다
  shove(seats, i, far) {
    for (let k = i; far > 0.01 && k < i + seats.length; k += 1) {
      const [seat, ahead] = [seats[k % seats.length], seats[(k + 1) % seats.length]]; const free = this.span(seat.low, ahead.low) - seat.len - FRONT;
      seat.train.goal += far; seat.low += far; far -= free;
    }
  }
  // 칸이 늘거나 레일이 짧아져 좁아진 자리를 벌린다. 곧 떠날 기차의 앞은 자리가 남으면 더 비워, 긴 칸이 돌아 나가며 앞 기차에 닿지 않게 한다
  settle() {
    const seats = this.seats(); this.isWide = seats.reduce((sum, seat) => sum + seat.len + seat.front, 0) <= this.size; if (!this.fits(seats)) return;
    seats.forEach((seat, i) => { this.shove(seats, i, seat.short); this.shove(seats, i + 1, seat.len + (this.isWide ? seat.front : FRONT) - this.span(seat.low, seats[(i + 1) % seats.length].low)); });
  }
  // 멈출 기차가 들어갈 자리를 맡고, 그 자리에 오면 들어간다. 들어갔으면 true
  turnAside(train, home, move) {
    if (train.goal === null && !this.askSeat(train, home)) return false;
    const { s } = train.slot; const left = mod(train.goal - train.len - ENTER - s, this.size);
    if (left > move && left < this.size / 2) return false;
    // 들어가는 길이나 설 자리를 아직 비우지 못했으면 조금 더 가서 다시 고른다
    const isNear = (head, long, room) => mod(head - s + NOSE, this.size) < long + NOSE + room;
    if (this.aside.some(({ mode, slot, x, len, gone }) => (gone !== null ? isNear(gone + RAMP, len + RAMP, ENTER + train.len) : (mode === 'berth' || !slot) && isNear(x, len, mode === 'berth' ? ENTER : CLOSE)))) { train.goal = null; return false; }
    Object.assign(train, { mode: 'siding', from: s, x: s, goal: s + ENTER + train.len }); this.goAside(train, move, move / SPEED);
    return true;
  }
  // 가장 빨리 설 수 있는 틈을 고른다. 틈이 모자라면 앞의 기차들을 당기게 하고, 많이 당겨야 하는 틈은 덜 고른다
  askSeat(train, home) {
    const { s } = train.slot; const seats = this.seats(); const need = ENTER + train.len + FRONT;
    if (home <= NEAR || !this.fits(seats, need)) return false;
    let best = seats.length ? null : { way: 0, cost: 0 };
    seats.forEach(({ low, len }, i) => {
      const ahead = seats[(i + 1) % seats.length]; const past = mod(s - low - len - NOSE, this.size); let room = this.span(low, ahead.low) - len - NOSE; let way = this.size - past;
      if (past < room) { way = 0; room -= past; } // 이미 이 틈의 옆에 있다
      // 앞에 선 기차는 내가 닿기 전에 들어가는 길을 비워야 한다. 그러지 못하면 그만큼 앞으로 가서 들어간다
      const late = Math.max(0, (SLOW * (ENTER - room + ahead.train.goal - ahead.train.x) - way) / (1 - SLOW)); way += late;
      const push = Math.max(0, need - room + late); const cost = way + push;
      if (!best || cost < best.cost) best = { way, cost, push, ahead: i + 1 };
    });
    if (home <= Math.min(FAR, best.cost)) return false;
    if (seats.length) this.shove(seats, best.ahead, best.push);
    train.goal = s + best.way + ENTER + train.len;
    return true;
  }
  // 대피선에서 지금 앞으로 갈 수 있는 거리. 앞 기차의 꼬리와, 아직 고리에서 들어오고 있는 기차의 길 앞에서 멈춘다. 이미 지나간 것은 내 뒤에 있다
  clearTo(train) {
    return Math.min(...this.aside.filter((other) => other !== train).map(({ mode, slot, from, x, len }) => {
      const [stop, long] = mode === 'siding' && slot ? [from - NOSE, train.len] : [x - len - CLOSE, len + CLOSE];
      return Math.max(0, mod(stop - train.x + long, this.size) - long);
    }));
  }
  // 대피선에서 설 자리까지 간다. 꼬리가 고리를 떠날 때까지는 고리의 빠르기를 따른다
  goAside(train, move, dt) {
    const { slot, goal, from } = train; const left = goal - train.x; train.pace = Math.min(HURRY, train.pace + YIELD * dt);
    const go = Math.min(slot ? Math.min(move, SPEED * dt) : train.pace * dt, left, this.clearTo(train), brake(left) * dt);
    train.x = left - go < 0.01 ? goal : train.x + go; train.pace = go / dt;
    if (slot) { slot.s = mod(slot.s + go, this.size); if (train.x - train.len > from + RAMP) train.slot = null; }
    this.push(train, 'ring', train.x, OFF * smooth((train.x - from) / RAMP));
    if (train.x === goal) Object.assign(train, { mode: 'berth', slot: null, pace: 0 });
  }
  // 서 있는 기차. 달려야 하면 고리에서 빈자리가 다가올 때 맞춰 떠난다. 할 일이 없어진 기차는 대피선에서 차고로 간다
  wait(train, move, dt) {
    const isAside = train.mode === 'berth'; const rest = PAD + train.len;
    if (isAside && train.x !== train.goal) { this.goAside(train, move, dt); return; }
    if (!isAside && train.x !== rest) { train.x += clamp(rest - train.x, -30 * dt, 30 * dt); this.lay(train, 'out'); }
    const isBlocked = isAside && this.isWide && this.clearTo(train) < AWAY - CLOSE - 1; // 앞 기차가 아직 비켜 주는 중이다
    if (isBlocked || !(train.work || (isAside && train.idle))) { train.slot = null; return; }
    const { out, to: joint } = this.spurOf(train); const [way, to] = isAside ? [RAMP, train.x + RAMP] : [out.len - train.x, joint]; const s = to - way - ROLL;
    if (train.slot) train.slot.s = mod(train.slot.s + move, this.size);
    const isHere = train.slot && mod(train.slot.s - s, this.size) < 6; const room = this.askRoom(train, s);
    if (room?.isOpen || (isHere && train.slot.len >= train.len)) Object.assign(train, { mode: isAside ? 'leave' : 'out', slot: { s: room?.isOpen ? room.s : train.slot.s, len: train.len }, from: train.x, gone: isAside ? train.x : null, goal: null });
    else if (!train.slot || isHere) train.slot = room; // 다 크기 전에 지나가면 뒤의 틈을 다시 찾는다
  }
  // 고리에서 내가 나갈 자리. at 이 비어 있으면(isOpen) 바로 거기다. 아니면 다가오는 틈에 작은 자리를 하나 끼워 넣고, 뒤의 기차가 늦추는 동안 키운다.
  // 넓은 틈일수록 빨리 크고, 가까운 틈일수록 빨리 온다. 다 크면서 가장 먼저 올 것을 고른다
  askRoom({ key, len: need }, at) {
    const list = this.onRing.filter((other) => other.key !== key); if (!list.length) return { s: mod(at, this.size), len: need, isOpen: true };
    let [best, least] = [null, Infinity];
    for (const [i, { slot }] of list.entries()) {
      const room = this.span(list.at(i - 1).slot.s, slot.s) - slot.len - GAP * 2; const s = mod(slot.s - slot.len - GAP, this.size); const way = mod(at - s, this.size);
      if (this.size - way <= room - need) return { s: mod(at, this.size), len: need, isOpen: true };
      const len = Math.min(need, room); const cost = way < ((need - len) / GROW) * SPEED ? way + this.size : way; if (room > 0 && cost < least) [best, least] = [{ s, len }, cost];
    }
    return best;
  }
  // 고리에서 다가오는 내 자리와 만나도록 나간다
  join(train, move) {
    const isAside = train.mode === 'leave'; const { slot, from } = train; const { out, to } = this.spurOf(train); slot.s = mod(slot.s + move, this.size);
    const way = isAside ? RAMP : out.len - from; const left = mod((isAside ? from + RAMP : to) - slot.s, this.size);
    if (left > this.size / 2 || left < 0.05) { train.mode = 'run'; train.x = slot.s; if (!isAside) this.push(train, 'out', out.len); this.push(train, 'ring', slot.s); return; }
    train.x = Math.max(train.x, from + Math.min(way, start(way + ROLL - left)));
    if (isAside) this.push(train, 'ring', train.x, OFF * (1 - smooth((train.x - from) / RAMP))); else this.push(train, 'out', train.x);
  }

  // 화면에 그릴 것: 고리와 대피선을 잇는 길
  ramps() { return this.aside.filter((train) => train.mode !== 'berth').map(({ from, gone }) => Array.from({ length: 13 }, (_, i) => this.ground.ring.beside((gone ?? from) + (i / 12) * RAMP, OFF * smooth(gone === null ? i / 12 : 1 - i / 12)))); }
  propAt(train) {
    if (train.mode === 'berth') { const [x, y] = this.ground.ring.beside(train.x + 15, OFF); return [x, y + 8]; }
    const { end, s, y } = this.spurOf(train); return [end + s * 15, y + 9];
  }
}
