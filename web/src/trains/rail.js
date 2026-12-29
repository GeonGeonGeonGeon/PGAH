// 레일의 모양과 자리. 길을 촘촘히 재어 두고 거리로 자리를 찾는다.
export const mod = (value, size) => ((value % size) + size) % size;
export const clamp = (value, low = 0, high = 1) => Math.min(high, Math.max(low, value));
export const lerp = (from, to, part) => from + (to - from) * part;

export const OFF = 20; // 고리와 바깥 대피선 사이. 기차 폭(16)보다 넓어야 서 있는 기차 옆을 지나간다
export const SPACE = 35; // 고리에 기차마다 비워 두는 거리. 모두 함께 달려도 드나들 틈이 남는다
const EDGE = 34; // 칸의 가장자리에서 고리까지. 대피선과 선 기차가 들어간다
const TOP = 79;
const LOW = 34;
const CORNER = 36;
const TURN = 16;
const INSET = 15;
const NOSE = 24; // 자기 선로에 선 기차와 고리 사이
const OUTER = 36; // 대피선의 모퉁이. 고리와 나란한 모퉁이(CORNER + OFF)보다 뾰족해, 긴 칸이 밖으로 나오는 만큼 비켜난다
const PROP = 28; // 선로 끝 소품의 자리
const STEP = 1.5;

// 고리의 모퉁이 가운데에서 그 방향으로 대피선까지의 거리. 대피선은 모퉁이가 둥근 네모다
function reachOf(x, y) {
  const [far, side] = [Math.max(x, y), Math.min(x, y)]; const flat = CORNER + OFF; const inner = flat - OUTER;
  if ((flat / far) * side <= inner) return flat / far;
  const along = inner * (far + side); return along + Math.sqrt(along ** 2 - 2 * inner ** 2 + OUTER ** 2);
}

export function makePath(points, radius, closed = false) {
  const out = []; const count = points.length; const gap = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
  points.forEach((point, i) => {
    if (!closed && (i === 0 || i === count - 1)) { out.push(point); return; }
    const a = points[mod(i - 1, count)]; const b = points[(i + 1) % count]; const la = gap(point, a); const lb = gap(point, b);
    const d0 = [(point[0] - a[0]) / la, (point[1] - a[1]) / la]; const d1 = [(b[0] - point[0]) / lb, (b[1] - point[1]) / lb];
    const turn = Math.acos(clamp(d0[0] * d1[0] + d0[1] * d1[1], -1, 1));
    const half = Math.tan(turn / 2); const cut = Math.min(radius * half, la * (!closed && i === 1 ? 1 : 0.5), lb * (!closed && i === count - 2 ? 1 : 0.5)); const r = cut / half;
    const side = Math.sign(d0[0] * d1[1] - d0[1] * d1[0]); const s = [point[0] - d0[0] * cut, point[1] - d0[1] * cut]; const c = [s[0] - side * d0[1] * r, s[1] + side * d0[0] * r];
    const steps = Math.max(3, Math.ceil((turn * r) / 2));
    for (let j = 0; j <= steps; j += 1) { const q = (side * turn * j) / steps; const [x, y] = [s[0] - c[0], s[1] - c[1]]; out.push([c[0] + x * Math.cos(q) - y * Math.sin(q), c[1] + x * Math.sin(q) + y * Math.cos(q)]); }
  });
  if (closed) out.push(out[0]);
  const sums = [0]; for (let i = 1; i < out.length; i += 1) sums.push(sums[i - 1] + gap(out[i], out[i - 1]));
  const len = sums.at(-1); const n = Math.ceil(len / STEP); const xs = new Float32Array(n + 1); const ys = new Float32Array(n + 1);
  for (let i = 0, j = 0; i <= n; i += 1) { const s = (i / n) * len; while (j < out.length - 2 && sums[j + 1] < s) j += 1; const q = sums[j + 1] > sums[j] ? (s - sums[j]) / (sums[j + 1] - sums[j]) : 0; xs[i] = lerp(out[j][0], out[j + 1][0], q); ys[i] = lerp(out[j][1], out[j + 1][1], q); }
  // 열린 길의 끝을 넘으면 그 방향으로 곧게 잇는다
  const at = (s) => { const f = ((closed ? mod(s, len) : s) / len) * n; const i = clamp(Math.floor(f), 0, n - 1); const q = f - i; return [xs[i] + (xs[i + 1] - xs[i]) * q, ys[i] + (ys[i + 1] - ys[i]) * q]; };
  const near = (x, y) => { let [best, far] = [0, Infinity]; for (let i = 0; i <= n; i += 1) { const d = (xs[i] - x) ** 2 + (ys[i] - y) ** 2; if (d < far) { far = d; best = i; } } return (best / n) * len; };
  // 나아가는 쪽의 왼쪽(고리는 시계 방향이라 바깥)으로 off 만큼 비킨 자리. OFF 만큼이면 대피선 위다
  const beside = (s, off) => { const [x, y] = at(s); if (!off) return [x, y]; const [ax, ay] = at(s - 1); const [bx, by] = at(s + 1); const l = Math.hypot(bx - ax, by - ay) || 1; const [ux, uy] = [(bx - ax) / l, (by - ay) / l]; const far = (off / OFF) * (reachOf(Math.abs(ux), Math.abs(uy)) - CORNER); return [x + uy * far, y - ux * far]; };
  const line = (c, off = 0) => { c.beginPath(); for (let i = 0; i <= n; i += off ? 2 : 1) { const [x, y] = off ? beside((i / n) * len, off) : [xs[i], ys[i]]; if (i) c.lineTo(x, y); else c.moveTo(x, y); } if (closed) c.closePath(); };
  return { len, at, near, beside, line };
}

// 글의 자리와 기차에 허락하는 길이. 좁으면 한 줄, 넓으면 두 줄로 선로를 놓는다
export function columnsOf(w) {
  const two = w >= 500; const half = w / 2;
  const width = (two ? half - 8 : w - EDGE - INSET) - EDGE - INSET;
  return { two, half, width, longest: width - NOSE - PROP };
}

// rows: [{ key, lines, len }]. sides 는 담당마다 앞서 고른 쪽을 기억해, 다른 담당이 생기거나 없어져도 건너편으로 옮겨 가지 않게 한다
export function planOf(rows, w, pitch, sides) {
  const { two, half, width } = columnsOf(w);
  const heightOf = (row) => 52 + row.lines * pitch;
  const total = [0, 0];
  for (const row of rows) if (two && sides.has(row.key)) total[sides.get(row.key)] += heightOf(row);
  for (const row of rows) { if (!two) continue; if (!sides.has(row.key)) { const side = total[0] <= total[1] ? 0 : 1; sides.set(row.key, side); total[side] += heightOf(row); } }
  const place = (extra) => {
    const ends = [TOP + INSET + 12, TOP + INSET + 12];
    const placed = rows.map((row) => { const side = two ? sides.get(row.key) : 0; const h = heightOf(row) + extra; const top = ends[side]; ends[side] += h; return { key: row.key, side, top, h, x: side ? half + 8 : EDGE + INSET, w: width }; });
    return { rows: placed, low: Math.max(...ends) + 30 };
  };
  let plan = place(0);
  const round = 2 * (w - EDGE * 2 + plan.low - TOP) - (8 - 2 * Math.PI) * CORNER;
  const short = rows.reduce((sum, row) => sum + row.len + SPACE, 0) - round;
  if (short > 0) plan = place(short / 2 / Math.max(1, ...[0, 1].map((side) => plan.rows.filter((row) => row.side === side).length)));
  return { ...plan, w, deep: Math.max(...rows.map((row) => row.len)) + NOSE, h: plan.low + LOW };
}

// 두 모양 사이. 줄이 늘거나 줄 때 레일이 부드럽게 옮겨 가게 한다
export function between(from, to, part) {
  const old = new Map(from.rows.map((row) => [row.key, row]));
  return { ...to, low: lerp(from.low, to.low, part), deep: lerp(from.deep, to.deep, part), h: lerp(from.h, to.h, part), rows: to.rows.map((row) => { const was = old.get(row.key); return was && was.side === row.side ? { ...row, top: lerp(was.top, row.top, part), h: lerp(was.h, row.h, part) } : row; }) };
}

export function groundOf(plan) {
  const [x0, x1] = [EDGE, plan.w - EDGE];
  const ring = makePath([[x0, plan.low], [x0, TOP], [x1, TOP], [x1, plan.low]], CORNER, true);
  const spurs = new Map(plan.rows.map((row) => {
    const [x, s] = row.side ? [x1, -1] : [x0, 1]; const y = row.top + row.h - 15; const end = x + s * plan.deep; // 왼쪽은 올라가고 오른쪽은 내려간다
    const into = makePath([[x, y + s * TURN], [x, y], [end, y]], TURN); const out = makePath([[end, y], [x, y], [x, y - s * TURN]], TURN);
    return [row.key, { into, out, from: ring.near(x, y + s * TURN), to: ring.near(x, y - s * TURN), y, end, s, row }];
  }));
  return { plan, ring, spurs, box: [x0, TOP, x1, plan.low] };
}
