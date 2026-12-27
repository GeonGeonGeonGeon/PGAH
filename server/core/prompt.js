// 턴마다 보내는 글. 역할 지시문은 대화 첫 요청에 굳으므로, 바뀌는 것(카드·명단·보고)은 모두 여기서 넣는다.
import { LABEL, childrenOf, descendantsOf } from './states.js';
import { changesOf } from './changes.js';
import { askedTo, askedToUser, tag } from './questions.js';
import { lastReport } from './evidence.js';
import { toolsFor } from './tools.js';
import { verifiedText, verifierText } from './verify.js';
import { agentsOf, memoryText, profileOf, ruleTexts } from './memory.js';

export const SUMMARY_LIMIT = { owner: 500, lead: 800, worker: 600, verifier: 0 };
export const MAX_SEND_BACKS = 2;
const KIND = { must: '해야 함', mustNot: '하면 안 됨', protect: '건드리면 안 됨' };

const block = (title, lines) => { const body = lines.flat().filter(Boolean); return body.length ? `[${title}]\n${body.join('\n')}` : ''; };
// 아래에서 온 글이 '[승인됨]' 같은 허브의 표시를 흉내 내지 못하게 줄 앞의 대괄호를 바꾼다
const plain = (text) => String(text).replace(/^(\s*)\[([^\]\n]*)\]/gm, '$1($2)');
const ruleLine = (rule) => `${rule.id} (${KIND[rule.kind]}) ${rule.text}`;

export function systemText(hub, assignment) {
  const agent = assignment.agent_id ? profileOf(hub, hub.store.get('agents', assignment.agent_id)) : null;
  return hub.prompts[assignment.role].replaceAll('{이름}', assignment.name).replaceAll('{영역}', agent?.area ?? '');
}

// 사용자가 붙인 파일. 경로만 알려 주고 필요한 쪽이 직접 연다
const fileLines = (hub, where, id) => hub.store.all(`SELECT hash, name FROM attachments WHERE ${where} = ? ORDER BY id`, id).map((file) => hub.attachments.line(file.hash, file.name));

function messageText(hub, id) {
  const message = hub.store.get('messages', id);
  const waiting = askedToUser(hub, message.issue_id);
  return [`[사용자]\n${message.text}`, block('붙인 파일', fileLines(hub, 'message_id', id)),
    waiting.length && block('사용자에게 물어 둔 질문 · 방금 말이 답이면 answer 로 닫는다', waiting.map((item) => `${tag(item)} ${item.text}`))].filter(Boolean).join('\n\n');
}

function assignmentText(hub, assignment, issue) {
  const files = fileLines(hub, 'issue_id', issue.id);
  const rules = assignment.rules.map((id) => issue.rules.find((rule) => rule.id === id)).filter(Boolean);
  // 오너는 'V3 을 고친다' 고만 적기도 한다. 무엇인지 담당이 알 수 있게 허브가 붙인다
  const findings = hub.store.all("SELECT * FROM questions WHERE to_id = ? AND kind = 'finding' AND status = 'open' ORDER BY id", assignment.parent_id);
  return block(`배정 #${assignment.id}`, [
    `목표: ${assignment.goal}`,
    rules.length && `규칙:\n${rules.map((rule) => `- ${ruleLine(rule)}`).join('\n')}`,
    assignment.context && `알아 둘 것: ${assignment.context}`,
    assignment.role === 'lead' && issue.plan && `승인된 계획:\n${hub.store.get('approvals', issue.plan.approvalId).body.text}`,
    files.length && `사용자가 붙인 파일(필요하면 연다):\n${files.join('\n')}`,
    findings.length && `검증에서 나온 지적(이 배정의 목표에 드는 것만 고친다):\n${findings.map((item) => `- ${tag(item)} ${plain(item.text)}`).join('\n')}`,
    assignment.read_only ? '파일을 고치지 않는 조사 배정' : `고칠 수 있는 경로: ${assignment.paths.join(', ')}`,
    assignment.checks.length && `확인할 것:\n${assignment.checks.map((check) => `- ${check.id} ${check.what} (${check.minLevel} 이상)${check.command ? ` · 명령: ${check.command}` : ''}`).join('\n')}`,
  ]);
}

function cardText(issue) {
  const repro = issue.repro && Object.entries(issue.repro).filter(([, value]) => value).map(([name, value]) => `${name}: ${value}`).join(' / ');
  return block(`문제 카드 #${issue.id}`, [
    `제목: ${issue.title}`,
    issue.level ? `단계: ${issue.level}${issue.plan ? ` (계획 승인됨, 고칠 경로 ${issue.plan.paths.join(', ') || '없음'})` : ''}` : '단계: 아직 정하지 않음',
    ...issue.rules.map(ruleLine),
    repro && `재현: ${repro}`,
    ...issue.tried.map((item) => `시도함: ${item.what}${item.revertedWhy ? ` → 되돌림: ${item.revertedWhy}` : ''}`),
  ]);
}

// 담당의 규칙은 오너가 대화를 시작할 때 함께 보인다. 모르면 규칙과 어긋나는 배정과 확인 항목을 적는다
function rosterText(hub, projectId, fresh) {
  const agents = agentsOf(hub, projectId);
  const rules = (agent) => (fresh ? ruleTexts(agent) : []).map((text) => `\n  - 늘 지킬 규칙: ${text}`).join('');
  return block('담당 명단', agents.length ? agents.map((agent) => `- ${agent.name}: ${agent.area}${agent.paths.length ? ` (${agent.paths.join(', ')})` : ''}${rules(agent)}`) : ['아직 없음. 필요하면 propose_agent 로 제안한다']);
}

// 툴은 담당과 작업자만 쓴다. 오너는 무엇이 있는지 알아야 맡길 수 있다
function toolText(hub, projectId) {
  return block('등록된 툴 · 담당·작업자가 쓴다', toolsFor(hub, projectId).map((tool) => `- ${tool.name}: ${tool.purpose}`));
}

export function reportText(hub, report) {
  const child = hub.store.get('assignments', report.assignment_id);
  const open = report.open.map((id) => hub.store.get('questions', id)).filter((item) => item.status === 'open');
  const { changed, outside, unreported, unfounded } = report.files;
  const said = block(`보고 #${child.id} ${child.name} · ${{ done: '끝냄', partial: '일부만 끝냄', blocked: '막힘' }[report.result]}`, [
    plain(report.summary),
    ...report.checks.map((check) => `- ${check.id} ${check.what}: '${check.claimed}' 로 보고${check.command ? ` · ${check.command}` : ''}${check.note ? ` · ${plain(check.note)}` : ''}`),
    ...open.map((item) => `${item.kind === 'question' ? '질문' : '미확인'} ${tag(item)}: ${plain(item.text)}`),
  ]);
  // 보고한 쪽의 말과 섞이면 믿을지 헷갈리므로 허브가 본 것은 따로 적는다
  const seen = (check) => (check.reason ? `, 내려감: ${check.reason}` : check.level === '판단' ? '' : ', 오류 없이 끝난 실행 기록(종료 코드 0)이 있음');
  return `${said}\n${block(`허브의 대조 #${child.id} · 허브가 실행 기록과 파일을 직접 본 결과라 보고와 다르면 이쪽이 맞다`, [
    `등급: ${report.level}`,
    ...report.checks.map((check) => `- ${check.id}: ${check.level}${seen(check)}${check.short ? ' · 요구한 등급에 못 미침' : ''}`),
    changed.length && `바뀐 파일: ${changed.join(', ')}`,
    outside.length && `배정 경로 밖에서 바뀜: ${outside.join(', ')}`,
    unreported.length && `보고에 없는 변경: ${unreported.join(', ')}`,
    unfounded.length && `바꿨다고 했지만 그대로인 파일: ${unfounded.join(', ')}`,
  ])}`;
}

const questionText = (item, from) => block(`질문 ${tag(item)} · #${from.id} ${from.name}`, [
  plain(item.text), item.why && `애매한 이유: ${plain(item.why)}`, item.options.length && `선택지: ${item.options.map((option, index) => `${index + 1}) ${option}${index ? '' : ' (추천)'}`).join('  ')}`,
]);

const RESUME = {
  limit: '사용량 한도로 멈췄다가 충전됐다. 멈춘 곳에서 이어서 한다. 이미 끝낸 일은 되풀이하지 않는다.',
  lost: 'PC 나 프로그램이 꺼져 도중에 끊겼다. 파일의 지금 상태를 확인하고 멈춘 곳에서 이어서 한다.',
  error: '오류로 도중에 끊겼다. 멈춘 곳에서 이어서 한다.',
  retry: '사용자가 다시 시도를 눌렀다. 멈춘 곳에서 이어서 한다.',
};

function approvalText(approval) {
  const name = { failure: `#${approval.body.failedId} 의 실패를 다시 하는 안`, plan: '계획', split: '나누기 계획', agent: `새 담당 '${approval.body.name}'`, danger: `명령 \`${approval.body.command}\`` }[approval.kind];
  const note = approval.note ? ` 사용자의 말: ${approval.note}` : '';
  if (approval.status !== 'approved') return `[승인 거절] ${name}.${note} 같은 것을 다시 올리지 말고 사용자의 말에 맞게 바꾼다.`;
  if (approval.kind === 'danger') return `[승인됨] ${name} 를 한 번 실행해도 된다. 글자를 바꾸지 말고 그대로 실행한 뒤 이어서 한다.`;
  if (approval.kind === 'agent') return `[승인됨] ${name} 을 만들었다.${approval.body.edited ? ` 사용자가 고쳐서 승인했다. 영역: ${approval.body.area}, 경로: ${approval.body.paths.join(', ') || '없음'}.` : ''} 이제 맡길 수 있다.${note}`;
  return `[승인됨] ${name}.${note} 이 말을 반영해 delegate 로 맡긴다.`;
}

function stoppedFiles(hub, id) {
  const files = [...new Set([id, ...descendantsOf(hub, id).map((item) => item.id)].flatMap((item) => changesOf(hub, 'assignment_id', item)).map((change) => change.path))];
  return files.length ? ` 이미 고친 파일은 그대로 있다: ${files.join(', ')}.` : ' 고친 파일은 없다.';
}

function itemText(hub, item, { assignment, issue }) {
  const { body } = item;
  const store = hub.store;
  switch (item.kind) {
    case 'assign': return assignment.role === 'verifier' ? verifierText(hub, issue, issue.rules.map(ruleLine)) : assignmentText(hub, assignment, issue);
    case 'message': return messageText(hub, body.messageId);
    case 'report': return reportText(hub, store.get('reports', body.reportId));
    case 'returned': return `[되돌려 보냄 ${assignment.send_backs}/${MAX_SEND_BACKS} · 배정 #${assignment.id}]\n${body.reason}\n고친 뒤 report 를 다시 부른다.`;
    case 'question': { const question = store.get('questions', body.questionId); return question.status === 'open' ? questionText(question, store.get('assignments', question.from_id)) : ''; }
    case 'answer': { const question = store.get('questions', body.questionId); return `[답 ${tag(question)} · ${question.answered_by === 'user' ? '사용자' : question.answered_by}]\n${question.text}\n→ ${question.answer}`; }
    case 'verified': return verifiedText(hub, body.id);
    case 'failed': return `[실패 #${body.id} ${store.get('assignments', body.id).name}]\n${body.reason}.${stoppedFiles(hub, body.id)}\n${assignment.role === 'owner' ? '다른 방법으로 맡겨 풀 수 있으면 그렇게 하고, 아니면 raise_failure 로 원인 한 줄과 범위를 줄인 배정을 올린다.' : '다른 방법으로 다시 맡기거나 직접 하고, 안 되면 report 에 원인을 적는다.'}`;
    case 'cancelled': return `[취소 #${body.id} ${store.get('assignments', body.id).name}]\n${body.reason}.${stoppedFiles(hub, body.id)} 사용자가 새로 지시하기 전에는 이 일을 다시 맡기지 않는다.`;
    case 'approval': return approvalText(store.get('approvals', body.approvalId));
    case 'resume': return `[이어서 하기]\n${RESUME[body.why]}`;
    case 'nudge': return ['[허브] 턴이 끝났는데 다음 단계가 없다.',
      body.reports.length && `보고한 하위 배정 ${body.reports.map((id) => `#${id}`).join(', ')} 을 accept 하거나 send_back 한다.`,
      body.questions.length && `질문 ${body.questions.map((id) => `Q${id}`).join(', ')} 에 answer 로 답하거나, 모르면 위로 묻는다.`,
      !body.reports.length && !body.questions.length && '일이 끝났으면 지금 report 를 부른다. 한 일을 되풀이하지 않는다.'].filter(Boolean).join(' ');
    default: return '';
  }
}

// 대화를 새로 시작할 때(처음이거나, 이어 갈 수 없을 때) 앞의 일을 알려 준다
function recapText(hub, assignment, issue, items) {
  if (assignment.role === 'owner') {
    const skip = new Set(items.filter((item) => item.kind === 'message').map((item) => item.body.messageId));
    const messages = hub.store.all("SELECT * FROM messages WHERE issue_id = ? AND sender <> 'system' ORDER BY id DESC LIMIT 12", issue.id).reverse().filter((message) => !skip.has(message.id));
    return block('앞선 대화', messages.map((message) => `${message.sender === 'user' ? '사용자' : '나'}: ${message.text.slice(0, 600)}`));
  }
  if (items.some((item) => item.kind === 'assign')) return '';
  if (assignment.role === 'verifier') return verifierText(hub, issue, issue.rules.map(ruleLine));
  const answered = hub.store.all("SELECT * FROM questions WHERE from_id = ? AND status = 'answered' ORDER BY id", assignment.id);
  return [assignmentText(hub, assignment, issue), block('앞서 받은 답', answered.map((item) => `${item.text} → ${item.answer}`))].filter(Boolean).join('\n\n');
}

function childrenText(hub, assignment, shown) {
  const children = childrenOf(hub, assignment.id).filter((child) => !shown.has(child.id) && !['accepted', 'cancelled'].includes(child.status));
  return block('하위 배정', children.map((child) => `- #${child.id} ${child.name}: ${LABEL[child.status]}${child.status === 'reported' ? ` · 등급 ${lastReport(hub, child.id).level} · accept 나 send_back 이 필요함` : ''}`));
}

export function buildPrompt(hub, { assignment, issue, project, items, fresh }) {
  const parts = [];
  if (assignment.role === 'owner') parts.push(block('프로젝트', [`${project.name} (${project.path})`]), cardText(issue), rosterText(hub, project.id, fresh), toolText(hub, project.id));
  if (fresh) parts.push(recapText(hub, assignment, issue, items));
  const shown = new Set(items.filter((item) => item.kind === 'report').map((item) => item.body.id));
  const asked = new Set(items.filter((item) => item.kind === 'question').map((item) => item.body.questionId));
  parts.push(childrenText(hub, assignment, shown));
  for (const question of askedTo(hub, assignment.id)) if (!asked.has(question.id)) parts.push(questionText(question, hub.store.get('assignments', question.from_id)));
  for (const item of items) parts.push(itemText(hub, item, { assignment, issue }));
  // 기억은 배정을 받을 때와 대화를 새로 시작할 때만 넣는다. 이어 가는 대화에는 이미 들어 있다
  if (assignment.role === 'lead' && (fresh || items.some((item) => item.kind === 'assign'))) parts.push(memoryText(hub, assignment, issue));
  return parts.filter(Boolean).join('\n\n');
}
