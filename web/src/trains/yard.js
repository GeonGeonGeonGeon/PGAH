// 한 프로젝트의 기차들을 움직인다. 그리지 않고 자리만 계산한다.
// 머리만 앞으로 가고 칸은 머리가 지나온 자취(trail)를 그대로 따라간다. 그래서 어느 선로로 갈아타도 칸이 다른 자리로 튀지 않는다.
// 달리다 멈출 기차는 자기 선로가 멀면 고리 바깥 대피선으로 바로 빠져 선다. 고리를 한참 더 돌지 않는다.
// 대피선에 빈자리가 조각나 있으면 먼저 선 기차들이 앞으로 조금씩 당겨 자리를 내준다. 고리는 모든 기차와 SPACE 를 담을 만큼 길어(rail.js 의 planOf) 당기면 늘 자리가 난다.
import { OFF, between, clamp, groundOf, mod } from './rail.js';

const SPEED = 62;
const PULL = 95;
const GAP = 9; // 기차 사이의 가장 가까운 거리
const ROLL = (SPEED * SPEED) / (2 * PULL); // 멈추거나 제 빠르기가 될 때까지 가는 거리
const RAMP = 34; // 고리와 대피선을 잇는 길의 길이
const FRONT = 28; // 대피선에 선 기차의 앞자리. 다시 나가는 길과 소품이 들어간다. SPACE 보다 작아야 모두 설 수 있다
const AWAY = 44; // 떠나는 기차의 앞자리. 긴 칸은 돌아 나갈 때 옆으로 더 나온다
const ENTER = RAMP + 8; // 고리를 떠나는 자리에서 다 섰을 때의 꼬리까지. 꼬리가 고리를 비운 다음에 멈춘다
const SHARE = 12; // 뒤에 선 기차의 앞자리는 내가 들어가는 길과 이만큼 겹쳐도 닿지 않는다
const CLOSE = 12; // 대피선에서 움직이는 동안 앞 기차와 두는 거리
const YIELD = 120; // 대피선에서 빨라지는 정도
const HURRY = 110; // 대피선에서 가장 빠를 때. 뒤에 서려는 기차의 자리를 빨리 내준다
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
// 대피선에 선 기차가 far 만큼 비키는 데 걸리는 시간
const timeOf = (far) => { const speedUp = (HURRY * HURRY) / (2 * YIELD); return 0.15 + (far < speedUp ? Math.sqrt((2 * far) / YIELD) : HURRY / YIELD + (far - speedUp) / HURRY); };

// slot: 고리 위의 자리, claim: 대피선으로 들어갈 자리를 맡아 둔 곳, gone: 대피선에서 막 떠난 자리, creep: 더 당겨 갈 거리, room: 대피선에서 칸을 늘려도 되는 길이
const REST = { slot: null, claim: null, gone: null, creep: 0, pace: 0, room: 0, wait: 0 };

export class Yard {
  constructor() { this.trains = new Map(); this.ground = null; this.clock = 0; this.move = null; this.isStill = false; this.turns = 0; }

  // ── 자취 ── 점마다 어느 길의 어디인지(kind, s, off)를 함께 적어, 레일 모양이 바뀌면 자리를 다시 잰다
  point(train, kind, s, off = 0) { if (kind === 'ring') return this.ground.ring.beside(s, off); return this.ground.spurs.get(train.key)[kind].at(s); }
  push(train, kind, s, off = 0) {
    const [x, y] = this.point(train, kind, s, off); const { trail } = train; const last = trail.at(-1);
    const far = last ? Math.hypot(x - last.x, y - last.y) : 0;
    if (last && far < 0.02) return;
    trail.push({ kind, s, off, x, y, c: last ? last.c + far : 0 });
    if (trail.length > 700 && trail[300].c < trail.at(-1).c - TRAIL) trail.splice(0, 300);
  }
  // 멈춰 있거나 처음 놓을 때, 머리에서 뒤로 곧게 깐다
  lay(train, kind, head, off = 0) { train.trail = []; for (let s = head - train.len - 24; s < head; s += 2) this.push(train, kind, s, off); this.push(train, kind, head, off); }
  at(train, back) {
    const { trail } = train; const want = trail.at(-1).c - back;
    let [low, high] = [0, trail.length - 1];
    while (high - low > 1) { const middle = (low + high) >> 1; if (trail[middle].c <= want) low = middle; else high = middle; }
    const [a, b] = [trail[low], trail[high]]; const part = b.c > a.c ? (want - a.c) / (b.c - a.c) : 0;
    return [a.x + (b.x - a.x) * part, a.y + (b.y - a.y) * part];
  }
  place(train, unit) {
    const back = train.flip ? train.len - unit.mid : unit.mid; const q = unit.len * GRIP; const [ax, ay] = this.at(train, back - q); const [bx, by] = this.at(train, back + q);
    return { unit, x: (ax + bx) / 2, y: (ay + by) / 2, a: Math.atan2(ay - by, ax - bx) };
  }

  // ── 자료 맞추기 ── list: [{ key, units, len, work, idle }]
  sync(list, plan, isStill) {
    const first = !this.ground; const wasStill = this.isStill; this.isStill = isStill;
    const isNarrower = !first && this.target.w !== plan.w;
    const same = !first && JSON.stringify(this.target) === JSON.stringify(plan);
    for (const key of [...this.trains.keys()]) if (!list.some((item) => item.key === key)) this.trains.delete(key);
    if (first || isStill || isNarrower) { this.move = null; this.target = plan; this.reshape(groundOf(plan)); } else if (!same) {
      // 새로 생긴 줄은 처음부터 제자리에 있어야 그 선로를 쓸 수 있다
      const from = this.ground.plan; this.target = plan; this.move = { from, part: 0 }; this.reshape(groundOf(between(from, plan, 0)));
    }
    for (const { key, units, len, work, idle } of list) {
      let train = this.trains.get(key);
      if (!train) { train = { key, units, len, mode: 'home', flip: true, trail: [], ...REST }; this.trains.set(key, train); this.park(train); }
      Object.assign(train, { work, idle, next: { units, len } });
      this.dress(train);
    }
    if (isStill) for (const train of this.trains.values()) this.park(train, true);
    else if (first || wasStill) this.spread();
  }
  // 칸이 늘고 줄 때 다른 칸이 튀지 않게 한다. 머리는 그대로 두고 나머지가 미끄러져 자리를 맞춘다.
  // 선로를 갈아타는 중이거나 뒤에 자리가 없으면 나중에 바꾼다
  dress(train) {
    const { units, len } = train.next; const old = new Map(train.units.map((unit) => [unit.id, unit])); const more = len - train.len;
    if (more && !this.canGrow(train, len)) { for (const unit of units) { const was = old.get(unit.id); if (was) Object.assign(was, { st: unit.st, more: unit.more, task: unit.task }); } return; }
    const shift = train.flip && train.mode !== 'home' ? more : 0;
    train.units = units.map((unit) => ({ ...unit, to: unit.mid, mid: old.has(unit.id) ? old.get(unit.id).mid + shift : unit.mid })); train.len = len;
    if (!more) return;
    if (train.mode === 'home') { if (train.flip) train.d += more; this.lay(train, 'out', train.d); }
    if (train.slot) { train.slot.want = len; if (train.slot.len > len) train.slot.len = len; train.slot.isGrowing = train.slot.len < len; }
  }
  canGrow(train, len) {
    if (train.mode === 'home' || (len < train.len && ['run', 'berth'].includes(train.mode))) return true;
    if (train.mode === 'run') { const { slot } = train; if (slot.len >= len) return true; Object.assign(slot, { want: len, isGrowing: true }); return false; }
    return train.mode === 'berth' && train.room >= len; // settle 이 뒤에 자리를 낸 다음이다
  }
  park(train, isStraight = false) { if (isStraight) train.flip = true; Object.assign(train, { mode: 'home', ...REST, d: PAD + train.len }); train.units = train.units.map((unit) => ({ ...unit, mid: unit.to ?? unit.mid })); this.lay(train, 'out', train.d); }
  // 처음 열었을 때: 일하는 기차는 고리에 고르게, 나머지는 자기 선로에
  spread() {
    const { len } = this.ground.ring; const out = [...this.trains.values()].filter((train) => train.work); const gap = (len - out.reduce((sum, train) => sum + train.len, 0)) / out.length;
    let s = len * 0.3;
    for (const train of this.trains.values()) {
      if (!train.work) { this.park(train, true); continue; }
      Object.assign(train, { mode: 'run', flip: false, ...REST, slot: { s: mod(s, len), len: train.len } }); this.lay(train, 'ring', train.slot.s); s -= train.len + gap;
    }
  }

  // ── 레일 모양 바꾸기 ── 길 위의 자리를 길이에 맞춰 늘이고 줄인다
  reshape(ground) {
    const old = this.ground; this.ground = ground; this.turns += 1; if (!old) return;
    const scale = ground.ring.len / old.ring.len;
    for (const train of this.trains.values()) {
      const [was, now] = [old.spurs.get(train.key), ground.spurs.get(train.key)];
      if (!now) { this.trains.delete(train.key); continue; }
      if (train.mode === 'home') { this.lay(train, 'out', train.d); continue; }
      if (!was || was.s !== now.s) { this.park(train); continue; } // 창의 폭이 크게 바뀌어 선로가 건너편으로 갔다
      const by = { ring: scale, into: now.into.len / was.into.len, out: now.out.len / was.out.len };
      if (train.slot) train.slot.s *= scale;
      for (const place of ['x', 'from', 'slotAt', 'claim', 'gone']) if (typeof train[place] === 'number') train[place] *= scale;
      if (train.mode === 'into' || train.mode === 'out') train.d *= by[train.mode];
      if (train.mode === 'out') train.rest *= by.out;
      let last = null;
      for (const spot of train.trail) { spot.s *= by[spot.kind]; [spot.x, spot.y] = this.point(train, spot.kind, spot.s, spot.off); spot.c = last ? last.c + Math.hypot(spot.x - last.x, spot.y - last.y) : 0; last = spot; }
    }
  }

  // ── 달리기 ──
  step(seconds) {
    if (this.isStill || !this.ground) return;
    this.clock += seconds;
    if (this.move) { this.move.part = Math.min(1, this.move.part + seconds / MOVE_SECONDS); const { from, part } = this.move; if (part === 1) this.move = null; this.reshape(groundOf(part === 1 ? this.target : between(from, this.target, part))); }
    const parts = Math.max(1, Math.ceil(seconds / 0.02));
    for (let i = 0; i < parts; i += 1) this.advance(seconds / parts);
  }
  advance(dt) {
    const size = this.ground.ring.len; this.settle(size); const moves = this.flow(dt, size);
    for (const train of this.trains.values()) {
      for (const unit of train.units) if (unit.to !== unit.mid) unit.mid += clamp(unit.to - unit.mid, -50 * dt, 50 * dt);
      const move = moves.get(train) ?? SPEED * dt; const spur = this.ground.spurs.get(train.key);
      if (train.mode === 'run') this.run(train, move, spur, size);
      else if (train.mode === 'into') this.goHome(train, move, spur, dt);
      else if (train.mode === 'siding') this.goAside(train, move, dt);
      else if (train.mode === 'out' || train.mode === 'leave') this.join(train, move, spur, size);
      else this.wait(train, move, spur, size, dt);
      if (train.gone !== null && train.mode === 'run' && mod(train.slot.s - train.len - train.gone - RAMP - 6, size) < size / 2) train.gone = null;
      if (train.next.len !== train.len || train.next.units.length !== train.units.length) this.dress(train);
    }
  }
  // 고리 위의 자리(slot)들이 서로 고르게 벌어지며 나아간다. 앞자리보다 가까이 가지 않으므로 부딪치지 않는다
  flow(dt, size) {
    const list = [...this.trains.values()].filter((train) => train.slot).sort((a, b) => a.slot.s - b.slot.s); const moves = new Map(); const count = list.length;
    list.forEach((train, i) => {
      const me = train.slot; const [ahead, behind] = [list[(i + 1) % count].slot, list[mod(i - 1, count)].slot];
      const front = count === 1 ? size - me.len : mod(ahead.s - me.s, size) - ahead.len; const back = count === 1 ? front : mod(me.s - behind.s, size) - me.len;
      let speed = SPEED * (1 + clamp((front - back) / 160, -0.35, 0.2));
      if (ahead.isGrowing && ahead !== me) speed = Math.min(speed, SPEED * 0.65); // 나오려는 기차에 자리를 내준다
      if (['into', 'siding', 'out', 'leave'].includes(train.mode)) speed = SPEED;
      moves.set(train, clamp(front - GAP, 0, speed * dt));
      if (me.isGrowing) { me.len = Math.min(me.want, me.len + clamp(back - GAP, 0, 60 * dt)); if (me.len === me.want) me.isGrowing = false; }
    });
    return moves;
  }
  run(train, move, spur, size) {
    const { slot } = train; const ahead = mod(spur.from - slot.s, size);
    if (train.work || train.idle) train.claim = null;
    if (!train.work) {
      if (ahead <= move) { train.mode = 'into'; train.claim = null; train.d = move - ahead; slot.s += move; this.push(train, 'ring', slot.s - train.d); this.push(train, 'into', train.d); return; }
      if (!train.idle && this.turnAside(train, ahead, move, size)) return;
    }
    slot.s = mod(slot.s + move, size); this.push(train, 'ring', slot.s);
  }
  goHome(train, move, spur, dt) {
    const left = spur.into.len - PAD - train.d; const go = Math.min(train.slot ? move : Infinity, left, SPEED * dt, (Math.sqrt(2 * PULL * Math.max(0, left)) + 3) * dt);
    train.d += go; if (train.slot) { train.slot.s += go; if (train.d > train.len + 2) train.slot = null; }
    this.push(train, 'into', train.d);
    if (left - go < 0.3) { train.flip = !train.flip; Object.assign(train, { mode: 'home', ...REST, d: PAD + train.len }); this.lay(train, 'out', train.d); }
  }

  // ── 대피선의 자리 ── 이미 섰거나 들어가고 있거나 맡아 둔 자리를 앞쪽으로 가는 차례로 늘어놓는다. low 는 꼬리다
  seats(size) {
    const list = [];
    for (const train of this.trains.values()) {
      const { mode, claim } = train; const isBerth = mode === 'berth'; if (!isBerth && mode !== 'siding' && claim === null) continue;
      const len = isBerth ? Math.max(train.len, train.next.len) : train.len; const low = claim === null ? train.x + train.creep - len : claim + ENTER;
      // 칸을 늘릴 때도 꼬리가 들어온 길을 막지 않게 한다
      const short = isBerth ? Math.max(0, train.from + RAMP - low) : 0;
      list.push({ train, len, low: mod(low, size), short });
    }
    return list.sort((a, b) => a.low - b.low);
  }
  // 앞의 것부터 차례로 겹치는 만큼 앞으로 당긴다. at 은 고리를 한 바퀴로 끊지 않고 이어 센 꼬리의 자리다
  pack(list, size, frontOf = () => FRONT) {
    const old = list.map((seat) => seat.at);
    for (const seat of list) seat.at += seat.short;
    for (let turn = 0, isMoved = true; isMoved && turn < 3; turn += 1) {
      isMoved = false;
      list.forEach((seat, i) => { const behind = list[mod(i - 1, list.length)]; const least = behind.at - (i ? 0 : size) + behind.len + frontOf(behind); if (list.length > 1 && seat.at < least - 0.01) { seat.at = least; isMoved = true; } });
    }
    list.forEach(({ train, at }, i) => { const more = at - old[i]; if (!more) return; if (train.claim !== null) train.claim += more; else if (train.mode === 'berth') train.creep += more; else train.x += more; });
  }
  fits(list, size, more = 0) { return list.reduce((sum, seat) => sum + seat.len + FRONT, more) <= size; }
  // 대피선에서 지금 앞으로 갈 수 있는 거리. 앞 기차의 꼬리와, 아직 고리에서 들어오고 있는 기차의 길 앞에서 멈춘다
  clearTo(train, x, size) {
    let most = Infinity;
    for (const other of this.trains.values()) {
      if (other === train) continue;
      const head = other.mode === 'siding' ? other.slotAt : other.mode === 'berth' ? other.x : other.mode === 'leave' ? other.x + other.went : other.gone !== null && other.slot ? other.slot.s : null; if (head === null) continue;
      const stops = [[head - other.len - CLOSE, other.len + CLOSE]]; if (other.mode === 'siding' && other.slot) stops.push([other.from - FRONT + SHARE, train.len]);
      for (const [stop, long] of stops) most = Math.min(most, Math.max(0, mod(stop - x + long, size) - long)); // long 보다 더 지나간 것은 내 뒤에 있다
    }
    return most;
  }
  // 칸이 늘거나 레일이 짧아져 좁아진 자리를 벌린다
  settle(size) {
    const list = this.seats(size); if (!list.length) return;
    const isEnough = this.fits(list, size);
    // 곧 떠날 기차의 앞은 자리가 남으면 더 비워, 긴 칸이 돌아 나가며 앞 기차에 닿지 않게 한다
    const frontOf = ({ train }) => (train.mode === 'berth' && (train.work || train.idle) ? AWAY : FRONT); const isWide = this.fits(list, size, list.reduce((sum, seat) => sum + frontOf(seat) - FRONT, 0));
    if (isEnough) { for (const seat of list) seat.at = seat.low; this.pack(list, size, isWide ? frontOf : undefined); }
    for (const { train, len } of list) if (train.mode === 'berth') train.room = isEnough && train.creep < 0.01 ? len : train.len;
  }
  // 멈출 기차가 들어갈 자리를 맡고, 그 자리에 오면 들어간다. 들어갔으면 true
  turnAside(train, home, move, size) {
    if (train.claim === null && !this.askSeat(train, home, size)) return false;
    const { s } = train.slot; const left = mod(train.claim - s, size);
    if (left > move && left < size / 2) return false;
    // 뒤에 선 기차의 코가 들어가는 길에 닿으면 조금 더 가서 들어간다
    for (const other of this.trains.values()) { const past = other.mode === 'berth' ? mod(s - other.x, size) : FRONT; if (past < FRONT - SHARE) { train.claim = s + FRONT - SHARE - past; return false; } }
    train.claim = null;
    // 자리를 내주던 기차가 아직 길을 비우지 못했으면 다음 자리를 찾는다
    for (const other of this.trains.values()) if ((other.mode === 'berth' && mod(other.x - s, size) < other.len + ENTER) || (other.mode === 'siding' && !other.slot && mod(other.slotAt - s, size) < other.len + CLOSE)) return false;
    Object.assign(train, { mode: 'siding', from: s, x: s + ENTER + train.len, slotAt: s, creep: 0, pace: 0 }); this.goAside(train, move, move / SPEED);
    return true;
  }
  // 가장 빨리 설 수 있는 틈을 고른다. 틈이 모자라면 앞의 기차들을 당기게 하고, 많이 당겨야 하는 틈은 덜 고른다
  askSeat(train, home, size) {
    const { s } = train.slot; const list = this.seats(size); let best = null;
    if (home <= NEAR || !this.fits(list, size, train.len + FRONT + ENTER)) return false;
    const left = [...this.trains.values()].filter((other) => other.gone !== null && other !== train);
    if (!list.length) best = { way: 0, cost: 0 };
    list.forEach((behind, i) => {
      const ahead = list[(i + 1) % list.length]; const gap = (list.length === 1 ? size : mod(ahead.low - behind.low, size)) - behind.len; // 뒤 기차의 머리에서 앞 기차의 꼬리까지
      const open = behind.low + behind.len + FRONT - SHARE; let [way, past] = [mod(open - s, size), 0];
      if (size - way < gap) [way, past] = [0, size - way]; // 이미 이 틈의 옆에 있다
      const room = gap - (FRONT - SHARE) - past; let push = Math.max(0, ENTER + train.len + FRONT - room);
      // 앞에 선 기차는 내가 닿기 전에 들어가는 길을 비워야 한다. 그러지 못하면 그만큼 앞으로 가서 들어간다
      if (ahead.train.mode === 'berth') {
        const block = ENTER - room + ahead.train.creep; const next = list[(i + 2) % list.length].train; let late = 0;
        const hold = next.mode === 'siding' && next.slot ? Math.max(0, next.from + RAMP + next.len - next.slotAt) / SPEED : 0; // 그 앞의 기차가 아직 들어오고 있으면 그만큼 늦게 비운다
        while (block + late > 0 && hold + timeOf(block + late) > (way + late) / (SPEED * 1.2)) { late += 10; if (late > 250) return; }
        way += late; push = Math.max(0, push + late);
      }
      const [from, to] = [s + way - 4, ENTER + train.len + 4]; if (left.some((other) => mod(other.gone + RAMP + 6 - from, size) < to + other.len + RAMP + 6)) return;
      // 아직 가고 있는 기차를 밀면 그 기차가 서는 것이 늦어지므로, 선 기차를 당기는 것보다 덜 고른다
      let cost = way + push / 2;
      for (let more = push, k = 1; more > 0 && k < list.length; k += 1) { const [seat, next] = [list[(i + k) % list.length], list[(i + k + 1) % list.length]]; if (seat.train.mode !== 'berth') { cost += more; break; } more -= mod(next.low - seat.low, size) - seat.len - FRONT; }
      if (!best || cost < best.cost) best = { way, cost, at: i };
    });
    if (!best || home <= Math.min(FAR, best.cost)) return false;
    train.claim = s + best.way;
    if (!list.length) return true;
    // 맡은 자리를 그 틈에 끼워 넣고, 바로 앞의 기차부터 필요한 만큼 당긴다
    const behind = list[best.at]; const base = behind.low; const mine = { train, len: train.len, short: 0, at: base + mod(train.claim - base, size) + ENTER };
    const rest = list.map((_, i) => list[(best.at + 1 + i) % list.length]); for (const seat of rest) seat.at = base + (seat === behind ? size : mod(seat.low - base, size));
    this.pack([mine, ...rest], size);
    return true;
  }
  goAside(train, move, dt) {
    const now = train.slotAt; const left = train.x - now; const go = Math.min(train.slot ? move : Infinity, left, this.clearTo(train, now, this.ground.ring.len), (train.slot ? SPEED : Math.min(HURRY, train.pace + YIELD * dt)) * dt, (Math.sqrt(2 * PULL * Math.max(0, left)) + 3) * dt);
    train.slotAt = now + go; train.pace = go / dt; if (train.slot) { train.slot.s = mod(train.slot.s + go, this.ground.ring.len); if (train.slotAt - train.len > train.from + RAMP) train.slot = null; }
    this.push(train, 'ring', train.slotAt, OFF * smooth((train.slotAt - train.from) / RAMP));
    if (left - go < 0.3) { Object.assign(train, { mode: 'berth', slot: null, wait: 0 }); }
  }
  // 서 있는 기차. 달려야 하면 고리에서 빈자리가 다가올 때 맞춰 떠난다. 할 일이 없어진 기차는 대피선에서 차고로 간다
  wait(train, move, spur, size, dt) {
    const isAside = train.mode === 'berth';
    if (!isAside) { const rest = PAD + train.len; if (train.d !== rest) { train.d += clamp(rest - train.d, -30 * dt, 30 * dt); this.lay(train, 'out', train.d); } }
    if (isAside && train.creep > 0) {
      train.pace = Math.min(HURRY, train.pace + YIELD * dt, Math.sqrt(2 * PULL * train.creep) + 3); const go = Math.min(train.creep, train.pace * dt, this.clearTo(train, train.x, size)); if (!go) train.pace = 0;
      train.creep = train.creep - go < 0.01 ? 0 : train.creep - go; train.x += go; this.push(train, 'ring', train.x, OFF); return;
    }
    train.pace = 0;
    if (!(train.work || (isAside && train.idle))) { train.slot = null; train.wait = 0; return; }
    const lead = (isAside ? RAMP : spur.out.len - train.d) + ROLL; const to = isAside ? train.x + RAMP : spur.to;
    const leave = (s) => Object.assign(train, { mode: isAside ? 'leave' : 'out', slot: { s: mod(s, size), len: train.len }, gone: isAside ? train.x : null, rest: train.d, wait: 0, went: 0 });
    if (train.slot) {
      train.slot.s = mod(train.slot.s + move, size); const left = mod(to - train.slot.s, size);
      if (left <= lead && left > lead - 6) { if (!train.slot.isGrowing) { leave(train.slot.s); return; } train.slot = null; } // 다 크기 전에 지나가면 뒤의 틈을 다시 찾는다
    }
    if (this.isFree(train, to - lead, size)) { leave(to - lead); return; }
    train.wait += dt;
    if (train.wait > 0.6 && !train.slot) this.askRoom(train, to - lead, size);
  }
  isFree(train, s, size) {
    const [low, long] = [s - train.len - GAP, train.len + GAP * 2];
    return [...this.trains.values()].every((other) => other === train || !other.slot || mod(other.slot.s - low, size) >= long + other.slot.len);
  }
  // 빈자리가 없으면 다가오는 틈에 작은 자리를 하나 끼워 넣고, 뒤의 기차가 늦추는 동안 키운다.
  // 넓은 틈일수록 빨리 크고, 가까운 틈일수록 빨리 온다. 다 크면서 가장 먼저 올 것을 고른다
  askRoom(train, at, size) {
    const list = [...this.trains.values()].filter((other) => other.slot).map((other) => other.slot).sort((a, b) => a.s - b.s); let best = null;
    list.forEach((slot, i) => {
      const behind = list[mod(i - 1, list.length)]; const room = (list.length === 1 ? size : mod(slot.s - behind.s, size)) - slot.len - GAP * 2; if (room <= 0) return;
      const s = mod(slot.s - slot.len - GAP, size); const len = Math.min(train.len, room); const way = mod(at - s, size);
      const cost = way < ((train.len - len) / GROW) * SPEED ? way + size : way; if (!best || cost < best.cost) best = { cost, s, len };
    });
    if (best) train.slot = { s: best.s, len: best.len, want: train.len, isGrowing: true };
  }
  join(train, move, spur, size) {
    const isAside = train.mode === 'leave'; const { slot } = train; slot.s = mod(slot.s + move, size);
    const way = isAside ? RAMP : spur.out.len - train.rest; const to = isAside ? train.x + RAMP : spur.to; const left = mod(to - slot.s, size);
    if (left > size / 2 || left < 0.05) { train.mode = 'run'; if (!isAside) this.push(train, 'out', spur.out.len); this.push(train, 'ring', slot.s); return; }
    train.went = Math.max(train.went, Math.min(way, start(way + ROLL - left)));
    if (isAside) this.push(train, 'ring', train.x + train.went, OFF * (1 - smooth(train.went / RAMP))); else { train.d = train.rest + train.went; this.push(train, 'out', train.d); }
  }

  // 화면에 그릴 것: 고리와 대피선을 잇는 길
  ramps() { return [...this.trains.values()].flatMap((train) => (train.mode === 'siding' ? [{ s: train.from, side: 1 }] : train.gone !== null ? [{ s: train.gone, side: -1 }] : [])).map(({ s, side }) => Array.from({ length: 13 }, (_, i) => { const part = i / 12; return this.ground.ring.beside(s + part * RAMP, OFF * smooth(side > 0 ? part : 1 - part)); })); }
  propAt(train) {
    if (train.mode === 'berth') { const [x, y] = this.ground.ring.beside(train.x + 15, OFF); return [x, y + 8]; }
    const { end, s, y } = this.ground.spurs.get(train.key); return [end + s * 15, y + 9];
  }
  isStanding(train) { return train.mode === 'home' || train.mode === 'berth'; }
}
