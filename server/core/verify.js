// 검증(4장). 파일을 고친 문제를 오너가 보고하면 허브가 그 보고를 들고 검증자를 한 번 돌린다.
// 지적이 없으면 들고 있던 보고가 그대로 나가고, 있으면 오너에게 돌려보내 담당이 한 번 고친다. 남은 지적은 허브가 사용자 질문으로 바꾼다.
import { danger, forbidden, shellWrite } from '../shared/commands.js';
import { unifiedDiff } from '../shared/line-diff.js';
import { descendantsOf, move, projectOf, rootOf } from './states.js';
import { hasUrgent, pending, post, wake } from './inbox.js';
import { modelFor } from './models.js';
import { fileDiff, netChanges } from './diff.js';
import { lastReport } from './evidence.js';
import { addItem, openItems, settleItem } from './questions.js';
import { finalizeReport } from './reporting.js';

const DIFF_LIMIT = 24_000;
const FILE_LIMIT = 8_000;
const MAX_COMMANDS = 10;

export const lastVerification = (hub, issueId) => hub.store.one('SELECT * FROM verifications WHERE issue_id = ? ORDER BY id DESC LIMIT 1', issueId);
export const verificationOf = (hub, assignmentId) => hub.store.one('SELECT * FROM verifications WHERE assignment_id = ?', assignmentId);

// 사용자가 새로 시킨 말. 승인이나 질문의 답은 새 일로 보지 않는다
const lastWord = (hub, issueId) => hub.store.one(`SELECT max(id) AS id FROM messages WHERE issue_id = ? AND sender = 'user'
  AND json_extract(meta_json, '$.approvalId') IS NULL AND json_extract(meta_json, '$.answers') IS NULL`, issueId).id ?? 0;

// ── 돌리기 ── 돌리기로 했으면 true. 사용자의 말 하나에 한 번만 돈다
export function verifyFirst(hub, run, owner) {
  const issue = hub.store.get('issues', owner.issue_id);
  const last = lastVerification(hub, issue.id);
  const word = lastWord(hub, issue.id);
  if (run.report.result === 'blocked' || (last && last.message_id >= word) || hasUrgent(pending(hub, owner.id))) return false;
  const rows = netChanges(hub, issue.id).flatMap((entry) => entry.rows);
  if (!rows.some((row) => row.id > (last?.upto ?? 0)) || !modelFor(hub, issue, { role: 'verifier' })) return false;
  const now = hub.now();
  const id = hub.store.insert('assignments', {
    issue_id: issue.id, parent_id: owner.id, role: 'verifier', name: '검증자', goal: '요청한 규칙을 지켰는지 따로 확인한다', rules: issue.rules.map((rule) => rule.id),
    read_only: 1, ready_at: now, created_at: now, updated_at: now,
  });
  post(hub, id, 'assign');
  hub.store.insert('verifications', { issue_id: issue.id, assignment_id: id, run_id: run.id, upto: Math.max(...rows.map((row) => row.id)), message_id: word, created_at: now });
  move(hub, owner.id, 'waiting_children', { nudges: 0 });
  return true;
}

// ── 검증자에게 주는 것 ── 규칙, 바뀐 내용, 확인 명령의 결과뿐이다. 누가 무엇이라고 보고했는지는 주지 않는다
export function verifierText(hub, issue, ruleLines) {
  const parts = [];
  const left = [];
  let size = 0;
  for (const { path, before, after, state, rows } of netChanges(hub, issue.id)) {
    const kind = before === null ? '새 파일' : after === null ? '지움' : '고침';
    const head = `${path} (${kind}${rows.some((row) => row.outside) ? ', 배정한 경로 밖' : ''})`;
    const view = state === 'lost' ? { why: '바뀌기 전 내용이 없음' } : fileDiff(hub, issue.id, path);
    if (view.why) { left.push(`${head}: ${view.why}`); continue; }
    const text = unifiedDiff(view.before ?? '', view.after ?? '');
    const shown = text.length > FILE_LIMIT ? `${text.slice(0, FILE_LIMIT)}\n… 뒤는 파일을 직접 읽는다` : text;
    if (size + shown.length > DIFF_LIMIT) { left.push(head); continue; }
    size += shown.length;
    parts.push(`--- ${head}\n${shown}`);
  }
  return [`[규칙]\n${ruleLines.join('\n')}`, `[바뀐 내용]\n${parts.join('\n\n')}`, left.length && `[내용을 싣지 못한 변경 · 파일을 직접 읽는다]\n${left.join('\n')}`].filter(Boolean).join('\n\n');
}

// 허브가 다시 돌릴 확인 명령. 실제로 돌린 기록이 있는 것만 고르고, 사용자 확인이 필요한 명령은 뺀다
export function verifierCommands(hub, issue) {
  const root = projectOf(hub, issue.id).path;
  const list = new Map();
  for (const item of descendantsOf(hub, rootOf(hub, issue.id).id)) {
    if (item.status !== 'accepted' || item.role === 'verifier') continue;
    for (const { command, level, reason } of lastReport(hub, item.id)?.checks ?? []) {
      if (!command || (level === '판단' && !reason?.startsWith('실제 종료 코드')) || /^mcp__/.test(command)) continue;
      if (forbidden(command) || danger(command, root) || shellWrite(command)) continue;
      list.set(command, { command, shell: item.provider === 'codex' ? 'powershell' : 'bash' });
    }
  }
  return [...list.values()].slice(0, MAX_COMMANDS);
}

// ── 끝났을 때 ──
const findingText = ({ rule, file, what, repro }) => [rule && `${rule}`, file, what].filter(Boolean).join(' · ') + (repro ? ` (재현: ${repro})` : '');

export function finishVerifier(hub, run, verifier) {
  const { rules, findings } = run.report;
  const kept = (value) => rules.filter((rule) => rule.kept === value).map((rule) => rule.id);
  const summary = [findings.length ? `지적 ${findings.length}개` : '지적 없음', kept('yes').length && `지킴 ${kept('yes').join(', ')}`, kept('unknown').length && `읽어서는 알 수 없음 ${kept('unknown').join(', ')}`].filter(Boolean).join(' · ');
  hub.store.insert('reports', { assignment_id: verifier.id, run_id: run.id, result: 'done', summary, body: run.report, level: '판단', files: { changed: [], outside: [], unreported: [], unfounded: [] }, created_at: hub.now() });
  for (const finding of findings) addItem(hub, verifier, 'finding', { text: findingText(finding) }, verifier.parent_id);
  move(hub, verifier.id, 'reported', { nudges: 0 });
  move(hub, verifier.id, 'accepted');
  release(hub, verifier, findings.length ? 'found' : 'clean');
}

// 검증자가 멈추거나 실패하면 검증 없이 보고를 내보낸다. 그 사실은 결과에 보인다
export const skipVerifier = (hub, verifier, reason) => release(hub, verifier, 'skipped', reason);

function release(hub, verifier, status, reason = null) {
  const verification = verificationOf(hub, verifier.id);
  hub.store.update('verifications', verification.id, { status, reason });
  const owner = hub.store.get('assignments', verifier.parent_id);
  const held = hub.store.one('SELECT * FROM runs WHERE assignment_id = ? ORDER BY id DESC LIMIT 1', owner.id);
  // 그사이 사용자가 말을 걸어 오너가 다시 일했으면 들고 있던 보고는 버린다
  if (status !== 'found' && owner.status === 'waiting_children' && held.id === verification.run_id) { finalizeReport(hub, held, owner); return; }
  if (owner.status === 'cancelled') return;
  post(hub, owner.id, 'verified', { id: verifier.id });
  wake(hub, owner.id);
}

export function verifiedText(hub, verifierId) {
  const { status, reason } = verificationOf(hub, verifierId);
  if (status !== 'found') return `[검증 결과 #${verifierId}] ${status === 'clean' ? '지적 없음.' : `검증하지 못함: ${reason}.`} 일이 끝났으면 report 를 부른다.`;
  const items = openItems(hub, verifierId);
  return `[검증 결과 #${verifierId} · 지적 ${items.length}개]\n${items.map((item) => `- V${item.id} ${item.text}`).join('\n')}
맞는 지적은 맡았던 담당에게 delegate 로 한 번 고치게 하고, 받아들인 뒤 report 의 resolved 에 V 번호와 무엇으로 고쳤는지 적는다.
틀렸다고 보거나 고치지 못한 지적은 resolved 에 넣지 않고 그대로 report 한다. 허브가 사용자에게 묻는다. 검증은 다시 돌지 않는다.`;
}

// 고친 것이 있어야 지적을 풀 수 있다. 말로만 푸는 것은 받지 않는다
export function canSettleFinding(hub, item) {
  const { upto } = verificationOf(hub, item.from_id);
  return netChanges(hub, item.issue_id).some((entry) => entry.rows.some((row) => row.id > upto));
}

// 오너의 보고가 나갈 때 남은 지적을 사용자 질문으로 바꾼다
export function askLeftFindings(hub, owner) {
  for (const item of openItems(hub, owner.id, { below: true }).filter((entry) => entry.kind === 'finding')) {
    settleItem(hub, item, '사용자에게 물음', '허브');
    addItem(hub, owner, 'question', { text: `검증자의 지적을 고칠까요? ${item.text}`, why: '검증에서 나왔지만 고치지 않고 남은 것입니다.', options: ['고쳐 주세요', '그대로 둡니다'] }, null);
  }
}

// 이 보고에 붙일 검증. 앞의 보고에 이미 붙은 것은 다시 붙이지 않는다
export function verificationFor(hub, issueId) {
  const last = lastVerification(hub, issueId);
  return last && last.status !== 'running' && !hub.store.one('SELECT id FROM reports WHERE verification_id = ?', last.id) ? last.id : null;
}

// 결과 아래의 작은 표시
export function verificationView(hub, id) {
  if (!id) return null;
  const { status, reason, assignment_id: assignmentId } = hub.store.get('verifications', id);
  const count = hub.store.one("SELECT count(*) AS n FROM questions WHERE from_id = ? AND kind = 'finding'", assignmentId).n;
  const asked = hub.store.one("SELECT count(*) AS n FROM questions WHERE from_id = ? AND kind = 'finding' AND answered_by = '허브'", assignmentId).n;
  const text = { clean: '검증자가 규칙을 하나씩 확인했고 지적이 없었습니다', found: `지적 ${count}개 중 ${count - asked}개를 고쳤습니다${asked ? `. ${asked}개는 질문으로 올렸습니다` : ''}`, skipped: reason }[status];
  return { assignmentId, done: status !== 'skipped', text };
}
