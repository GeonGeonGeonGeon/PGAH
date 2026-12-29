// 리눅스의 프로세스 표(/proc)를 읽고 트리를 끝낸다. processes.js 가 쓴다.
import fs from 'node:fs';
import path from 'node:path';

const TICKS = 100; // /proc 의 시각 단위(1/100초). 리눅스가 밖에 내보일 때는 언제나 이 값이다
const PASSES = 100;
const WAIT_MS = 5000;
const DEAD = /^[ZXx]$/; // 끝났지만 부모가 아직 거두지 않은 것

// '12 (이름) S 1 …'. 이름에 괄호와 빈칸이 들 수 있어 마지막 ')' 뒤부터 센다
export function parseStat(text) {
  const fields = text.slice(text.lastIndexOf(')') + 2).split(' ');
  return { state: fields[0], ppid: Number(fields[1]), start: Number(fields[19]) };
}

export function processTable(root = '/proc') {
  const read = (...names) => { try { return fs.readFileSync(path.join(root, ...names.map(String)), 'utf8'); } catch { return null; } };
  const one = (pid) => { const text = read(pid, 'stat'); return text ? { pid: Number(pid), ...parseStat(text) } : null; };
  return {
    one,
    list: () => fs.readdirSync(root).filter((name) => /^\d+$/.test(name)).map(one).filter(Boolean),
    // 어느 실행에서 나왔는지. 실행의 하위 프로세스는 환경변수 HUB_RUN_DIR 을 물려받는다
    mark: (pid) => /(?:^|\0)HUB_RUN_DIR=([^\0]+)/.exec(read(pid, 'environ') ?? '')?.[1] ?? null,
    // 지금까지 쓴 CPU 시간(ms, 거둔 자식의 것까지)과 내보낸 바이트
    used: (pid) => {
      const text = read(pid, 'stat') ?? '';
      const ticks = text.slice(text.lastIndexOf(')') + 2).split(' ').slice(11, 15).reduce((sum, value) => sum + (Number(value) || 0), 0);
      return { cpu: ticks * (1000 / TICKS), out: Number(/^wchar: (\d+)/m.exec(read(pid, 'io') ?? '')?.[1] ?? 0) };
    },
    signal: (pid, name) => { try { process.kill(pid, name); } catch { /* 이미 끝났거나 다른 계정의 것 */ } },
    // 태어난 시각(ms)
    bornAt: ({ start }) => Date.now() - (Number.parseFloat(read('uptime')) - start / TICKS) * 1000,
  };
}
export const isDead = (item) => !item || DEAD.test(item.state);

// 번호는 다시 쓰이므로 태어난 때까지 같아야 같은 것이다
const remaining = (table, items) => items.filter(([pid, start]) => { const now = table.one(pid); return !isDead(now) && now.start === start; });

// isMine 인 것과 그 아래를 모두 끝낸다. 훑는 사이에 자식이 태어나지 않게 찾는 대로 멈춰 세우고(SIGSTOP), 새로 나오는 것이 없을 때 한꺼번에 끝낸다.
// → left: 끝나지 않은 것 [[번호, 태어난 때]], sure: 남은 것이 없음. 새로 나오는 것이 끝이 없으면 다 찾지 못한 것이라 sure 가 아니다
async function endFound(table, isMine, { self, waitMs }) {
  // 자기와 자기를 띄운 것(중계, 서버)은 끝내지 않는다
  const spared = new Set();
  for (let pid = self; pid && !spared.has(pid); pid = table.one(pid)?.ppid) spared.add(pid);
  const held = new Map();
  let before = -1;
  for (let pass = 0; pass < PASSES && before !== held.size; pass += 1) {
    before = held.size;
    for (const item of table.list()) {
      if (held.has(item.pid) || spared.has(item.pid) || isDead(item) || !(held.has(item.ppid) || isMine(item.pid))) continue;
      held.set(item.pid, item.start);
      table.signal(item.pid, 'SIGSTOP');
    }
  }
  const all = before === held.size;
  for (const pid of held.keys()) table.signal(pid, 'SIGKILL');
  let left = remaining(table, [...held]);
  for (const end = Date.now() + waitMs; left.length && Date.now() <= end; left = remaining(table, left)) await new Promise((resolve) => { setTimeout(resolve, 20); });
  return { left, sure: all && !left.length };
}

// 찾았지만 끝내지 못한 것(실행의 표시 → 남은 것). 그 가운데 표시가 없는 것(sudo, env -i)은 부모가 끝난 뒤에는 다시 찾을 길이 없어 적어 둔다
const unfinished = new Map();

// 표시가 붙은 것과 앞에서 못 끝낸 것, root 를 그 아래까지 끝낸다. 남은 것이 없으면 true
async function endRun(table, mark, root, options) {
  const known = new Set(remaining(table, unfinished.get(mark) ?? []).map(([pid]) => pid));
  const { left, sure } = await endFound(table, (pid) => pid === root || known.has(pid) || table.mark(pid) === mark, options);
  if (left.length) unfinished.set(mark, left); else unfinished.delete(mark);
  return sure;
}

// 트리를 끝내고, 남은 것이 없다고 확인했으면 true. 부모가 먼저 끝나 떨어져 나간 손자(setsid, nohup, &)는 부모 번호로는 찾을 수 없어 HUB_RUN_DIR 로 찾는다.
// mark 는 그 실행의 표시(실행 폴더)다. 모르면 root 에서 읽고, 그것도 없으면 떨어져 나간 것이 있는지 알 수 없으므로 트리를 끝내도 false 다.
// own 은 부르는 쪽이 물려받은 표시다. 그것과 같으면 이 실행만의 표시가 아니므로 쓰지 않는다(허브로 허브를 고치며 시험을 돌릴 때)
export async function endTree(root, table = processTable(), { mark = table.mark(root), self = process.pid, own = process.env.HUB_RUN_DIR ?? null, waitMs = WAIT_MS } = {}) {
  try {
    if (!table.one(self)) return false; // 자기도 안 보이면 표를 읽지 못하는 것이다
    const living = isDead(table.one(root)) ? null : root; // 끝난 뒤에는 그 번호를 남이 쓸 수 있다
    if (mark !== null && mark !== own) return await endRun(table, mark, living, { self, waitMs });
    if (living) await endFound(table, (pid) => pid === living, { self, waitMs });
  } catch { /* 표를 읽지 못했다 */ }
  return false;
}

// 실행의 표시(HUB_RUN_DIR)가 붙은 것을 부모와 상관없이 찾아 끝낸다. 앞에서 못 끝내고 적어 둔 것도 함께 본다.
// → 'clear'(남은 것이 없음), 'left'(찾았지만 다 못 끝냄), 'failed'(살필 수 없음)
export async function endMarked(mark, table = processTable(), { self = process.pid, own = process.env.HUB_RUN_DIR ?? null, waitMs = WAIT_MS } = {}) {
  if (mark === own) return 'failed';
  try {
    if (!table.one(self)) return 'failed';
    return await endRun(table, mark, null, { self, waitMs }) ? 'clear' : 'left';
  } catch { return 'failed'; }
}
