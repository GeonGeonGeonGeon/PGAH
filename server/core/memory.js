// 담당의 기억(8장): 제안 → 사용자 승인 → 파일에 저장 → 다음에 깨울 때 관련된 것만 넣기. 줄 번호는 받지 않고, 코드에서 사라진 것은 낡음으로 알린다.
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { RuleError } from './states.js';
import { normalizePath, normalizePaths, overlaps } from './paths.js';
import { JOURNAL, RULES_LIMIT, SECTION, addItem, blank, idOf, itemsOf, parseProfile, safeName, takeItems } from '../files/profiles.js';
import { grams, likeness } from '../shared/words.js';
import { maybeTidy } from './tidy.js';
import { liveRules } from './questions.js';
import { folderOf } from './areas.js';

const FACTS_LIMIT = 2000;
const SHARED_LIMIT = 600; // FACTS_LIMIT 가운데 다른 담당의 사실에 남겨 두는 몫. 내 기억이 많아도 맡은 경로의 사실은 보여야 한다
const OWNER_LIMIT = 500; // 오너에게 보일 담당 한 명의 규칙. 여럿이 함께 갖는 규칙은 넣지 않고 센다
const RELATED = 0.2;
export const TEXT_LIMIT = 200; // 기억 한 줄. suggest_memory 의 text 와 같다(mcp/schemas.js)

// '화면' 은 '화면 담당' 으로, 이미 '화면 담당' 이면 그대로 부른다
export const callAgent = (name) => (/담당$/.test(name) ? name : `${name} 담당`);
// 지운 담당은 본래 이름이 removed_name 에 있다(profile-edit.js 의 removeAgent)
export const agentLabel = (agent) => callAgent(agent.removed_name ?? agent.name);
// 지운 담당의 배정은 담당을 되돌리기 전에는 다시 일하게 하지 못한다. 그 까닭 또는 null
export function whyAbsent(hub, agentId) {
  const agent = agentId && hub.store.get('agents', agentId);
  return agent?.removed_at ? `${agentLabel(agent)}은 지워져 있어 이 일을 이어 할 수 없습니다. 설정의 담당과 기억에서 담당을 먼저 되돌려야 합니다` : null;
}
export function checkPresent(hub, agentId) { const why = whyAbsent(hub, agentId); if (why) throw new RuleError(why); }

// ── 파일과 DB 맞추기 ── 파일이 원본이고 DB 의 영역·경로는 거기서 옮겨 온 것이다
// 이미 누가 쓰는 자리인가. 폴더나 파일이 지워져 디스크에 없어도 DB 에 적힌 것은 그 담당의 자리다. 디스크만 보면 이름이 같은 다른 프로젝트가 가져가 기억이 섞인다
const filesIn = (hub) => hub.store.all('SELECT project_id, file FROM agents WHERE file IS NOT NULL');
const folderUsed = (hub, projectId, folder) => folder.toLowerCase() === JOURNAL || hub.profiles.exists(folder)
  || filesIn(hub).some((item) => item.project_id !== projectId && path.posix.dirname(item.file).toLowerCase() === folder.toLowerCase());

// taken 은 이번에 함께 만들 파일이다. 아직 쓰기 전이라 디스크에는 없다
export function newFile(hub, agent, project, taken = []) {
  const files = filesIn(hub);
  const sibling = files.find((item) => item.project_id === project.id)?.file;
  const free = (name, used) => { for (let i = 1; ; i += 1) { const value = i === 1 ? name : `${name} (${i})`; if (!used(value)) return value; } };
  const folder = sibling ? path.posix.dirname(sibling) : free(safeName(project.name), (value) => folderUsed(hub, project.id, value));
  const used = (file) => hub.profiles.exists(file) || [...taken, ...files.map((item) => item.file)].some((item) => item.toLowerCase() === file.toLowerCase());
  return `${folder}/${free(safeName(agent.name), (value) => used(`${folder}/${value}.md`))}.md`;
}

// 여러 담당 파일을 DB 와 한 덩어리로 바꾼다. DB 의 트랜잭션은 파일을 되돌리지 않으므로, 쓰기 전에 앞뒤 내용을 적어 두고(Profiles.writeAll) 이번 것의 표시를 DB 에 함께 저장한다.
// 표시가 DB 에 남았으면 저장까지 끝난 것이고, 없으면 도중에 끊긴 것이라 파일을 앞 상태로 되돌린다. 부른 쪽의 트랜잭션 안에서 맨 마지막에 부른다
const BATCH = 'profiles_batch';
function settleProfiles(hub) {
  const { profiles, store } = hub;
  if (profiles.settled) return true;
  try {
    const left = profiles.journal();
    if (left && left.token === store.setting(BATCH)) profiles.forget(); else if (left) profiles.undo();
    profiles.settled = true;
  } catch (error) { console.error(`담당 파일을 되돌리지 못했습니다. 다음에 읽을 때 다시 합니다: ${error.message}`); }
  return profiles.settled;
}
export function writeProfiles(hub, changes) {
  const { profiles, store } = hub;
  const failed = (error) => new RuleError(`담당 파일에 쓰지 못해 아무것도 바꾸지 않았습니다. 잠시 뒤 다시 해 보세요: ${error.message}`);
  if (!settleProfiles(hub)) {
    if (changes.length > 1) throw new RuleError('앞에 쓰다 만 담당 파일을 아직 정리하지 못했습니다. 아무것도 바꾸지 않았으니 잠시 뒤 다시 해 보세요');
    // 남은 기록을 덮어쓸 수 없어 적어 두지 않고 쓴다. 파일 하나는 반만 써지지 않고, 한 프로젝트의 잠긴 파일 때문에 다른 프로젝트까지 막지 않는다
    for (const { file, text } of changes) try { profiles.write(file, text); } catch (error) { throw failed(error); }
    return;
  }
  const token = randomUUID();
  store.setSetting(BATCH, token);
  profiles.settled = false;
  try { profiles.writeAll(changes, token); } catch (error) {
    try { profiles.undo(); profiles.settled = true; } catch { /* 다음에 읽을 때 settleProfiles 가 되돌린다 */ }
    throw failed(error);
  }
  store.after(() => settleProfiles(hub));
}

// DB 에는 있는데 디스크에 없는 폴더
const awaited = (hub, folder) => !hub.profiles.exists(folder) && filesIn(hub).some((item) => path.posix.dirname(item.file).toLowerCase() === folder.toLowerCase());

// 읽지 못하면 던지지 않고 unreadable 에 까닭을 적는다. 던지면 그 담당 하나 때문에 다른 프로젝트의 목록과 배정까지 멈춘다.
// 이때 rule 과 fact 가 빈 것은 기억이 없다는 뜻이 아니므로, 보이는 곳은 까닭을 함께 알리고 쓰는 곳은 writable 을 쓴다
export function profileOf(hub, agent) {
  const settled = settleProfiles(hub);
  const project = hub.store.get('projects', agent.project_id);
  const file = agent.file ?? newFile(hub, agent, project);
  let text;
  try {
    text = hub.profiles.read(file);
    // 되돌리지 못한 것이 남았으면 있던 파일이 다른 자리에 있을 수 있다. 빈 파일을 만들면 기억을 잃은 것처럼 된다
    // 새 담당이라도 이 프로젝트의 폴더가 옮겨진 채면 마찬가지다. 옛 폴더를 다시 만들면 undo 가 이미 제자리인 줄 알고 되돌리지 않는다
    if (text === null && !settled && (agent.file || awaited(hub, path.posix.dirname(file)))) throw new Error('쓰다 만 담당 파일을 아직 되돌리지 못함');
    if (text === null) { text = blank({ title: agentLabel(agent), area: agent.area, paths: agent.paths }); hub.profiles.write(file, text); }
  } catch (error) { return { ...agent, file, rule: [], fact: [], root: project.path, unreadable: error.message }; }
  const { area, paths, rule, fact } = parseProfile(text);
  const next = { file, area: area || agent.area, paths: agent.paths };
  // 손으로 적은 경로가 프로젝트 밖이면 앞의 것을 그대로 쓴다
  try { next.paths = normalizePaths(paths, project.path); } catch (error) { if (!(error instanceof RuleError)) throw error; }
  if (agent.file !== file || agent.area !== next.area || agent.paths.join() !== next.paths.join()) hub.store.tx(() => hub.store.update('agents', agent.id, next));
  return { ...agent, ...next, rule, fact, root: project.path };
}
export function writable(hub, agent) {
  const profile = profileOf(hub, agent);
  if (profile.unreadable) throw new RuleError(`${agentLabel(agent)}의 파일을 읽지 못해 아무것도 바꾸지 않았습니다. 파일을 확인한 뒤 다시 해 보세요: ${profile.unreadable}`);
  return profile;
}
// 명단과 설정 화면은 영역을 늘 보이므로 읽지 못한 것을 그 앞에 적는다
const shownArea = ({ area, unreadable }) => (unreadable ? `[담당 파일을 읽지 못해 규칙과 기억을 볼 수 없음: ${unreadable}] ${area}` : area);
export const agentsOf = (hub, projectId) => hub.store.all('SELECT * FROM agents WHERE project_id = ? AND removed_at IS NULL ORDER BY id', projectId).map((agent) => { const profile = profileOf(hub, agent); return { ...profile, area: shownArea(profile) }; });

// 담당 파일의 제목·맡은 영역·경로 줄 가운데 이번에 달라진 것만 바꾼다. 사용자가 손으로 적은 다른 줄은 줄바꿈까지 그대로 둔다
export function rewriteProfile(hub, agent, next) {
  const { file } = writable(hub, agent);
  writeProfiles(hub, [{ file, text: headText(hub.profiles.read(file), agent, next) }]);
}
export function headText(text, agent, { name, area, paths }) {
  const parts = text.split(/(\r?\n)/);
  const [lines, ends] = [0, 1].map((odd) => parts.filter((_, index) => index % 2 === odd));
  const wanted = { ...(area !== agent.area && { '맡은 영역': area.replace(/\s+/g, ' ').trim() }), ...(paths.join() !== agent.paths.join() && { 경로: paths.join(', ') }) };
  const missing = new Set(Object.keys(wanted));
  let inItems = false;
  for (const [index, line] of lines.entries()) {
    const head = /^#{1,6}\s+(.+?)\s*$/.exec(line)?.[1];
    if (head) { inItems = Object.values(SECTION).includes(head); if (head === callAgent(agent.name)) lines[index] = `# ${callAgent(name)}`; }
    const field = !inItems && /^(맡은 영역|경로)\s*:/.exec(line)?.[1];
    if (field && field in wanted) { lines[index] = `${field}: ${wanted[field]}`; missing.delete(field); }
  }
  const at = /^#\s/.test(lines[0]) ? 1 : 0;
  lines.splice(at, 0, ...[...missing].map((field) => `${field}: ${wanted[field]}`));
  ends.splice(at, 0, ...[...missing].map(() => (text.includes('\r\n') ? '\r\n' : '\n')));
  return lines.map((line, index) => line + (ends[index] ?? '')).join('');
}

// 폴더와 DB 를 한 덩어리로 바꾼다. 앞에 쓰다 만 것은 옛 폴더를 가리키므로 먼저 정리한다. 못 옮기면 폴더 이름만 그대로 두고 쓴다.
// 부른 쪽의 트랜잭션 안에서 맨 마지막에 부른다
export function renameProfiles(hub, projectId, name) {
  const { profiles, store } = hub;
  if (!settleProfiles(hub)) return;
  const agents = hub.store.all('SELECT * FROM agents WHERE project_id = ? AND file IS NOT NULL', projectId);
  const [from, to] = [agents[0] && path.posix.dirname(agents[0].file), safeName(name)];
  if (!from || from === to || folderUsed(hub, projectId, to)) return;
  const token = randomUUID();
  store.setSetting(BATCH, token);
  profiles.settled = false;
  let moved = false;
  try { moved = profiles.moveFolder(from, to, token); } catch (error) { console.error(`담당 폴더를 옮기지 못했습니다: ${error.message}`); }
  if (!moved) { settleProfiles(hub); return; }
  for (const agent of agents) store.update('agents', agent.id, { file: `${to}/${path.posix.basename(agent.file)}` });
  store.after(() => settleProfiles(hub));
}

// ── 근거가 아직 있는지 ──
const splitWhere = (value) => { const [, file, names = ''] = /^((?:[A-Za-z]:)?[^:]+)(?::\s*(.*))?$/.exec(value.trim()) ?? [null, value]; return { file: file.trim(), names: names.split(',').map((name) => name.trim()).filter(Boolean) }; };
const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const holds = (text, name) => name.replace(/\(\)$/, '').split(/\.|#|::|->/).filter(Boolean).every((part) => new RegExp(`(?<![\\p{L}\\p{N}_$])${escape(part)}(?![\\p{L}\\p{N}_$])`, 'u').test(text));

// 없어진 까닭 또는 null
export function staleWhy(root, item) {
  for (const { file, names } of item.where.map(splitWhere)) {
    const full = path.resolve(root, file);
    const stat = fs.statSync(full, { throwIfNoEntry: false });
    if (!stat) return `${file} 이 없음`;
    if (!names.length || !stat.isFile()) continue;
    const text = fs.readFileSync(full, 'utf8');
    const gone = names.find((name) => !holds(text, name));
    if (gone) return `${file} 에 ${gone} 이 없음`;
  }
  return null;
}

// ── 제안 받기 ──
const HOST = '(?!(?:com|net|org|io|kr|dev|local)\\b)';
const LINE_NO = [
  new RegExp(`\\.${HOST}[a-z]\\w{0,7}\\s*[:#]\\s*L?\\d+`, 'i'), /\bL\d{2,}\b/, /\blines?\s*\d+/i,
  /\d+\s*번?째?\s*(?:줄|행)(?=\s*(?:에|의|부근|근처|쯤|부터|이다|입니다|$|[),.·]))/,
];
const same = (text) => text.replace(/[\s.]+/g, '').toLowerCase();

// 글의 모양만 본다. 정리안도 같은 검사를 거친다
export function checkText({ text, where }) {
  const found = [text, ...where].map((value) => LINE_NO.map((pattern) => pattern.exec(value)?.[0]).find(Boolean)).find(Boolean);
  if (found) throw new RuleError(`줄 번호는 기억에 저장할 수 없습니다: '${found.trim()}'. 줄은 곧 어긋나니 파일과 심볼 이름으로 쓰세요`);
}

export function suggest(hub, { me, issue }, items) {
  if (!me.agent_id) throw new RuleError('담당만 기억을 제안할 수 있습니다');
  const profile = profileOf(hub, hub.store.get('agents', me.agent_id));
  const known = new Set([...profile.rule, ...profile.fact].map((item) => same(item.text)));
  for (const item of hub.store.all("SELECT text FROM memories WHERE agent_id = ? AND status = 'pending' AND assignment_id <> ?", me.agent_id, me.id)) known.add(same(item.text));
  const fresh = [];
  const root = folderOf(hub, me); // 사본에서 일한 담당은 아직 원본에 없는 것도 근거로 든다
  for (const given of items) {
    const item = { kind: given.kind, text: given.text.trim().replace(/\s+/g, ' '), why: given.why?.trim().replace(/\s+/g, ' ') || null, where: (given.where ?? []).map((value) => value.trim()).filter(Boolean) };
    checkText(item);
    if (item.kind === 'fact' && !item.where.length) throw new RuleError(`사실에는 근거(where)가 필요합니다: '${item.text}'. 예: 'src/cart.js: cartTotal'`);
    item.where = item.where.map((value) => { const { file, names } = splitWhere(value); const inside = normalizePath(file, root); return names.length ? `${inside}: ${names.join(', ')}` : inside; });
    const gone = staleWhy(root, item);
    if (gone) throw new RuleError(`근거가 지금 코드와 다릅니다: ${gone}. 근거 하나에 '파일: 심볼' 을 함께 적으세요`);
    if (known.has(same(item.text))) continue;
    known.add(same(item.text));
    fresh.push(item);
  }
  hub.store.run("UPDATE memories SET status = 'withdrawn' WHERE assignment_id = ? AND status = 'pending'", me.id);
  for (const item of fresh) hub.store.insert('memories', { agent_id: me.agent_id, issue_id: issue.id, assignment_id: me.id, ...item, created_at: hub.now() });
  return `${fresh.length ? `${fresh.length}개를 제안했습니다. 사용자가 승인하면 저장됩니다` : '모두 이미 있는 기억이라 넣지 않았습니다'}. report 를 아직 안 불렀으면 부르고, 불렀으면 턴을 끝내세요`;
}

// 제안 없이 처음 보고하는 담당인가. 가벼운 모델은 지시문에만 적어 두면 제안을 잊어, 보고를 받을 때 한 번 되묻는다
export function forgotMemory(hub, me) {
  const has = (sql) => Boolean(hub.store.one(sql, me.id));
  return me.role === 'lead' && !has('SELECT 1 AS x FROM memories WHERE assignment_id = ?') && !has('SELECT 1 AS x FROM runs WHERE assignment_id = ? AND report_json IS NOT NULL');
}

// ── 사용자의 결정 ── 받아들인 일에서 나온 것만, 결과가 온 뒤에 묻는다
export const pendingMemories = (hub, issueId) => hub.store.all(`SELECT m.* FROM memories m JOIN assignments a ON a.id = m.assignment_id JOIN agents g ON g.id = m.agent_id
  WHERE m.issue_id = ? AND m.status = 'pending' AND a.status = 'accepted' AND g.removed_at IS NULL ORDER BY m.id`, issueId);

const equal = (a, b) => a.kind === b.kind && a.text === b.text && a.where.join() === b.where.join();
const addOnce = (text, item) => (itemsOf(text).some((old) => equal(old, item)) ? text : addItem(text, item.kind, item));

// 사용자가 고쳐 쓴 문장. 담당의 제안과 같은 것을 본다
function editedText(value) {
  if (typeof value !== 'string' || !value.trim()) throw new RuleError('고친 문장이 비어 있습니다');
  if (/[\r\n]/.test(value.trim())) throw new RuleError('기억은 한 줄로 적어야 합니다');
  const text = value.trim().replace(/\s+/g, ' ');
  if ([...text].length > TEXT_LIMIT) throw new RuleError(`고친 문장이 ${[...text].length}자입니다. ${TEXT_LIMIT}자 이하로 줄이세요`);
  checkText({ text, where: [] });
  return text;
}

// edits: { 기억 번호: 고친 문장 }. 기억하기로 고른 것만 고칠 수 있다
export function decideMemories(hub, issueId, { save = [], drop = [], edits = {} }) {
  if (edits === null || typeof edits !== 'object' || Array.isArray(edits)) throw new RuleError('고친 문장(edits)은 기억 번호와 문장의 묶음이어야 합니다');
  const edited = new Map(Object.entries(edits).map(([id, value]) => {
    if (!save.map(Number).includes(Number(id))) throw new RuleError('기억하기로 고른 것만 문장을 고칠 수 있습니다');
    return [Number(id), editedText(value)];
  }));
  return hub.store.tx(() => {
    const texts = new Map();
    const open = pendingMemories(hub, issueId);
    const chosen = [...save, ...drop].map((id) => { const item = open.find((entry) => entry.id === Number(id)); if (!item) throw new RuleError('이미 정했거나 없는 기억입니다'); return item; });
    for (const item of chosen) {
      const saved = save.map(Number).includes(item.id);
      hub.store.update('memories', item.id, { status: saved ? 'saved' : 'dropped', text: edited.get(item.id), decided_at: hub.now() });
      if (!saved) continue;
      const { file } = writable(hub, hub.store.get('agents', item.agent_id));
      const before = texts.get(file) ?? hub.profiles.read(file);
      const text = edited.get(item.id) ?? item.text;
      // 고치다 보면 이미 있는 기억과 같은 글이 된다. 파일에만 적고 DB 에는 저장하지 못한 채 꺼졌던 것도 파일에 이미 있다
      texts.set(file, itemsOf(before).some((old) => same(old.text) === same(text)) ? before : addItem(before, item.kind, { text, where: item.where }));
    }
    const left = new Set(pendingMemories(hub, issueId).map((item) => item.agent_id));
    if (texts.size) writeProfiles(hub, [...texts].map(([file, text]) => ({ file, text })));
    // 정리는 담당 파일을 다시 읽는다. DB 에 저장하기 전에 읽으면 되돌릴 기록이 먼저 지워지므로 저장한 뒤에 한다
    const tidying = [...new Set(chosen.map((item) => item.agent_id))].filter((id) => !left.has(id));
    hub.store.after(() => hub.store.tx(() => { for (const id of tidying) maybeTidy(hub, id, issueId); }));
    hub.touch(issueId);
    return { saved: save.length };
  });
}

// 정리안대로 빼고 더한다. 그 사이에 새로 저장된 것은 그대로 남는다. 글이 같고 근거만 다른 기억이 있을 수 있어 근거까지 같은 것만 뺀다
export function applyTidy(hub, agentId, { removed, added }) {
  const { file } = writable(hub, hub.store.get('agents', agentId));
  let text = hub.profiles.read(file);
  text = takeItems(text, itemsOf(text).filter((old) => removed.some((item) => equal(old, item))).map((item) => item.id));
  for (const item of added) text = addOnce(text, item);
  writeProfiles(hub, [{ file, text }]);
}

// ── 깨울 때 넣기 ──
const line = (root, item, names = []) => { const why = staleWhy(root, item); return `- ${why ? '낡음 · ' : ''}${names.length ? `[${names.join(', ')}의 기억] ` : ''}${item.text}${item.where.length ? ` (${item.where.join('; ')})` : ''}${why ? ` → 지금은 ${why}` : ''}`; };
// 글자 수 안에서 앞에서부터 담는다
function fit(lines, limit) {
  const out = [];
  let size = 0;
  for (const text of lines) { if (size + text.length > limit) break; size += text.length; out.push(text); }
  return out;
}
const sizeOf = (lines) => lines.reduce((sum, text) => sum + text.length, 0);

// 다른 담당이 알아낸 사실. 내 기억에 있는 글은 빼고, 여럿이 가진 글은 하나로 묶는다. 남의 규칙은 내가 지킬 것이 아니므로 넣지 않는다
function othersFacts(hub, profile) {
  const mine = new Set([...profile.rule, ...profile.fact].map((item) => same(item.text)));
  const found = new Map();
  for (const other of agentsOf(hub, profile.project_id)) {
    if (other.id === profile.id) continue;
    for (const item of other.fact) {
      const key = same(item.text);
      if (mine.has(key)) continue;
      if (!found.has(key)) found.set(key, { ...item, names: new Set() });
      found.get(key).names.add(callAgent(other.name));
    }
  }
  return [...found.values()].map((item) => ({ ...item, names: [...item.names] }));
}

function rank(facts, query, paths = []) {
  const wanted = grams(query);
  return facts.map((item) => {
    const near = paths.length > 0 && overlaps(paths, item.where.map((value) => splitWhere(value).file));
    return { item, score: likeness(grams(`${item.text} ${item.where.join(' ')}`), query) + likeness(wanted, item.text), near };
  }).filter((entry) => entry.near || entry.score >= RELATED).sort((a, b) => Number(b.near) - Number(a.near) || b.score - a.score);
}

const UNREAD = '담당 파일을 읽지 못해 내 규칙과 기억을 볼 수 없다';
export function memoryText(hub, assignment, issue) {
  const profile = profileOf(hub, hub.store.get('agents', assignment.agent_id));
  const others = othersFacts(hub, profile);
  const all = profile.rule.length + profile.fact.length;
  if (!all && !others.length && !profile.unreadable) return '';
  // 규칙은 빠뜨리면 어기게 되므로 줄이지 않는다. 길어지면 정리가 줄이자고 한다(tidy.js)
  const rules = profile.rule.map((item) => line(profile.root, item));
  const query = [issue.title, issue.request, assignment.goal, assignment.context, ...liveRules(issue).map((rule) => rule.text)].join(' ');
  const show = (entries) => entries.map(({ item }) => line(profile.root, item, item.names));
  // 파일을 고치지 않는 조사 배정은 경로가 비어 있다. 담당의 경로로 고른다
  const paths = assignment.paths.length ? assignment.paths : profile.paths;
  // 다른 담당의 것은 맡은 경로와 겹칠 때만 싣는다. 글만 비슷한 것은 find_memory 로 찾는다
  const near = show(rank(others, query, paths).filter((entry) => entry.near));
  const facts = fit(show(rank(profile.fact, query, paths)), FACTS_LIMIT - sizeOf(fit(near, SHARED_LIMIT)));
  const shared = fit(near, FACTS_LIMIT - sizeOf(facts));
  const [left, leftOthers] = [all - rules.length - facts.length, others.length - shared.length];
  return ['[내 기억 · 지난 일에서 사용자가 승인한 것]', profile.unreadable && `${UNREAD}(${profile.unreadable}). 지킬 규칙이 없다고 여기지 말고, 걸릴 만한 것이 있으면 ask_up 으로 묻는다.`, rules.length && `늘 지킬 규칙. 배정에 없어도 지킨다. 배정이나 확인 항목과 어긋나면 고치기 전에 ask_up 으로 묻는다:\n${rules.join('\n')}`, facts.length && `이번 일과 관련된 사실:\n${facts.join('\n')}`,
    shared.length && `맡은 경로와 관련해 다른 담당이 알아낸 사실:\n${shared.join('\n')}`,
    [...rules, ...facts, ...shared].some((text) => text.startsWith('- 낡음')) && '낡음은 지금 코드에서 근거를 찾을 수 없는 것이다. 믿지 말고 코드를 본다.',
    left + leftOthers > 0 && `${left + leftOthers}개가 더 있다${leftOthers ? `(다른 담당이 알아낸 사실 ${leftOthers}개 포함)` : ''}. 필요하면 find_memory 로 찾는다.`].filter(Boolean).join('\n');
}

// 오너가 배정을 쓸 때 알아야 할 담당들의 규칙. 낡은 것은 뺀다. 여럿이 함께 갖는 것(shared)은 한 번만 적고, 빠지면 모두의 규칙이 빠지므로 글자 수로 자르지 않는다.
// 한 담당만의 규칙(own)은 글자 수로 자르고, 그래서 빠진 개수(more)를 함께 준다
export function rosterRules(profiles) {
  const found = new Map();
  for (const profile of profiles) {
    for (const item of profile.rule) {
      if (staleWhy(profile.root, item)) continue;
      const key = same(item.text);
      if (!found.has(key)) found.set(key, { text: item.text, ids: new Set() });
      found.get(key).ids.add(profile.id);
    }
  }
  const all = [...found.values()];
  const mine = new Map(profiles.map(({ id }) => [id, all.filter((rule) => rule.ids.size === 1 && rule.ids.has(id)).map((rule) => rule.text)]));
  const own = new Map([...mine].map(([id, texts]) => [id, fit(texts, OWNER_LIMIT)]));
  return {
    shared: all.filter((rule) => rule.ids.size > 1).map(({ text, ids }) => ({ text, names: profiles.filter((profile) => ids.has(profile.id)).map((profile) => profile.name) })),
    own, more: new Map([...mine].map(([id, texts]) => [id, texts.length - own.get(id).length])),
  };
}

// 내 규칙과 사실, 다른 담당의 사실에서 찾는다. 똑같이 맞으면 내 것이 앞에 온다
export function findMemory(hub, me, query) {
  if (!me.agent_id) throw new RuleError('담당만 쓸 수 있습니다');
  const profile = profileOf(hub, hub.store.get('agents', me.agent_id));
  const wanted = grams(query);
  const found = [...profile.rule, ...profile.fact, ...othersFacts(hub, profile)].map((item) => ({ item, score: likeness(wanted, `${item.text} ${item.where.join(' ')}`) })).filter((entry) => entry.score >= RELATED).sort((a, b) => b.score - a.score).slice(0, 10);
  return [profile.unreadable && `${UNREAD}(${profile.unreadable})`, found.length ? found.map(({ item }) => line(profile.root, item, item.names)).join('\n') : '맞는 기억이 없습니다'].filter(Boolean).join('\n');
}
// 찾을 것이 있는가. 새로 나눈 담당은 제 기억이 비어 있어도 다른 담당의 사실을 찾는다
export const hasMemory = (hub, agentId) => {
  const profile = profileOf(hub, hub.store.get('agents', agentId));
  return profile.rule.length + profile.fact.length > 0 || othersFacts(hub, profile).length > 0;
};

// 오너에게 담당들의 기억을 빠짐없이 보인다. 도구의 답이 길면 CLI 가 잘라 버리므로 쪽을 나눈다
const PAGE = 10_000;
export function memoriesPage(hub, agents, page = 1) {
  const list = agents.map((agent) => { const profile = profileOf(hub, agent); return { name: callAgent(profile.name), root: profile.root, unreadable: profile.unreadable, items: profile.unreadable ? [] : itemsOf(hub.profiles.read(profile.file)) }; });
  const pages = [[]];
  let size = 0;
  for (const { name, root, items, unreadable } of list) {
    if (unreadable) { pages.at(-1).push(`[${name}] 담당 파일을 읽지 못해 기억을 볼 수 없음: ${unreadable}`); continue; }
    const count = (kind) => items.filter((item) => item.kind === kind).length;
    let head = `[${name}] 규칙 ${count('rule')}개, 사실 ${count('fact')}개`;
    pages.at(-1).push(head);
    for (const item of items) {
      const text = `- ${item.id} ${item.kind === 'rule' ? '규칙' : '사실'} · ${line(root, item).slice(2)}`;
      if (size && size + text.length > PAGE) { head = `[${name}] 이어서`; pages.push([head]); size = 0; }
      pages.at(-1).push(text);
      size += text.length;
    }
  }
  const shown = pages[page - 1];
  if (!shown) throw new RuleError(`${pages.length}쪽까지 있습니다`);
  if (pages.length > 1) shown.unshift(`${page}/${pages.length}쪽 · ${list.map(({ name, items }) => `${name} ${items.length}개`).join(', ')}`);
  if (page < pages.length) shown.push(`더 있습니다. page: ${page + 1} 로 이어서 보세요`);
  return shown.join('\n') || '담당이 없습니다';
}

// 설정 화면에 보일 것
export const profileView = (hub, agent) => {
  const profile = profileOf(hub, agent);
  const { id, project_id: projectId, name, paths, file, root, rule, fact, unreadable } = profile;
  const show = (kind) => (item) => ({ id: idOf({ ...item, kind }), text: item.text, where: item.where, stale: staleWhy(root, item) });
  return { id, projectId, name: callAgent(name), plainName: name, area: shownArea(profile), paths, ...(unreadable && { unreadable }), file: hub.profiles.full(file), sections: [{ title: SECTION.rule, items: rule.map(show('rule')) }, { title: SECTION.fact, items: fact.map(show('fact')) }] };
};
