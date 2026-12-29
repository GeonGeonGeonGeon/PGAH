// 거의 모든 배정이 고치는 설명 문서(프로젝트 맨 위의 ARCHITECTURE.md, README.md)의 자리. 배정이 끝날 때까지 쥐지 않고 고친 직후 놓는다.
// 여럿이 번갈아 고치므로 고칠 때마다 앞뒤 내용(조각)을 적어 두고, 변경 기록과 되돌리기는 조각을 차례로 따라가 그 배정이 더하고 뺀 글만 골라 만든다.
// 자리는 다른 파일처럼 seats 표에, 지금 쥔 것과 조각은 settings 의 'doc:<폴더(areas.js)>:<문서>' 에 있다. 사본에서 고친 것은 합칠 때 원본의 조각으로 들어온다(landDoc). 허브가 꺼져 있으면 훅이 같은 함수를 직접 부른다.
import fs from 'node:fs';
import path from 'node:path';
import { covers } from './paths.js';
import { isActive } from './states.js';
import { copyIdOf, projectIdOf, rootOfArea, seatArea, tableOf } from './areas.js';

const DOCS = ['ARCHITECTURE.md', 'README.md'];
const HOLD_MS = 30_000; // 고쳤다는 말이 없어도 이만큼 지나면 끝난 것으로 본다. 고치기에 실패했거나 앞 버전의 훅이면 말이 없다
const SLACK_MS = 500; // 파일에 적힌 시각과 실행 기록의 시각은 조금 어긋난다
const IN_DOCS = `lower(path) IN (${DOCS.map((name) => `'${name.toLowerCase()}'`).join(', ')})`;

// 이 문서들이면 정해진 이름을, 아니면 null 을 준다. 리눅스에서 readme.md 는 다른 파일이다
export const docOf = (file) => DOCS.find((name) => name === file || (process.platform === 'win32' && name.toLowerCase() === String(file).toLowerCase())) ?? null;

// ── 두 글의 다른 곳 ── 줄로 견주고, 바뀐 줄은 낱말로 다시 견준다. 문서의 한 줄은 길어서 둘이 같은 줄에 문장을 하나씩 더하기도 한다
const MAX_EDITS = 800;
const linesOf = (text) => text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
const wordsOf = (text) => text.match(/\s+|[\p{L}\p{N}_]+|[^\s\p{L}\p{N}_]/gu) ?? [];
const hasWord = (text) => /[\p{L}\p{N}]/u.test(text);

// 두 목록에서 다른 곳들 [a 의 시작, 끝, b 의 시작, 끝]. 너무 다르면 통째로 하나로 본다(Myers).
// loose 면 낱말 없는 것(빈 줄)은 가운데에서 짝짓지 않는다. 어디에나 있어 엉뚱한 곳과 맞는다
function edits(a, b, loose) {
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head += 1;
  let tail = 0;
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail += 1;
  const [n, m] = [a.length - head - tail, b.length - head - tail];
  if (!n && !m) return [];
  const whole = [[head, head + n, head, head + m]];
  if (!n || !m) return whole;
  const same = (i, j) => a[head + i] === b[head + j] && (!loose || hasWord(a[head + i]));
  const max = Math.min(n + m, MAX_EDITS);
  const mid = max + 1;
  const reach = new Int32Array(2 * max + 3);
  const trace = [];
  const isDown = (at, k, d) => k === -d || (k !== d && at(k - 1) < at(k + 1));
  for (let d = 0; d <= max; d += 1) {
    trace.push(reach.slice(mid - d - 1, mid + d + 2));
    for (let k = -d; k <= d; k += 2) {
      let x = isDown((i) => reach[mid + i], k, d) ? reach[mid + k + 1] : reach[mid + k - 1] + 1;
      while (x < n && x - k < m && same(x, x - k)) x += 1;
      reach[mid + k] = x;
      if (x < n || x - k < m) continue;
      const found = [];
      for (let [left, i, j] = [d, n, m]; left > 0; left -= 1) {
        const at = (item) => trace[left][item + left + 1];
        const down = isDown(at, i - j, left);
        const before = i - j + (down ? 1 : -1);
        const [x0, y0] = [at(before), at(before) - before];
        const [x1, y1] = down ? [x0, y0 + 1] : [x0 + 1, y0];
        const next = found[0];
        if (next && next[0] === head + x1 && next[2] === head + y1) { next[0] = head + x0; next[2] = head + y0; } else found.unshift([head + x0, head + x1, head + y0, head + y1]);
        [i, j] = [x0, y0];
      }
      return found;
    }
  }
  return whole;
}

const offsetsOf = (list) => { const out = [0]; for (const item of list) out.push(out.at(-1) + item.length); return out; };
// a 의 어느 글자들(s 부터 e 앞까지)이 무엇(t)으로 바뀌었는지
function hunks(a, b) {
  const [old, now] = [linesOf(a), linesOf(b)];
  const at = offsetsOf(old);
  return edits(old, now, true).flatMap(([s, e, s2, e2]) => {
    const [p, q] = [wordsOf(old.slice(s, e).join('')), wordsOf(now.slice(s2, e2).join(''))];
    let parts = edits(p, q, false);
    const gone = parts.reduce((sum, [from, to]) => sum + p.slice(from, to).filter(hasWord).length, 0);
    // 낱말이 거의 다 바뀐 줄을 잘게 나누면 뜻 없는 글로 섞인다. 처음 다른 낱말부터 마지막 다른 낱말까지 하나로 본다
    if (gone * 3 > p.filter(hasWord).length * 2) parts = [[parts[0][0], parts.at(-1)[1], parts[0][2], parts.at(-1)[3]]];
    const word = offsetsOf(p);
    const out = [];
    for (const [from, to, from2, to2] of parts) {
      const next = { s: at[s] + word[from], e: at[s] + word[to], t: q.slice(from2, to2).join('') };
      const last = out.at(-1);
      const between = last && a.slice(last.e, next.s);
      if (last && !hasWord(between)) Object.assign(last, { e: next.e, t: last.t + between + next.t }); else out.push(next);
    }
    return out;
  });
}

// ── 누가 더하고 뺐는지 ── 글을 토막 { text, by: 더한 실행, del: 뺀 실행들 }으로 들고 조각을 차례로 따라간다. 뺀 글도 토막으로 남겨 두어, 어느 실행의 것이든 없던 일로 하고 읽을 수 있다
// also: 제 사본에서 똑같이 더한 다른 실행들. 모두 없던 일이 되어야 글이 사라진다. mix: 똑같은지 가르기 어렵게 겹친 실행들 { run, on: 그 실행이 합칠 때 보이던 글인지 }
const BASE = 'base'; // 처음부터 있던 글. 누구의 것인지 모르는 바뀜은 null 이다
const isHeld = (part, gone) => !gone.has(part.by) || part.also.some((run) => !gone.has(run));
const isOn = (part, gone) => isHeld(part, gone) && part.del.every((run) => gone.has(run));
const holders = (part, gone) => [part.by, ...part.also].filter((run) => !gone.has(run));

// 보이는 글자가 at 개 지난 곳에서 토막을 나누고 그 자리를 준다
function cutAt(parts, at, gone) {
  let left = at;
  for (let index = 0; left > 0 && index < parts.length; index += 1) {
    const part = parts[index];
    if (!isOn(part, gone)) continue;
    if (left < part.text.length) { parts.splice(index + 1, 0, { ...part, text: part.text.slice(left), del: [...part.del], also: [...part.also], mix: [...part.mix] }); part.text = part.text.slice(0, left); }
    left -= part.text.length;
    if (left <= 0) return index + 1;
  }
  return at ? parts.length : 0;
}

function change(parts, { s, e, t }, by, gone) {
  const start = cutAt(parts, s, gone);
  const end = s === e ? start : cutAt(parts, e, gone);
  const dropped = parts.slice(start, end).filter((part) => isOn(part, gone));
  for (const part of dropped) part.del.push(by);
  if (!t) return;
  const [prev, next] = [parts.slice(0, start).findLast((part) => isOn(part, gone)), parts.slice(end).find((part) => isOn(part, gone))];
  const apart = (prev?.text.endsWith('\n') && t.endsWith('\n')) || /^\r?\n/.test(next?.text ?? '\n'); // 줄째 끼워 넣거나 줄 끝에 덧붙였다
  const words = hasWord(t);
  // over: 이 글이 갈아 치운 글마다 그 주인들. inside: 이 글을 문장 가운데에 끼워 넣은 글의 주인들
  parts.splice(end, 0, { text: t, by, del: [], also: [], mix: [], over: words ? dropped.filter((part) => hasWord(part.text)).map((part) => holders(part, gone)) : [], inside: words && !apart && prev && prev.by === next?.by ? holders(prev, gone) : [] });
}

// ── 똑같이 고친 곳 ── 두 사본이 같은 줄을 똑같이 고치면 합칠 때 하나가 되어 뒤에 합친 쪽의 조각에 보이지 않는다. 합치기 전에 그 사본이 고친 것(own)을 견줘 그 줄을 둘의 것으로 적는다

// 줄로 견준 다른 곳들. 곁의 다른 고침과 상관없이 같은 고침은 같은 꼴이 되게, 앞뒤의 같은 줄을 떼고 더하거나 빼기만 한 것은 갈 수 있는 데까지 뒤로 민다
function spotsOf(a, b) {
  const all = edits(a, b, true);
  return all.map(([s, e, s2, e2], index) => {
    while (s < e && s2 < e2 && a[s] === b[s2]) { s += 1; s2 += 1; }
    while (s < e && s2 < e2 && a[e - 1] === b[e2 - 1]) { e -= 1; e2 -= 1; }
    const end = all[index + 1]?.[0] ?? a.length;
    if ((s === e) !== (s2 === e2)) while (e < end && (s === e ? b[s2] : a[s]) === a[e]) { s += 1; e += 1; s2 += 1; e2 += 1; }
    return [s, e, s2, e2];
  }).filter(([s, e, s2, e2]) => s < e || s2 < e2);
}

// 지금 보이는 글(now)에서, run 이 base 를 theirs 로 고친 것과 겹치는 곳에 run 도 적는다
function shareWith(parts, gone, { now, base, theirs }, run) {
  const [b, o, t] = [base, now, theirs].map(linesOf);
  const at = offsetsOf(o);
  const others = spotsOf(b, o);
  // o 의 그 줄들에 있는 토막과, 그 자리에서 빠진 토막
  const within = (from, to) => {
    const start = cutAt(parts, at[from], gone);
    let end = from === to ? start : cutAt(parts, at[to], gone);
    while (end < parts.length && !isOn(parts[end], gone)) end += 1;
    return parts.slice(start, end);
  };
  for (const [s, e, s2, e2] of spotsOf(b, t)) {
    const [old, fresh] = [b.slice(s, e).join(''), t.slice(s2, e2).join('')];
    const twin = others.find((item) => item[0] === s && item[1] === e && o.slice(item[2], item[3]).join('') === fresh);
    if (twin) {
      for (const part of within(twin[2], twin[3])) {
        if (isOn(part, gone)) { if (part.by !== run && !part.also.includes(run)) part.also.push(run); } else if (old.includes(part.text) && !part.del.includes(run)) part.del.push(run);
      }
      continue;
    }
    // 바로 곁이나 일부만 같은 곳. 둘이 함께 더했거나 뺀 낱말로 된 글이 되돌리기로 달라지면 거절한다
    const met = others.filter((item) => item[0] <= e && s <= item[1]);
    if (!met.length) continue;
    const [p, q] = [wordsOf(old), wordsOf(fresh)];
    const [cut, put] = [new Set(), new Set()];
    for (const [from, to, from2, to2] of edits(p, q, false)) { p.slice(from, to).filter(hasWord).forEach((word) => cut.add(word)); q.slice(from2, to2).filter(hasWord).forEach((word) => put.add(word)); }
    const isAll = (text, words) => linesOf(text).some((line) => { const list = wordsOf(line).filter(hasWord); return list.length > 0 && list.every((word) => words.has(word)); });
    for (const part of within(met[0][2], met.at(-1)[3])) {
      const on = isOn(part, gone);
      if (part.by !== run && !(on && part.by === BASE) && isAll(part.text, on ? put : cut)) part.mix.push({ run, on });
    }
  }
}
// 겹친 실행은 남는데 그 실행도 더한 글이 사라지거나, 그 실행도 뺀 글이 다시 나타나는가
const isLost = (part, gone) => part.mix.some(({ run, on }) => !gone.has(run) && (on ? !isHeld(part, gone) && part.del.every((id) => gone.has(id)) : isOn(part, gone)));
const losesMore = (parts, before, after) => parts.some((part) => isLost(part, after) && !isLost(part, before));

// 조각들 { run, before, after, own, hide, show }을 따라간 토막과, 되돌려져 지금 보이지 않는 실행들. 내용을 알 수 없으면 null
const known = new Map(); // 내용이 해시로 정해지므로 견준 결과를 기억해 둔다
function follow(hub, steps, now) {
  const start = textOf(hub, steps[0].before);
  if (start === undefined) return null;
  const parts = [{ text: start ?? '', by: BASE, del: [], also: [], mix: [], over: [], inside: [] }];
  const gone = new Set();
  let at = steps[0].before; // 지금 따라온 곳의 내용. 되돌리기로 보이는 글이 달라졌으면 undefined
  const go = (hash, by) => {
    if (hash === at) return true;
    const key = `${at}:${hash}`;
    let found = at === undefined ? null : known.get(key);
    if (!found) {
      const [from, to] = [at === undefined ? parts.filter((part) => isOn(part, gone)).map((part) => part.text).join('') : textOf(hub, at), textOf(hub, hash)];
      if (from === undefined || to === undefined) return false;
      found = hunks(from ?? '', to ?? '');
      if (known.size > 5000) known.clear();
      if (at !== undefined) known.set(key, found);
    }
    for (const item of found.toReversed()) change(parts, item, by, gone);
    at = hash;
    return true;
  };
  for (const { run, before, after, own = [], hide = [], show = [] } of steps) {
    if (!go(before, null)) return null;
    for (const pair of own) {
      const [base, theirs] = pair.map((hash) => textOf(hub, hash));
      if (base !== undefined && theirs !== undefined) shareWith(parts, gone, { now: textOf(hub, before) ?? '', base: base ?? '', theirs: theirs ?? '' }, run);
    }
    for (const id of hide) gone.add(id);
    for (const id of show) gone.delete(id);
    if (hide.length || show.length) at = undefined;
    if (!go(after, run)) return null;
  }
  return go(now, null) ? { parts, gone } : null;
}

// gone 의 실행들이 없었다면 어떤 글인가
function textWithout(parts, gone) {
  let [out, last, line] = ['', null, ''];
  // 지워지는 줄 끝에 남이 덧붙인 문장이 다음 줄에 붙지 않게 한다
  const newline = () => (line && last && last.by !== BASE && !out.endsWith('\n') ? line : '');
  for (const part of parts) {
    if (isOn(part, gone)) {
      if (!/^\r?\n/.test(part.text)) out += newline();
      out += part.text;
      [last, line] = [part, ''];
    } else if (!isHeld(part, gone) && part.del.every((run) => gone.has(run))) line ||= /\r?\n/.exec(part.text)?.[0] ?? '';
  }
  return out + newline();
}
// 이 실행들의 글을 남이 고쳐 썼는가. 그러면 남의 글만 따로 떼어 남길 수 없다
const isTangled = (parts, gone, runs) => {
  const isCut = (list) => list.some((run) => runs.has(run)) && list.every((run) => gone.has(run));
  return parts.some((part) => isOn(part, gone) && !runs.has(part.by) && (isCut(part.inside) || part.over.some(isCut)));
};

// ── 보관본 ── 내용은 해시로 주고받는다. null 은 파일이 없는 것, undefined 는 알 수 없는 것
function textOf(hub, hash) {
  if (hash === null) return null;
  if (!hub.blobs.has(hash)) return undefined;
  const data = hub.blobs.read(hash);
  const text = data.toString('utf8');
  return Buffer.from(text).equals(data) ? text : undefined; // UTF-8 이 아니면 글로 다루지 않는다
}
const keep = (hub, text, base) => (text === '' && base === null ? null : hub.blobs.put(Buffer.from(text)));

function lookAt(hub, area, doc) {
  const file = path.join(rootOfArea(hub, area), doc);
  const stat = fs.statSync(file, { throwIfNoEntry: false });
  return stat?.isFile() ? { hash: hub.blobs.put(fs.readFileSync(file)), at: Math.round(stat.ctimeMs) } : { hash: null, at: null };
}

// ── 문서마다 적어 두는 것 ──
// open: 지금 쥔 것 { seat, run, before, beforeAt, at, who }. log: 고친 조각 { issue, run, before, after, beforeAt, at }. 되돌리기면 run 이 null 이고 hide, 그 취소면 show 에 실행들이 있다.
// own: 사본에서 합쳐 넣은 조각에서, 원본도 함께 고친 문서를 합치기 전에 그 사본(copy)이 고친 앞뒤 [[앞, 뒤]]. old: 닫은 문제의 것인데 되돌리기에만 쓰려고 남긴 조각
// loose: 자리를 묻지 않고 또 고칠 수 있는, 앞 버전의 훅이 도는 실행. wiped: 명령이 덮었다가 되살린 내용들 { from: 덮은 것, to: 되살린 것 }
const keyOf = (area, doc) => `doc:${area}:${doc}`;
const isKept = (hub, item) => [item.before, item.after, ...(item.own ?? []).flat()].every((hash) => hash === null || hub.blobs.has(hash));
function load(hub, area, doc) {
  const state = hub.store.setting(keyOf(area, doc)) ?? { open: null, log: [], loose: [] };
  // 오래된 문제의 보관본을 정리했으면(cleanup.js) 남겨 둔 조각도 쓸 수 없다
  return state.log.some((item) => item.own) ? { ...state, log: state.log.filter((item) => !(item.own || item.hide || item.show) || isKept(hub, item)) } : state;
}
const MAX_OWN = 300;
// 되돌리기에만 쓰는 조각을 뺀 것. 그 뒤에 버린 조각이 있을 수 있어, 문서가 지금 어떤 내용이어야 하는지는 이것으로만 안다
const freshOf = (log) => log.filter((item) => !item.old);
function save(hub, area, doc, state) {
  const projectId = projectIdOf(hub, area);
  const live = hub.store.all("SELECT r.id, r.started_at FROM runs r JOIN issues i ON i.id = r.issue_id WHERE i.project_id = ? AND r.copy_id IS ? AND r.status IN ('starting', 'running')", projectId, copyIdOf(area));
  const oldest = Math.min(...live.map((run) => run.started_at)) - SLACK_MS;
  const open = new Set(hub.store.all("SELECT id FROM issues WHERE project_id = ? AND status = 'open'", projectId).map((issue) => issue.id));
  // 닫은 문제의 조각은 버린다. 그 뒤의 되돌리기는 변경 기록의 앞뒤로 한다
  const isFresh = (item) => open.has(item.issue) || item.at >= oldest;
  // 사본에서 똑같이 고친 줄은 다른 기록에 보이지 않아, own 이 든 조각과 그것의 되돌리기는 닫은 뒤에도 남긴다
  const own = new Set(state.log.filter((item) => item.own).slice(-MAX_OWN).map((item) => item.run));
  const log = state.log.filter((item) => isFresh(item) || (item.own && own.has(item.run)) || [...item.hide ?? [], ...item.show ?? []].some((run) => own.has(run)))
    .map(({ old, ...item }) => (isFresh(item) ? item : { ...item, old: true }));
  hub.store.setSetting(keyOf(area, doc), { open: state.open, log, loose: state.loose.filter((id) => live.some((run) => run.id === id)), ...(state.wiped && { wiped: state.wiped }) });
}

const isLive = (hub, runId) => ['starting', 'running'].includes(hub.store.get('runs', runId)?.status);
export const isBusy = (hub, assignment) => isActive(assignment) || Boolean(hub.store.one("SELECT id FROM runs WHERE assignment_id = ? AND status IN ('starting', 'running') LIMIT 1", assignment.id));

// 이 기록들의 첫 조각부터 끝까지. 조각이 없는 기록(앞 버전이 적었거나 버린 것)은 앞뒤를 조각 하나로 보고 맨 앞에 둔다
function stepsOf(log, rows) {
  const ids = new Set(rows.map((row) => row.run_id));
  const told = new Set(log.map((item) => item.run));
  const old = rows.filter((row) => !told.has(row.run_id)).map((row) => ({ run: row.run_id, before: row.before_hash, after: row.after_hash, at: row.created_at }));
  // 닫은 뒤에도 남은 조각이 있으면 시각대로 세운다. 앞의 것을 뒤에 두면 그 사이의 글이 빠졌다가 임자 없는 글로 돌아온다
  if (old.length && log.some((item) => item.own)) return [...old, ...log.filter((item) => item.at >= old[0].at)].sort((a, b) => a.at - b.at);
  if (old.length) return [...old, ...log];
  let from = log.findIndex((item) => ids.has(item.run));
  // 그 뒤에 되돌린 실행이 있으면 그 실행의 첫 조각부터 따라가야 무엇이 빠졌는지 안다
  while (from > 0) {
    const hidden = new Set(log.slice(from).flatMap((item) => item.hide ?? []));
    const first = log.slice(0, from).findIndex((item) => hidden.has(item.run));
    if (first < 0) break;
    from = first;
  }
  return from < 0 ? [] : log.slice(from);
}

// 이 문제의 변경 기록을 조각에서 다시 만든다. 기록마다 앞뒤의 차이는 그 실행이 바꾼 것뿐이고, 첫 기록의 앞부터 마지막 기록의 뒤까지가 문제 전체가 바꾼 것이다.
// toEnd 면 이 문제의 마지막 조각이 아니라 지금까지 따라간다
function settle(hub, area, doc, log, issueId, runId = null, toEnd = false) {
  const [table, copyId] = [tableOf(area), copyIdOf(area)];
  const until = toEnd ? log.length - 1 : log.findLastIndex((item) => item.issue === issueId);
  if (until < 0) return;
  if (runId && !hub.store.one(`SELECT id FROM ${table} WHERE run_id = ? AND lower(path) = ?`, runId, doc.toLowerCase())) {
    const { assignment_id: id } = hub.store.get('runs', runId);
    const own = log.findLast((item) => item.run === runId);
    hub.store.insert(table, { ...(copyId && { copy_id: copyId }), issue_id: issueId, assignment_id: id, run_id: runId, path: doc, before_hash: own.before, after_hash: own.after, outside: !covers(hub.store.get('assignments', id).paths, doc), created_at: hub.now(), ...(own.own && { own: own.own }) });
  }
  const rows = hub.store.all(`SELECT * FROM ${table} WHERE issue_id = ? AND lower(path) = ? AND undo_id IS NULL AND lost = 0 ${copyId ? 'AND copy_id = ?' : ''} ORDER BY id`, issueId, doc.toLowerCase(), ...copyId ? [copyId] : []).filter((row) => docOf(row.path));
  const steps = stepsOf(log.slice(0, until + 1), rows);
  const found = steps.length ? follow(hub, steps, log[until].after) : null;
  if (!found) return;
  let after = log[until].after;
  for (const row of rows.toReversed()) {
    found.gone.add(row.run_id);
    const before = keep(hub, textWithout(found.parts, found.gone), steps[0].before);
    hub.store.update(table, row.id, { before_hash: before, after_hash: after });
    after = before;
  }
}

// ── 받고 놓기 ──
const isStale = (hub, open) => hub.now() - open.at >= HOLD_MS;

// 쥔 동안 바뀐 것을 쥔 실행의 조각으로 적는다. more 면 같은 배정의 다른 AI 가 아직 고치는 중이라 계속 쥔다
function close(hub, area, doc, state, more = false) {
  const { open } = state;
  const { hash, at } = lookAt(hub, area, doc);
  const changed = hash !== open.before;
  const { issue_id: issueId } = hub.store.get('runs', open.run);
  if (changed) state.log.push({ issue: issueId, run: open.run, before: open.before, after: hash, beforeAt: open.beforeAt, at: hub.now() });
  if (more) Object.assign(open, { before: hash, beforeAt: at }); else { hub.store.update('seats', open.seat, { released_at: hub.now() }); state.open = null; }
  save(hub, area, doc, state);
  if (changed) settle(hub, area, doc, state.log, issueId, open.run);
}

// 다른 배정이 바로 지금 고치는 중이면 그 배정의 번호
export function docHolder(hub, area, file) {
  const { open } = load(hub, area, docOf(file));
  return open && !isStale(hub, open) && isLive(hub, open.run) ? hub.store.get('runs', open.run).assignment_id : null;
}

// 이 문서를 고친 적이 있고 아직 끝나지 않은 다른 배정들. 문서를 통째로 바꾸면 이들의 수정이 사라진다
export const docEditors = (hub, area, file, meId) => hub.store.all('SELECT DISTINCT a.* FROM seats s JOIN assignments a ON a.id = s.assignment_id WHERE s.project_id = ? AND s.copy_id IS ? AND lower(s.path) = ? AND a.id <> ? ORDER BY a.id', projectIdOf(hub, area), copyIdOf(area), docOf(file).toLowerCase(), meId).filter((item) => isBusy(hub, item));
export const docExists = (hub, area, file) => lookAt(hub, area, docOf(file)).hash !== null;
export const docsIn = (files) => DOCS.filter((doc) => covers(files, doc));

// who 는 한 실행 안의 AI(하위 에이전트)를 가린다. 훅이 보내지 않으면 앞 버전의 훅이다
export function takeDoc(hub, run, area, file, who) {
  const doc = docOf(file);
  const state = load(hub, area, doc);
  if (state.open && state.open.run !== run.id) close(hub, area, doc, state);
  if (!who && !state.loose.includes(run.id)) state.loose.push(run.id);
  if (!state.open) {
    const { hash, at } = lookAt(hub, area, doc);
    state.open = { seat: hub.store.insert('seats', { project_id: projectIdOf(hub, area), copy_id: copyIdOf(area), assignment_id: run.assignment_id, path: doc, created_at: hub.now() }), run: run.id, before: hash, beforeAt: at, who: {} };
  }
  state.open.at = hub.now();
  state.open.who[who ?? ''] = hub.now();
  save(hub, area, doc, state);
}

// 고치기가 끝났다
export function leaveDocs(hub, run, area, files, who) {
  for (const doc of new Set(files.map(docOf).filter(Boolean))) {
    const state = load(hub, area, doc);
    if (state.open?.run !== run.id) continue;
    delete state.open.who[who ?? ''];
    close(hub, area, doc, state, Object.values(state.open.who).some((at) => hub.now() - at < HOLD_MS));
  }
}

// 끝났다는 말 없이 남은 것을 놓는다. 앞 버전이 배정이 끝날 때까지 쥐게 해 둔 자리도 여기서 풀린다
export function sweepDocs(hub) {
  for (const seat of hub.store.all(`SELECT * FROM seats WHERE released_at IS NULL AND ${IN_DOCS} ORDER BY id`)) {
    const doc = docOf(seat.path);
    if (!doc) continue;
    const area = seatArea(seat);
    const state = load(hub, area, doc);
    if (state.open?.seat === seat.id) {
      if (isLive(hub, state.open.run) && !isStale(hub, state.open)) continue;
      try { hub.store.attempt(() => close(hub, area, doc, state)); } catch { /* 다른 프로그램이 파일을 쥐고 있다. 다음 바퀴에 다시 한다 */ }
      continue;
    }
    hub.store.update('seats', seat.id, { released_at: hub.now() });
    const run = hub.store.one("SELECT id FROM runs WHERE assignment_id = ? AND status IN ('starting', 'running') ORDER BY id DESC LIMIT 1", seat.assignment_id);
    if (run && !state.loose.includes(run.id)) { state.loose.push(run.id); save(hub, area, doc, state); }
  }
}

// ── 훅을 거치지 않은 바뀜 ── 스크립트나 사용자는 자리를 묻지 않고 바꾼다. 마지막으로 아는 내용과 견줘 알아채고, 그대로 둘지(passDoc) 되살릴지(mendDoc)는 keep.js 가 정한다
const GAP = 'gap';
// 마지막 조각 뒤에 누구의 것인지 모르게 바뀐 것을 그대로 두었으면 then 이 그 내용 { hash, at } 이다. 새 조각이 생기면 저절로 쓰이지 않는다
const lastKnown = (log) => { const last = freshOf(log).at(-1); return last ? last.then ?? { hash: last.after, at: last.at } : null; };
// 배정이 고친 적이 있는 문서와 그 내용
export const keptDocs = (hub, area) => DOCS.flatMap((doc) => { const last = lastKnown(load(hub, area, doc).log); return last ? [{ path: doc, ...last }] : []; });

// from 이 to 로 바뀌며 글을 잃은 실행들. 더한 글이 없어졌거나, 지운 글이 그 자리에 다시 생긴 것이다
function losersOf(hub, log, from, to) {
  const isRun = (run) => Number.isInteger(run);
  if (from === null || !hub.blobs.has(from)) return new Set();
  const [found, a, b] = [follow(hub, log, from), textOf(hub, from), textOf(hub, to)];
  if (!found || a === undefined || b === undefined) {
    // UTF-8 이 아니라 누구의 글인지 모른다. 줄을 더하기만 했으면 잃은 것이 없고, 아니면 모두 잃었다고 본다
    const [old, now] = [from, to].map((hash) => linesOf(hash === null ? '' : hub.blobs.read(hash).toString('latin1')));
    return new Set(edits(old, now, false).every(([s, e]) => s === e) ? [] : log.map((item) => item.run).filter((run) => isRun(run) && !found?.gone.has(run)));
  }
  const { parts, gone } = found;
  for (const item of hunks(a, b ?? '').toReversed()) change(parts, item, GAP, gone);
  const lost = new Set();
  for (const [index, part] of parts.entries()) {
    if (part.del.includes(GAP) && hasWord(part.text)) for (const run of holders(part, gone)) lost.add(run);
    if (part.by !== GAP) continue;
    for (const step of [-1, 1]) for (let at = index + step; parts[at] && !isOn(parts[at], gone); at += step) {
      if (hasWord(parts[at].text) && part.text.includes(parts[at].text.trim())) for (const run of parts[at].del) lost.add(run);
    }
  }
  return new Set([...lost].filter(isRun));
}

// 문서가 마지막으로 아는 내용과 다르면 { doc, before, now, lost }. before 와 now 는 { hash, at }, lost 는 글을 잃은 실행과 배정, 그 배정이 마지막으로 고친 때 { run, id, at }.
// 누가 고치는 중이면 고치고 나서 그쪽의 조각이 되므로 보지 않는다
export function gapOf(hub, area, file) {
  const doc = docOf(file);
  const state = load(hub, area, doc);
  const [open, log] = [state.open, freshOf(state.log)];
  const before = lastKnown(log);
  if (!before || open) return null;
  const now = lookAt(hub, area, doc);
  if (now.hash === before.hash) return null;
  const lost = [...losersOf(hub, log, before.hash, now.hash)].map((run) => ({ run, id: hub.store.get('runs', run).assignment_id, at: log.findLast((item) => item.run === run).at }));
  return { doc, before, now, lost };
}

// 문서의 새 내용을 적는다. runId 의 명령이 바꾼 것이 확실하면 그 실행의 조각으로, 아니면 실행이 끝날 때 가리게(recordDoc) 내용만 적는다
function note(hub, area, state, { doc, before, now }, hash, runId) {
  if (!runId || state.loose.length) { freshOf(state.log).at(-1).then = { hash, at: now.at ?? hub.now() }; save(hub, area, doc, state); return; }
  const { issue_id: issue } = hub.store.get('runs', runId);
  state.log.push({ issue, run: runId, before: before.hash, after: hash, beforeAt: before.at, at: hub.now() });
  save(hub, area, doc, state);
  settle(hub, area, doc, state.log, issue, runId);
}
export const passDoc = (hub, area, gap, runId = null) => note(hub, area, load(hub, area, gap.doc), gap, gap.now.hash, runId);

// 같은 글에서 갈라진 둘을 줄로 합친다. 겹치거나 맞닿으면 null. 같은 자리에 줄을 더하기만 한 것은 둘 다 남긴다
function merge(base, ours, theirs) {
  const lines = linesOf(base);
  const all = [ours, theirs].flatMap((text) => { const now = linesOf(text); return edits(lines, now, false).map(([s, e, s2, e2]) => ({ s, e, t: now.slice(s2, e2).join('') })); }).sort((a, b) => a.s - b.s || a.e - b.e);
  const out = [];
  let [at, last] = [0, null];
  for (const item of all) {
    if (last && item.s <= last.e) {
      const twin = item.s === last.s && item.e === last.e;
      if (twin && item.t === last.t) continue;
      if (!twin || item.s !== item.e || ![last.t, item.t, lines[item.s - 1] ?? '\n'].every((text) => text.endsWith('\n'))) return null;
    }
    out.push(...lines.slice(at, item.s), item.t);
    [at, last] = [item.e, item];
  }
  const text = [...out, ...lines.slice(at)].join('');
  // 양쪽이 같은 글을 조금 다른 자리에 더한 것으로 읽히면 두 번 들어간다
  const count = (value) => Map.groupBy(linesOf(value).map((line) => line.trim()).filter(hasWord), (line) => line);
  const [a, b] = [count(ours), count(theirs)];
  return [...count(text)].some(([line, list]) => list.length > Math.max(a.get(line)?.length ?? 0, b.get(line)?.length ?? 0)) ? null : text;
}

// 사라진 글을 되살려 문서에 바로 쓴다. 명령이 새로 쓴 것까지 남겨도 아무도 글을 잃지 않으면 합치고, 아니면 바뀌기 전으로 돌린다. since 는 명령이 시작한 때.
// { merged } 를 돌려준다. 파일이 잠겨 쓰지 못하면 null
export function mendDoc(hub, area, gap, { since, runId = null }) {
  const { doc, before, now, lost } = gap;
  const state = load(hub, area, doc);
  const log = freshOf(state.log);
  const [kept, written, found] = [textOf(hub, before.hash), textOf(hub, now.hash), follow(hub, log, before.hash)];
  let hash = before.hash;
  if (typeof kept === 'string' && typeof written === 'string' && found) {
    // 명령이 보고 썼을 내용: 명령이 시작할 때의 문서이거나, 잃은 글이 없던 문서. 뒤의 것은 짐작이라 거기에 더하기만 했을 때만 믿는다
    const last = log.findLast((item) => item.at <= since);
    const start = textOf(hub, last ? (last.then?.at <= since ? last.then.hash : last.after) : log[0].before);
    const bare = textWithout(found.parts, new Set([...found.gone, ...lost.map((item) => item.run)]));
    const added = hunks(bare, written).every(({ s, e }) => !hasWord(bare.slice(s, e)));
    for (const base of [start, ...added ? [bare] : []]) {
      const text = typeof base === 'string' ? merge(base, kept, written) : null;
      if (text === null) continue;
      const made = hub.blobs.put(Buffer.from(text));
      if ([...losersOf(hub, log, before.hash, made)].some((run) => run !== runId)) continue;
      hash = made;
      break;
    }
  }
  try { fs.writeFileSync(path.join(rootOfArea(hub, area), doc), hub.blobs.read(hash)); } catch { return null; }
  // 덮여 있던 순간에 끝난 실행은 그 내용을 본다. 끝을 적을 때 되살린 내용으로 바꿔 읽는다(recordDoc)
  state.wiped = [...state.wiped ?? [], { from: now.hash, to: hash }].slice(-20);
  const merged = hash !== before.hash;
  if (merged) note(hub, area, state, gap, hash, runId); else save(hub, area, doc, state);
  return { merged };
}

// ── 실행이 끝났을 때 ── 작업 전후를 견준 결과(found)에는 함께 돈 배정의 수정이 섞여 있다. 조각으로 적힌 것을 빼고 남는 틈, 곧 훅을 거치지 않은 바뀜만 가린다.
// whole: 아무도 조각을 남기지 않았을 때 통째로 내 것인지. ran: 그 시각에 바꾼 것이 내 명령인지. 내 것이 있으면 true, 앞 내용을 모르는 내 것이면 'lost'
export function recordDoc(hub, run, area, looked, { whole, ran }) {
  const doc = docOf(looked.path);
  const left = load(hub, area, doc);
  // 파일이 잠겨 있으면 그대로 두고 끝낸다. 끝난 실행의 자리는 sweepDocs 가 놓는다
  if (left.open?.run === run.id) try { hub.store.attempt(() => close(hub, area, doc, left)); } catch { /* 위와 같다 */ }
  const state = load(hub, area, doc);
  const mended = (hash) => state.wiped?.findLast((item) => item.from === hash && !freshOf(state.log).some((step) => [step.before, step.after, step.then?.hash].includes(hash)))?.to ?? hash;
  const found = { ...looked, before: mended(looked.before), after: mended(looked.after) };
  const seen = state.log.filter((item) => item.at >= run.started_at - SLACK_MS);
  if (found.lost) return !seen.length && whole(found) ? 'lost' : seen.some((item) => item.run === run.id);

  // 실행이 시작할 때의 내용부터 끝날 때의 내용까지 이어지는 조각들
  const from = seen.findIndex((item) => item.before === found.before);
  const chain = seen.slice(from >= 0 ? from : seen.findLastIndex((item) => item.after === found.before) + 1);
  const until = chain.findLastIndex((item) => item.after === found.after);
  const cut = chain.findIndex((item) => item.before === found.after);
  if (until >= 0) chain.length = until + 1; else if (cut >= 0) chain.length = cut;
  const end = until < 0 && cut < 0 && state.open ? { before: state.open.before, beforeAt: state.open.beforeAt } : { before: found.after, beforeAt: found.at };

  const others = state.loose.filter((id) => id !== run.id);
  // 그 사이에 그 실행이 편집 도구로 이 문서를 고쳤는가
  const root = rootOfArea(hub, area);
  const edited = (id, since, to) => hub.store.all("SELECT data_json FROM events WHERE run_id = ? AND kind = 'tool' AND at > ? AND at <= ?", id, since - SLACK_MS, (to ?? hub.now()) + SLACK_MS)
    .some(({ data }) => data.edit && data.files?.some((file) => docOf(path.relative(root, path.resolve(root, file))) === doc));
  let mine = false;
  for (const [index, next] of [...chain, end].entries()) {
    const last = chain[index - 1];
    const at = last?.then?.at ?? next.beforeAt; // 되살리며 허브가 다시 썼으면 파일의 시각은 바뀐 때가 아니다
    const gap = { issue: run.issue_id, run: run.id, before: last ? last.after : found.before, after: next.before, beforeAt: null, at: at ?? hub.now() };
    if (gap.before === gap.after) continue;
    const since = last?.at ?? run.started_at;
    const own = !seen.length ? whole(found)
      : edited(run.id, since, at) || (state.loose.includes(run.id) && found.touched ? !others.length : at !== null && ran(at) && !others.some((id) => edited(id, since, at)));
    if (!own) continue;
    state.log.splice(last ? state.log.indexOf(last) + 1 : chain.length ? state.log.indexOf(next) : state.log.length, 0, gap);
    mine = true;
  }
  save(hub, area, doc, state);
  if (mine) settle(hub, area, doc, state.log, run.issue_id, run.id);
  return state.log.some((item) => item.run === run.id);
}

// 사본에서 고친 문서를 원본에 합쳐 넣은 뒤에 적는다. 원본에서 번갈아 고치는 배정의 조각과 같은 줄에 선다. 쥔 배정이 없을 때만 부른다(landing.js).
// 고친 것이 원본에 이미 똑같이 있어 넣을 것이 없어도, 이 배정도 고쳤다는 것(own)은 적는다
export function landDoc(hub, run, projectId, file, { before, after, own = null, copy = null }) {
  const doc = docOf(file);
  const state = load(hub, projectId, doc);
  const told = new Set(state.log.filter((item) => item.own && item.copy === copy).flatMap((item) => item.own.map(String)));
  const fresh = (own ?? []).filter((pair) => !told.has(String(pair)));
  if (before === after && !fresh.length) return;
  state.log.push({ issue: run.issue_id, run: run.id, before, after, beforeAt: null, at: hub.now(), ...(fresh.length && { own: fresh, copy }) });
  if (state.open) state.open.before = after; // 파일이 잠겨 놓지 못한 자리가 남아 있어도 이 변경을 그쪽의 것으로 적지 않는다
  save(hub, projectId, doc, state);
  settle(hub, projectId, doc, state.log, run.issue_id, run.id);
}

// ── 되돌리기 ── 이 기록들이 바꾼 것만 지금 내용에서 뺀다. 그 뒤에 남이 고친 것은 남는다. original 이 undefined 면 남의 글과 얽혀 떼어 낼 수 없다.
// shared 면 똑같이 고친 사본이 있을 수 있어, 글이 그대로여도 되돌린 것으로 적어야 나중에 그쪽을 되돌릴 때 맞다
export function docUndo(hub, projectId, file, rowIds) {
  const doc = docOf(file);
  const rows = rowIds.map((id) => hub.store.get('snapshots', id));
  const now = lookAt(hub, projectId, doc).hash;
  const busyId = docHolder(hub, projectId, doc) ?? rows.find((row) => isBusy(hub, hub.store.get('assignments', row.assignment_id)))?.assignment_id;
  const runs = new Set(rows.map((row) => row.run_id));
  const steps = stepsOf(load(hub, projectId, doc).log, rows);
  const original = () => {
    if (now === null && steps.findLast((step) => runs.has(step.run)).after !== null) return null; // 그 뒤에 남이 문서를 지웠다
    const found = follow(hub, steps, now);
    if (!found) return rows.at(-1).after_hash === now ? rows[0].before_hash : undefined;
    const gone = new Set([...found.gone, ...runs]);
    if (isTangled(found.parts, gone, runs) || losesMore(found.parts, found.gone, gone)) return undefined;
    const text = textWithout(found.parts, gone);
    return shared && now === null && text === '' ? null : keep(hub, text, steps[0].before); // 둘 다 지운 문서
  };
  const shared = steps.some((step) => step.own);
  return { now, busy: busyId ? hub.store.get('assignments', busyId) : null, original: original(), shared };
}

// 되돌리기를 취소하면 될 내용. 조각이 없으면 되돌린 그대로일 때만 된다
export function docRedo(hub, projectId, undoId, item) {
  const doc = docOf(item.path);
  const { log } = load(hub, projectId, doc);
  const now = lookAt(hub, projectId, doc).hash;
  const busyId = docHolder(hub, projectId, doc);
  const rows = hub.store.all('SELECT * FROM snapshots WHERE undo_id = ? AND lower(path) = ? ORDER BY id', undoId, doc.toLowerCase());
  const found = now !== item.to && rows.length && log.some((step) => step.undo === undoId) ? follow(hub, stepsOf(log, rows), now) : null;
  const gone = new Set(found?.gone);
  for (const row of rows) found?.gone.delete(row.run_id);
  if (found && losesMore(found.parts, gone, found.gone)) return { now, busy: null, from: undefined };
  return { now, busy: busyId ? hub.store.get('assignments', busyId) : null, from: found ? keep(hub, textWithout(found.parts, found.gone), null) : now === item.to ? item.from : undefined };
}

// 되돌리거나(hide) 되돌리기를 취소한(show) 뒤에 적는다. rows 는 그 기록들
export function noteDocUndo(hub, projectId, issueId, undoId, items, kind) {
  for (const { path: file, before, after } of items) {
    const doc = docOf(file);
    if (!doc) continue;
    const state = load(hub, projectId, doc);
    const runs = kind === 'show' ? state.log.find((step) => step.undo === undoId)?.hide ?? [] : hub.store.all('SELECT run_id FROM snapshots WHERE undo_id = ? AND lower(path) = ?', undoId, doc.toLowerCase()).map((row) => row.run_id);
    state.log.push({ issue: issueId, run: null, before, after, beforeAt: null, at: hub.now(), [kind]: runs, ...(kind === 'hide' && { undo: undoId }) });
    save(hub, projectId, doc, state);
    settle(hub, projectId, doc, state.log, issueId);
    // 똑같이 고친 줄의 임자가 달라졌을 수 있다
    for (const other of new Set(state.log.filter((step) => step.own && step.issue !== issueId).map((step) => step.issue))) settle(hub, projectId, doc, state.log, other, null, true);
  }
}
