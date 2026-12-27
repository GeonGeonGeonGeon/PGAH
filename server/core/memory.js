// 담당의 기억(8장): 제안 → 사용자 승인 → 파일에 저장 → 다음에 깨울 때 관련된 것만 넣기. 줄 번호는 받지 않고, 코드에서 사라진 것은 낡음으로 알린다.
import fs from 'node:fs';
import path from 'node:path';
import { RuleError } from './states.js';
import { normalizePath, normalizePaths, overlaps } from './paths.js';
import { RULES_LIMIT, SECTION, addItem, blank, parseProfile, removeItem, safeName } from '../files/profiles.js';
import { grams, likeness } from '../shared/words.js';
import { maybeTidy } from './tidy.js';

const FACTS_LIMIT = 2000;
const OWNER_LIMIT = 500; // 오너에게 보일 담당 한 명의 규칙
const RELATED = 0.2;

// '화면' 은 '화면 담당' 으로, 이미 '화면 담당' 이면 그대로 부른다
export const callAgent = (name) => (/담당$/.test(name) ? name : `${name} 담당`);

// ── 파일과 DB 맞추기 ── 파일이 원본이고 DB 의 영역·경로는 거기서 옮겨 온 것이다
function newFile(hub, agent, project) {
  const sibling = hub.store.one('SELECT file FROM agents WHERE project_id = ? AND file IS NOT NULL LIMIT 1', project.id)?.file;
  const free = (name, taken) => { for (let i = 1; ; i += 1) { const value = i === 1 ? name : `${name} (${i})`; if (!taken(value)) return value; } };
  const folder = sibling ? path.posix.dirname(sibling) : free(safeName(project.name), (value) => hub.profiles.exists(value));
  return `${folder}/${free(safeName(agent.name), (value) => hub.profiles.exists(`${folder}/${value}.md`))}.md`;
}

export function profileOf(hub, agent) {
  const project = hub.store.get('projects', agent.project_id);
  const file = agent.file ?? newFile(hub, agent, project);
  let text = hub.profiles.read(file);
  if (text === null) { text = blank({ title: callAgent(agent.name), area: agent.area, paths: agent.paths }); hub.profiles.write(file, text); }
  const { area, paths, rule, fact } = parseProfile(text);
  const next = { file, area: area || agent.area, paths: agent.paths };
  // 손으로 적은 경로가 프로젝트 밖이면 앞의 것을 그대로 쓴다
  try { next.paths = normalizePaths(paths, project.path); } catch (error) { if (!(error instanceof RuleError)) throw error; }
  if (agent.file !== file || agent.area !== next.area || agent.paths.join() !== next.paths.join()) hub.store.tx(() => hub.store.update('agents', agent.id, next));
  return { ...agent, ...next, rule, fact, root: project.path };
}
export const agentsOf = (hub, projectId) => hub.store.all('SELECT * FROM agents WHERE project_id = ? ORDER BY id', projectId).map((agent) => profileOf(hub, agent));

export function renameProfiles(hub, projectId, name) {
  const agents = hub.store.all('SELECT * FROM agents WHERE project_id = ? AND file IS NOT NULL', projectId);
  const [from, to] = [agents[0] && path.posix.dirname(agents[0].file), safeName(name)];
  if (!from || from === to || hub.profiles.exists(to) || !hub.profiles.renameFolder(from, to)) return;
  for (const agent of agents) hub.store.update('agents', agent.id, { file: `${to}/${path.posix.basename(agent.file)}` });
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

export function suggest(hub, { me, project, issue }, items) {
  if (!me.agent_id) throw new RuleError('담당만 기억을 제안할 수 있습니다');
  const profile = profileOf(hub, hub.store.get('agents', me.agent_id));
  const known = new Set([...profile.rule, ...profile.fact].map((item) => same(item.text)));
  for (const item of hub.store.all("SELECT text FROM memories WHERE agent_id = ? AND status = 'pending' AND assignment_id <> ?", me.agent_id, me.id)) known.add(same(item.text));
  const fresh = [];
  for (const given of items) {
    const item = { kind: given.kind, text: given.text.trim().replace(/\s+/g, ' '), where: (given.where ?? []).map((value) => value.trim()).filter(Boolean) };
    checkText(item);
    if (item.kind === 'fact' && !item.where.length) throw new RuleError(`사실에는 근거(where)가 필요합니다: '${item.text}'. 예: 'src/cart.js: cartTotal'`);
    item.where = item.where.map((value) => { const { file, names } = splitWhere(value); const inside = normalizePath(file, project.path); return names.length ? `${inside}: ${names.join(', ')}` : inside; });
    const gone = staleWhy(project.path, item);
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
export const pendingMemories = (hub, issueId) => hub.store.all(`SELECT m.* FROM memories m JOIN assignments a ON a.id = m.assignment_id
  WHERE m.issue_id = ? AND m.status = 'pending' AND a.status = 'accepted' ORDER BY m.id`, issueId);

export function decideMemories(hub, issueId, { save = [], drop = [] }) {
  return hub.store.tx(() => {
    const open = pendingMemories(hub, issueId);
    const chosen = [...save, ...drop].map((id) => { const item = open.find((entry) => entry.id === Number(id)); if (!item) throw new RuleError('이미 정했거나 없는 기억입니다'); return item; });
    for (const item of chosen) {
      const saved = save.map(Number).includes(item.id);
      hub.store.update('memories', item.id, { status: saved ? 'saved' : 'dropped', decided_at: hub.now() });
      if (!saved) continue;
      const { file } = profileOf(hub, hub.store.get('agents', item.agent_id));
      hub.profiles.write(file, addItem(hub.profiles.read(file), item.kind, item));
    }
    const left = new Set(pendingMemories(hub, issueId).map((item) => item.agent_id));
    for (const id of new Set(chosen.map((item) => item.agent_id))) if (!left.has(id)) maybeTidy(hub, id, issueId);
    hub.touch(issueId);
    return { saved: save.length };
  });
}

// 정리안대로 빼고 더한다. 그 사이에 새로 저장된 것은 그대로 남는다
export function applyTidy(hub, agentId, { removed, added }) {
  const { file } = profileOf(hub, hub.store.get('agents', agentId));
  let text = hub.profiles.read(file);
  for (const item of removed) text = removeItem(text, item.kind, item.text);
  for (const item of added) text = addItem(text, item.kind, item);
  hub.profiles.write(file, text);
}

// ── 깨울 때 넣기 ──
const line = (root, item) => { const why = staleWhy(root, item); return `- ${why ? '낡음 · ' : ''}${item.text}${item.where.length ? ` (${item.where.join('; ')})` : ''}${why ? ` → 지금은 ${why}` : ''}`; };
// 글자 수 안에서 앞에서부터 담는다
function fit(lines, limit) {
  const out = [];
  let size = 0;
  for (const text of lines) { if (size + text.length > limit) break; size += text.length; out.push(text); }
  return out;
}

function rank(profile, query, paths = []) {
  const wanted = grams(query);
  return profile.fact.map((item) => {
    const near = paths.length && overlaps(paths, item.where.map((value) => splitWhere(value).file));
    return { item, score: likeness(grams(`${item.text} ${item.where.join(' ')}`), query) + likeness(wanted, item.text), near };
  }).filter((entry) => entry.near || entry.score >= RELATED).sort((a, b) => Number(b.near) - Number(a.near) || b.score - a.score).map((entry) => entry.item);
}

export function memoryText(hub, assignment, issue) {
  const profile = profileOf(hub, hub.store.get('agents', assignment.agent_id));
  const all = profile.rule.length + profile.fact.length;
  if (!all) return '';
  const rules = fit(profile.rule.map((item) => line(profile.root, item)), RULES_LIMIT);
  const query = [issue.title, issue.request, assignment.goal, assignment.context, ...issue.rules.map((rule) => rule.text)].join(' ');
  const facts = fit(rank(profile, query, assignment.paths).map((item) => line(profile.root, item)), FACTS_LIMIT);
  const left = all - rules.length - facts.length;
  return ['[내 기억 · 지난 일에서 사용자가 승인한 것]', rules.length && `늘 지킬 규칙. 배정에 없어도 지킨다. 배정이나 확인 항목과 어긋나면 고치기 전에 ask_up 으로 묻는다:\n${rules.join('\n')}`, facts.length && `이번 일과 관련된 사실:\n${facts.join('\n')}`,
    [...rules, ...facts].some((text) => text.startsWith('- 낡음')) && '낡음은 지금 코드에서 근거를 찾을 수 없는 것이다. 믿지 말고 코드를 본다.',
    left > 0 && `${left}개가 더 있다. 필요하면 find_memory 로 찾는다.`].filter(Boolean).join('\n');
}

// 오너가 배정을 쓸 때 알아야 할 이 담당의 규칙. 낡은 것은 뺀다
export const ruleTexts = (profile) => fit(profile.rule.filter((item) => !staleWhy(profile.root, item)).map((item) => item.text), OWNER_LIMIT);

export function findMemory(hub, me, query) {
  if (!me.agent_id) throw new RuleError('담당만 쓸 수 있습니다');
  const profile = profileOf(hub, hub.store.get('agents', me.agent_id));
  const wanted = grams(query);
  const found = [...profile.rule, ...profile.fact].map((item) => ({ item, score: likeness(wanted, `${item.text} ${item.where.join(' ')}`) })).filter((entry) => entry.score >= RELATED).sort((a, b) => b.score - a.score).slice(0, 10);
  return found.length ? found.map((entry) => line(profile.root, entry.item)).join('\n') : '맞는 기억이 없습니다';
}
export const hasMemory = (hub, agentId) => { const { rule, fact } = profileOf(hub, hub.store.get('agents', agentId)); return rule.length + fact.length > 0; };

// 설정 화면에 보일 것
export const profileView = (hub, agent) => {
  const { id, project_id: projectId, name, area, paths, file, root, rule, fact } = profileOf(hub, agent);
  const show = (item) => ({ text: item.text, where: item.where, stale: staleWhy(root, item) });
  return { id, projectId, name: callAgent(name), area, paths, file: hub.profiles.full(file), sections: [{ title: SECTION.rule, items: rule.map(show) }, { title: SECTION.fact, items: fact.map(show) }] };
};
