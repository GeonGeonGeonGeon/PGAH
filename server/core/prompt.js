// 턴마다 보내는 글. 역할 지시문은 대화 첫 요청에 굳으므로, 바뀌는 것(카드·명단·보고)은 모두 여기서 넣는다.
import { LABEL, childrenOf, descendantsOf, isActive } from './states.js';
import { isAfter } from './after.js';
import { heldBack, mergeText } from './landing.js';
import { placeText } from './workcopies.js';
import { askedTo, askedToUser, tag } from './questions.js';
import { lastReport } from './evidence.js';
import { STAYED, leftOf } from './issues.js';
import { toolsFor } from './tools.js';
import { verifiedText, verifierText } from './verify.js';
import { agentsOf, memoryText, profileOf, rosterRules } from './memory.js';
import { besideText, seatsText } from './seats.js';
import { keptText, unheardText } from './keep.js';
import { briefText } from './overview.js';
import { askText, startText } from './restart.js';

export const SUMMARY_LIMIT = { owner: 300, lead: 800, worker: 600, verifier: 0 };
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
const fileLines = (hub, where, id) => hub.store.all(`SELECT hash, name FROM attachments WHERE ${where} = ? AND message_id IN (SELECT id FROM messages WHERE ${STAYED}) ORDER BY id`, id).map((file) => hub.attachments.line(file.hash, file.name));

// 떼어 낸 말이면 어디서 왔는지와 앞 오너가 덧붙인 것. 그 대화를 모르면 "그 버튼" 이 무엇인지 알 수 없다
function splitText(hub, { id, meta }) {
  if (!meta?.splitFrom) return '';
  return block('떼어 낸 말', [`M${id}: #${meta.splitFrom[0]} '${hub.store.get('issues', meta.splitFrom[0]).title}' 에서 일하는 중에 온 말을 따로 할 일로 보고 떼어 냈다. 그쪽 일은 그쪽에서 이어지니 이 말만 처리하고, 그쪽으로 되돌려 옮기지 않는다`,
    meta.context && `그쪽 오너가 덧붙인 것: ${plain(meta.context)}`]);
}

// 말마다 번호를 붙인다. 오너가 이 번호로 떼어 낸다
function messageText(hub, id) {
  const message = hub.store.get('messages', id);
  if (!leftOf(message)) return `[사용자 · M${id}]\n(새 문제 #${message.meta.splitTo.join(', #')} 로 떼어 낸 말. 여기서는 처리하지 않는다)`;
  const waiting = askedToUser(hub, message.issue_id);
  return [`[사용자 · M${id}]\n${leftOf(message)}`, block('붙인 파일', fileLines(hub, 'message_id', id)),
    splitText(hub, message),
    waiting.length && block('사용자에게 물어 둔 질문 · 방금 말이 답이면 answer 로 닫는다', waiting.map((item) => `${tag(item)} ${item.text}`))].filter(Boolean).join('\n\n');
}

// 이 배정이 따르는 계획. 뒤에 다른 계획이 시작돼도 바뀌지 않는다. planId 는 배정을 만들 때 적는다(hub.js). 앞 버전이 만든 배정에는 없다
function planText(hub, assignment, issue) {
  const given = hub.store.one("SELECT body_json FROM inbox WHERE assignment_id = ? AND kind = 'assign' ORDER BY id LIMIT 1", assignment.id);
  const plan = hub.store.get('approvals', given?.body.planId ?? issue.plan.approvalId);
  return `${plan.status === 'approved' ? '승인된 계획' : '계획'}:\n${plan.body.text}`;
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
    assignment.role === 'lead' && issue.plan && planText(hub, assignment, issue),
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
    issue.level ? `단계: ${issue.level}${issue.plan ? ` (계획 ${issue.plan.auto ? '시작함' : '승인됨'}, 고칠 경로 ${issue.plan.paths.join(', ') || '없음'})` : ''}` : '단계: 아직 정하지 않음',
    ...issue.rules.map(ruleLine),
    repro && `재현: ${repro}`,
    ...issue.tried.map((item) => `시도함: ${item.what}${item.revertedWhy ? ` → 되돌림: ${item.revertedWhy}` : ''}`),
  ]);
}

// 담당의 규칙은 오너가 대화를 시작할 때 함께 보인다. 모르면 규칙과 어긋나는 배정과 확인 항목을 적는다. 여럿이 함께 갖는 규칙은 갖는 담당끼리 묶어 한 번만 적는다
function rosterText(hub, projectId, fresh) {
  const agents = agentsOf(hub, projectId);
  const { shared, own } = fresh ? rosterRules(agents) : { shared: [], own: new Map() };
  const rules = (agent) => (own.get(agent.id) ?? []).map((text) => `\n  - 늘 지킬 규칙: ${text}`).join('');
  const groups = new Map();
  for (const { text, names } of shared) groups.set(names.join(', '), [...(groups.get(names.join(', ')) ?? []), text]);
  const together = [...groups].map(([names, texts]) => `- ${names} 담당이 함께 늘 지킬 규칙:${texts.map((text) => `\n  - ${text}`).join('')}`);
  return block('담당 명단', agents.length ? [...agents.map((agent) => `- ${agent.name}: ${agent.area}${agent.paths.length ? ` (${agent.paths.join(', ')})` : ''}${rules(agent)}`), ...together] : ['아직 없음. 필요하면 propose_agent 로 만든다']);
}

// 툴은 담당과 작업자만 쓴다. 오너는 무엇이 있는지 알아야 맡길 수 있다
function toolText(hub, projectId) {
  return block('등록된 툴 · 담당·작업자가 쓴다', toolsFor(hub, projectId).map((tool) => `- ${tool.name}: ${tool.purpose}`));
}

// 제 사본에서 일한 담당의 보고. 원본에 들어갔는지는 허브만 안다
function landedLines({ merged, unmerged }) {
  if (unmerged) return [`프로젝트 폴더에 ${unmerged.written ? '다 합치지 못함' : '합치지 않음'}: ${unmerged.why}. 고친 것은 이 배정의 사본에 남아 있다. 바뀐 파일이라고 적힌 것도 프로젝트 폴더에는 ${unmerged.written?.length ? `${unmerged.written.join(', ')} 만 들어갔다` : '없다'}. 이어서 하게 하려면 send_back 한다`];
  if (!merged) return [];
  return [`제 사본에서 고친 것을 허브가 프로젝트 폴더에 합쳤다${merged.again ? `. 그사이 바뀐 다른 작업의 내용과 합친 뒤 ${merged.again.length ? `확인 명령을 다시 돌려 통과했다: ${merged.again.join(' / ')}` : '다시 돌려 볼 확인 명령은 없었다'}` : ''}`,
    merged.unnamed && `이름의 대소문자를 바꾸지 못한 것(내용은 들어감): ${merged.unnamed.join(', ')}`,
    merged.outside && `실행한 폴더 밖이라 합치지 않은 변경: ${merged.outside.join(', ')}`];
}

export function reportText(hub, report) {
  const child = hub.store.get('assignments', report.assignment_id);
  const open = report.open.map((id) => hub.store.get('questions', id)).filter((item) => item.status === 'open');
  const { changed, outside, unsure = [], unreported, unfounded, unmerged } = report.files;
  const { afterRestart } = report.body;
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
    unsure.length && `함께 돈 다른 배정이 바꿨을 수도 있음(누구의 것인지 확실하지 않음): ${unsure.join(', ')}`,
    unreported.length && `보고에 없는 변경: ${unreported.join(', ')}`,
    unfounded.length && `바꿨다고 했지만 그대로인 파일: ${unfounded.join(', ')}`,
    ...landedLines(report.files),
  ])}${afterRestart ? `\n${askText(child.id, { why: plain(afterRestart.why), todo: plain(afterRestart.todo) }, unmerged)}` : ''}`;
}

const questionText = (item, from) => block(`질문 ${tag(item)} · #${from.id} ${from.name}`, [
  plain(item.text), item.why && `애매한 이유: ${plain(item.why)}`, item.options.length && `선택지: ${item.options.map((option, index) => `${index + 1}) ${option}${index ? '' : ' (추천)'}`).join('  ')}`,
]);

const RESUME = {
  limit: '사용량 한도로 멈췄다가 충전됐다. 멈춘 곳에서 이어서 한다. 이미 끝낸 일은 되풀이하지 않는다.',
  lost: 'PC 나 프로그램이 꺼져 도중에 끊겼다. 파일의 지금 상태를 확인하고 멈춘 곳에서 이어서 한다.',
  network: '인터넷이 끊겨 멈췄다가 다시 시작한다. 멈춘 곳에서 이어서 한다. 이미 끝낸 일은 되풀이하지 않는다.',
  service: 'AI 서비스 오류로 멈췄다가 다시 시작한다. 멈춘 곳에서 이어서 한다. 이미 끝낸 일은 되풀이하지 않는다.',
  login: '로그인이 풀려 멈췄다가 다시 시작한다. 멈춘 곳에서 이어서 한다. 이미 끝낸 일은 되풀이하지 않는다.',
  error: '오류로 도중에 끊겼다. 멈춘 곳에서 이어서 한다.',
  retry: '사용자가 다시 시도를 눌렀다. 멈춘 곳에서 이어서 한다.',
  rerun: '오너가 이 배정을 다시 실행시켰다. 파일의 지금 상태를 확인하고 멈춘 곳에서 이어서 한다. 함께 멈춘 작업자의 일은 되살아나지 않으니, 남았으면 다시 나누거나 직접 한다.',
};

// 오너가 배정을 고쳤을 때 그 배정에 전하는 글. told 는 이번 글에 고친 배정 내용이 이미 들어 있다는 뜻이다
function editedText(hub, { why, names }, { assignment, issue, told }) {
  return [`[배정이 바뀜 #${assignment.id}]\n오너가 이 배정의 ${names.join(', ')}을(를) 고쳤다. 까닭: ${why}\n앞에서 받은 내용 대신 ${told ? '위의' : '아래'} 배정을 따른다. 앞서 보고했어도 이 내용으로 다시 보고한다. 답을 기다리던 위험 명령은 거뒀을 수 있으니, 아직 필요하면 다시 실행해 확인받는다.${stoppedFiles(hub, assignment.id)}`,
    !told && assignmentText(hub, assignment, issue)].filter(Boolean).join('\n\n');
}

// 멈췄다는 소식. 전하기 전에 다시 실행시켰으면 틀린 말이 되므로 뺀다
function cancelledText(hub, { id, reason, note }) {
  const target = hub.store.get('assignments', id);
  // 담당은 이미 실패했고 남은 작업자만 멈춘 소식(control.js 의 announceOrphans)
  if (note) {
    const told = hub.store.get('messages', note);
    if (target.status !== 'failed' || !isAfter(told, target)) return '';
    const workers = told.meta.workers.map((item) => `#${item} ${hub.store.get('assignments', item).name}`).join(', ');
    return `[취소 #${id} ${target.name}]\n이미 실패한 배정 #${id} ${target.name} 의 남은 작업자 ${workers} 의 일도 멈췄다. ${reason}.${stoppedFiles(hub, id)} 사용자가 새로 지시하기 전에는 이 일을 다시 맡기지 않는다.${unheardText(hub, id)}`;
  }
  if (target.status !== 'cancelled') return '';
  return `[취소 #${id} ${target.name}]\n${reason}.${stoppedFiles(hub, id)} ${target.cancelled_by === 'owner' ? '오너가 멈춘 일이니 그대로 다시 맡기거나 이어서 하지 않는다. 까닭에 맞춰 나머지를 하고, 꼭 필요하면 ask_up 으로 묻는다.' : '사용자가 새로 지시하기 전에는 이 일을 다시 맡기지 않는다.'}${unheardText(hub, id)}`;
}

// 사용자가 시켜서 다른 문제의 오너가 이 문제의 배정을 바꿨다는 소식. 그 뒤에 또 바뀌었으면 지금과 맞지 않으므로 뺀다
function outsideText(hub, { id, what, why, from }) {
  const target = hub.store.get('assignments', id);
  if (what === 'stop' && target.status !== 'cancelled') return '';
  if (what === 'rerun' && target.status === 'cancelled') return '';
  const did = { stop: '멈췄다', edit: '고쳤다', rerun: '다시 실행시켰다' }[what];
  const next = {
    stop: '사용자가 새로 지시하기 전에는 이 일을 다시 맡기거나 실행하지 않는다.',
    edit: `지금 목표: ${target.goal}\n사용자가 시킨 것이니 되돌리지 않는다. 보고가 오면 이 목표에 맞춰 본다.`,
    rerun: `지금 목표: ${target.goal}\n같은 일을 새로 맡기지 말고 보고를 기다린다.`,
  }[what];
  return `[다른 문제에서 바꾼 배정 #${id} ${target.name}]\n사용자의 지시로 문제 #${from} 의 오너가 이 배정을 ${did}. 까닭: ${why}\n${next}`;
}

function approvalText(approval) {
  const name = { failure: `#${approval.body.failedId} 의 실패를 다시 하는 안`, plan: '계획', split: '나누기 계획', agent: `새 담당 '${approval.body.name}'`, danger: `명령 \`${approval.body.command}\`` }[approval.kind];
  const note = approval.note ? ` 사용자의 말: ${approval.note}` : '';
  if (approval.status !== 'approved') return `[승인 거절] ${name}.${note} 같은 것을 다시 올리지 말고 사용자의 말에 맞게 바꾼다.${approval.kind === 'plan' ? ' 위험이 남아 있으면 risk 도 다시 적는다.' : ''}`;
  if (approval.kind === 'danger') return `[승인됨] ${name} 를 한 번 실행해도 된다. 글자를 바꾸지 말고 그대로 실행한 뒤 이어서 한다.`;
  if (approval.kind === 'agent') return `[승인됨] ${name} 을 만들었다.${approval.body.edited ? ` 사용자가 고쳐서 승인했다. 영역: ${approval.body.area}, 경로: ${approval.body.paths.join(', ') || '없음'}.` : ''} 이제 맡길 수 있다.${note}`;
  return `[승인됨] ${name}.${note} 이 말을 반영해 delegate 로 맡긴다.`;
}

function stoppedFiles(hub, id) {
  const all = [hub.store.get('assignments', id), ...descendantsOf(hub, id)];
  const files = [...new Set(all.flatMap((item) => hub.store.all('SELECT path FROM snapshots WHERE assignment_id = ? AND undo_id IS NULL ORDER BY id', item.id)).map((change) => change.path))];
  const apart = [...new Set(all.flatMap((item) => heldBack(hub, item)))];
  return [files.length && ` 이미 고친 파일은 그대로 있다: ${files.join(', ')}.`, apart.length && ` 제 사본에서 고쳤고 프로젝트 폴더에는 합치지 않은 파일이 있다: ${apart.join(', ')}. 이 배정을 다시 실행하면 거기서 이어 한다.`].filter(Boolean).join('') || ' 고친 파일은 없다.';
}

function itemText(hub, item, { assignment, issue, told }) {
  const { body } = item;
  const store = hub.store;
  switch (item.kind) {
    case 'assign': return assignment.role === 'verifier' ? verifierText(hub, issue, issue.rules.map(ruleLine)) : [assignmentText(hub, assignment, issue), body.restart && startText(hub, body.restart)].filter(Boolean).join('\n\n');
    case 'message': return messageText(hub, body.messageId);
    case 'report': return reportText(hub, store.get('reports', body.reportId));
    case 'returned': return `[되돌려 보냄 ${assignment.send_backs}/${MAX_SEND_BACKS} · 배정 #${assignment.id}]\n${body.reason}\n고친 뒤 report 를 다시 부른다.`;
    case 'question': { const question = store.get('questions', body.questionId); return question.status === 'open' ? questionText(question, store.get('assignments', question.from_id)) : ''; }
    case 'answer': { const question = store.get('questions', body.questionId); return `[답 ${tag(question)} · ${question.answered_by === 'user' ? '사용자' : question.answered_by}]\n${question.text}\n→ ${question.answer}`; }
    case 'verified': return verifiedText(hub, body.id);
    case 'failed': return `[실패 #${body.id} ${store.get('assignments', body.id).name}]\n${body.reason}.${stoppedFiles(hub, body.id)}\n${assignment.role === 'owner' ? '잠깐의 문제였으면 rerun_assignment 로 한 번 더 돌리고, 다른 방법으로 맡겨 풀 수 있으면 그렇게 하고, 아니면 raise_failure 로 원인 한 줄과 범위를 줄인 배정을 올린다.' : '다른 방법으로 다시 맡기거나 직접 하고, 안 되면 report 에 원인을 적는다.'}${unheardText(hub, body.id)}`;
    case 'cancelled': return cancelledText(hub, body);
    case 'stopped': return store.get('assignments', body.id).status === 'cancelled' ? `[멈춘 배정 #${body.id} ${store.get('assignments', body.id).name}]\n네가 멈춘 일이 이제 완전히 꺼졌다(${body.reason}).${stoppedFiles(hub, body.id)} 이어서 할 것이 있으면 맡기거나 rerun_assignment 로 다시 실행하고, 없으면 report 로 알린다. 앞에서 report 를 불렀어도 결과가 나가지 않았으니 다시 부른다.${unheardText(hub, body.id)}` : '';
    case 'edited': return editedText(hub, body, { assignment, issue, told });
    case 'order': { const target = store.get('assignments', body.id); return `[작업자의 배정 #${body.id} ${target.name}]\n오너가 이 배정을 ${body.what === 'edit' ? '고쳤다' : '다시 실행시켰다'}. 까닭: ${body.why}\n지금 목표: ${target.goal}\n보고가 오면 이 목표에 맞춰 본다.`; }
    case 'outside': return outsideText(hub, body);
    case 'approval': return approvalText(store.get('approvals', body.approvalId));
    case 'resume': return `[이어서 하기]\n${RESUME[body.why]}${body.reason ? ` 까닭: ${body.reason}` : ''}`;
    case 'seats': return seatsText(body);
    case 'kept': return keptText(hub, body, assignment.id);
    case 'merge': return mergeText(body);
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
    const messages = hub.store.all("SELECT * FROM messages WHERE issue_id = ? AND sender <> 'system' ORDER BY id DESC LIMIT 12", issue.id).reverse().filter((message) => !skip.has(message.id) && leftOf(message));
    const talk = block('앞선 대화', messages.map((message) => `${message.sender === 'user' ? `사용자 · M${message.id}` : '나'}: ${leftOf(message).slice(0, 600)}`));
    // 대화가 길어 떼어 낸 말이 위의 목록에서 밀려나도 덧붙인 것은 전한다
    const split = hub.store.all("SELECT * FROM messages WHERE issue_id = ? AND json_extract(meta_json, '$.splitFrom') IS NOT NULL ORDER BY id", issue.id).filter((message) => !skip.has(message.id) && leftOf(message));
    return [talk, ...split.map((message) => splitText(hub, message))].filter(Boolean).join('\n\n');
  }
  if (items.some((item) => item.kind === 'assign')) return '';
  if (assignment.role === 'verifier') return verifierText(hub, issue, issue.rules.map(ruleLine));
  const answered = hub.store.all("SELECT * FROM questions WHERE from_id = ? AND status = 'answered' ORDER BY id", assignment.id);
  return [assignmentText(hub, assignment, issue), block('앞서 받은 답', answered.map((item) => `${item.text} → ${item.answer}`))].filter(Boolean).join('\n\n');
}

// 오너가 멈춘 것은 다시 실행시킬 수 있으므로, 앞의 대화를 모르는 새 대화에서는 함께 보인다
function childrenText(hub, assignment, shown, fresh) {
  const revivable = (child) => fresh && assignment.role === 'owner' && child.cancelled_by === 'owner';
  const children = childrenOf(hub, assignment.id).filter((child) => !shown.has(child.id) && child.status !== 'accepted' && (child.status !== 'cancelled' || revivable(child)));
  return block('하위 배정', children.map((child) => `- #${child.id} ${child.name}: ${child.status === 'cancelled' ? `${child.reason} · rerun_assignment 로 다시 실행할 수 있음` : LABEL[child.status]}${child.hold === 'restart' ? ' · 사용자가 허브를 재시작하면 저절로 시작함' : ''}${child.status === 'reported' ? ` · 등급 ${lastReport(hub, child.id).level} · accept 나 send_back 이 필요함` : ''}`));
}

export function buildPrompt(hub, { assignment, issue, project, items, fresh, session = null }) {
  const parts = [];
  if (assignment.role === 'owner') parts.push(block('프로젝트', [`${project.name} (${project.path})`]), cardText(issue), rosterText(hub, project.id, fresh), toolText(hub, project.id), briefText(hub, project.id, issue.id));
  if (['lead', 'worker'].includes(assignment.role)) parts.push(placeText(hub, assignment, session));
  if (fresh) parts.push(recapText(hub, assignment, issue, items));
  const shown = new Set(items.filter((item) => item.kind === 'report').map((item) => item.body.id));
  const asked = new Set(items.filter((item) => item.kind === 'question').map((item) => item.body.questionId));
  parts.push(childrenText(hub, assignment, shown, fresh));
  for (const question of askedTo(hub, assignment.id)) if (!asked.has(question.id)) parts.push(questionText(question, hub.store.get('assignments', question.from_id)));
  const told = fresh || items.some((item) => item.kind === 'assign');
  for (const item of items) parts.push(itemText(hub, item, { assignment, issue, told }));
  // 지시문은 대화를 시작할 때 굳으므로, 전부터 이어 온 대화도 알도록 그때그때 적는다
  if (assignment.role === 'owner' && items.some((item) => item.kind === 'message') && childrenOf(hub, assignment.id).some(isActive)) parts.push('[허브] 담당이 일하는 중에 온 말이다. 끝나기를 기다리지 않는다. 지금 일과 따로 할 수 있으면 split_issue 로 떼어 내고, 같은 일에 덧붙인 것이면 같은 담당에게 delegate 로 바로 맡긴다. 다른 담당이나 새 경로가 필요하면 지금 propose_plan 을 올린다.');
  // 기억은 배정을 받을 때와 대화를 새로 시작할 때만 넣는다. 이어 가는 대화에는 이미 들어 있다
  if (assignment.role === 'lead' && (fresh || items.some((item) => item.kind === 'assign'))) parts.push(memoryText(hub, assignment, issue));
  // 함께 도는 배정은 그때그때 달라지므로 턴마다 넣는다
  if (['lead', 'worker'].includes(assignment.role)) parts.push(besideText(hub, assignment, project.id));
  return parts.filter(Boolean).join('\n\n');
}
