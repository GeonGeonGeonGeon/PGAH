// 턴마다 보내는 글. 역할 지시문은 대화 첫 요청에 굳으므로, 바뀌는 것(카드·명단·보고)은 모두 여기서 넣는다.
import fs from 'node:fs';
import { LABEL, childrenOf, descendantsOf, isActive } from './states.js';
import { isAfter } from './after.js';
import { heldBack, mergeText } from './landing.js';
import { placeText } from './workcopies.js';
import { ANSWERED, askedTo, askedToUser, liveRules, tag, userAnswers } from './questions.js';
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

// ── 일부만 끝냄·막힘의 까닭 ── 보고하는 쪽이 고르고(report 의 cause), 받는 쪽에는 허브가 그 갈래에서 할 일을 붙인다. 여럿이면 앞의 것을 고르게 순서를 정했다.
// 담당이 고른 restart 는 afterRestart 가 함께 오므로 restart.js 의 askText 가 대신한다
export const CAUSES = {
  restart: { name: '허브를 재시작해야 함', lead: 'send_back 하지 않는다. accept 하고, 재시작이 필요한 까닭과 재시작 뒤에 할 일을 네 보고의 afterRestart 에 옮긴다(result: partial, cause: restart).' },
  repeat: {
    name: '같은 명령이 두 번 실패함',
    owner: 'send_back·rerun_assignment·새 배정으로 곧바로 이어 가지 않는다. accept 한 뒤 무엇이 왜 안 됐고 무엇이 남았는지, 이어서 하라고 하면 해결을 시작한다는 것을 쉬운 말로 report(partial 이나 blocked)에 적고 멈춘다. 다른 배정이 아직 돌고 있으면 그대로 두고 턴 끝의 말로 먼저 알린 뒤, 모두 끝나면 report 한다. 사용자가 이어서 하라고 하면 실패한 명령·오류·원인을 적어 해결을 맡긴다.',
    lead: 'send_back 하거나 새로 맡기거나 직접 풀지 않는다. accept 하고, 실패한 명령·오류·원인·남은 일을 네 보고에 옮겨 cause: repeat 로 올린다. 아직 도는 작업자가 있으면 그 결과까지 받은 뒤에 한다.',
  },
  decision: {
    name: '위에서 정해 주어야 함',
    owner: '규칙과 코드로 정할 수 있으면 정한 것을 적어 send_back 한다. 사용자만 정할 수 있으면 ask_user 로 묻고, 답을 받은 뒤 그것을 적어 send_back 한다. 잘되던 기능이 망가질 위험이 있는 일이면 propose_plan 의 risk 로 올린다.',
    lead: '규칙과 코드로 정할 수 있으면 정한 것을 적어 send_back 한다. 모르면 ask_up 으로 묻고, 답을 받은 뒤 그것을 적어 send_back 한다.',
  },
  file: { name: '다른 배정이 고치는 파일', both: 'send_back 으로 남은 일을 이어서 맡긴다. 그 파일의 차례는 허브가 지키므로 저쪽이 끝나기를 기다렸다 맡기지 않는다.' },
  other: { name: '그 밖', both: '보고의 까닭을 읽는다. 지금 풀 수 있으면 무엇을 어떻게 할지 적어 send_back 하고, 아니면 accept 하고 까닭과 남은 일을 네 보고에 적는다.' },
};
const nextOf = (cause, reader) => CAUSES[cause][reader] ?? CAUSES[cause].both;

// 앞 버전의 보고에는 갈래가 없다. 읽고 맞는 것을 따르게 모두 적는다
function causeText({ id, role }, { result, body: { cause } }) {
  if (result === 'done') return '';
  const reader = role === 'lead' ? 'owner' : 'lead';
  const title = `${result === 'blocked' ? '막힌' : '일부만 끝낸'} 까닭 #${id}`;
  if (cause) return block(`${title} · ${CAUSES[cause].name}`, [nextOf(cause, reader)]);
  return block(`${title} · 고르지 않음`, ['보고를 읽고 맞는 것을 따른다.', ...Object.keys(CAUSES).filter((key) => nextOf(key, reader)).map((key) => `- ${CAUSES[key].name}: ${nextOf(key, reader)}`)]);
}

// ── 테스트 담당의 검증 절차 ── 사용자가 요청했을 때만 필요하므로 지시문에 싣지 않고, 오너가 요청을 적거나(save_issue 의 testAsked) 검증을 맡기는 순간 도구의 답으로 준다
const TEST_STEPS = '[테스트 담당의 검증 절차]';
export const testSteps = `${TEST_STEPS}\n${fs.readFileSync(new URL('../../prompts/testing.md', import.meta.url), 'utf8').trim()}`;
// 이 문제의 오너가 절차를 받은 적이 있는가. 새로 시작한 대화는 앞의 답을 모르므로 다시 싣는다
const hasTestSteps = (hub, ownerId) => Boolean(hub.store.one("SELECT 1 AS x FROM calls c JOIN runs r ON r.id = c.run_id WHERE r.assignment_id = ? AND c.tool IN ('save_issue', 'delegate', 'propose_plan') AND instr(c.result_json, ?) > 0 LIMIT 1", ownerId, TEST_STEPS));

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

// 헛도는 배정에 사용자가 직접 보낸 방향(control.js 의 steer). 멈추라는 말로 읽거나, 끊긴 턴의 일을 처음부터 되풀이하지 않게 한다
const steerNote = (what) => `[허브] ${what} 헛도는 것 같아 사용자가 화면에서 직접 적어 보낸 방향이다. 중단이 아니라 하던 턴만 끊었다. 하던 방법을 되풀이하지 말고 이 말대로 바꿔 같은 일을 이어서 한다. 돌던 명령은 함께 꺼졌으니 파일의 지금 상태부터 확인한다.`;
const steerText = (hub, assignment, messageId) => `[사용자가 이 배정에 직접 한 말 · 배정 #${assignment.id}]\n${hub.store.get('messages', messageId).text}\n\n${steerNote('이 배정이')} 배정의 나머지 내용은 그대로다. 앞서 보고했어도 다시 보고한다. 답을 기다리던 위험 명령은 거뒀을 수 있으니, 아직 필요하면 다시 실행해 확인받는다.${assignment.role === 'verifier' ? '' : ' 이 말이 배정의 규칙이나 경로와 어긋나면 고치기 전에 ask_up 으로 묻는다.'}`;
// 그 위의 담당과 오너에게 알리는 글
function steeredText(hub, { id, messageId }) {
  return `[사용자가 배정 #${id} ${hub.store.get('assignments', id).name} 에 직접 한 말]\n${hub.store.get('messages', messageId).text}\n\n[허브] 헛도는 것 같아 사용자가 그 배정에 바로 보낸 방향이고, 이미 전해져 이어서 하고 있다. 다시 전하거나 같은 일을 새로 맡기지 않는다. 보고가 오면 이 말에도 맞는지 본다.`;
}

// 말마다 번호를 붙인다. 오너가 이 번호로 떼어 낸다
function messageText(hub, id) {
  const message = hub.store.get('messages', id);
  if (!leftOf(message)) return `[사용자 · M${id}]\n(새 문제 #${message.meta.splitTo.join(', #')} 로 떼어 낸 말. 여기서는 처리하지 않는다)`;
  const waiting = askedToUser(hub, message.issue_id);
  return [`[사용자 · M${id}]\n${leftOf(message)}`, message.meta?.kind === 'steer' && !message.meta.fromIssue && steerNote('네 일이'), block('붙인 파일', fileLines(hub, 'message_id', id)),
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
  const rules = assignment.rules.map((id) => liveRules(issue).find((rule) => rule.id === id)).filter(Boolean);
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

// 검증자가 판단할 규칙. 검증을 시작한 뒤에 더한 규칙은 이번 판단에 들지 않고, 그사이 거둔 규칙은 빠진다
const judgedLines = (assignment, issue) => liveRules(issue).filter((rule) => assignment.rules.includes(rule.id)).map(ruleLine);

function cardText(hub, issue) {
  const repro = issue.repro && Object.entries(issue.repro).filter(([, value]) => value).map(([name, value]) => `${name}: ${value}`).join(' / ');
  return block(`문제 카드 #${issue.id}`, [
    `제목: ${issue.title}`,
    issue.level ? `단계: ${issue.level}${issue.plan ? ` (계획 ${issue.plan.auto ? '시작함' : '승인됨'}, 고칠 경로 ${issue.plan.paths.join(', ') || '없음'})` : ''}` : '단계: 아직 정하지 않음',
    ...liveRules(issue).map(ruleLine),
    ...issue.rules.filter((rule) => rule.retracted).map((rule) => `거둔 규칙 ${rule.id}(배정에 적지 않는다): ${rule.text} → 까닭: ${rule.retracted.why}`),
    // 앞 버전은 답을 모두 규칙으로 적었다. 이미 규칙인 답은 두 번 적지 않는다
    ...userAnswers(hub, issue.id).filter((item) => !liveRules(issue).some((rule) => rule.from === tag(item))).map((item) => `사용자의 답 ${tag(item)}: ${plain(item.text)} → ${plain(item.answer)}`),
    repro && `재현: ${repro}`,
    ...issue.tried.map((item) => `시도함: ${item.what}${item.revertedWhy ? ` → 되돌림: ${item.revertedWhy}` : ''}`),
  ]);
}

// 담당의 규칙은 오너가 대화를 시작할 때 함께 보인다. 모르면 규칙과 어긋나는 배정과 확인 항목을 적는다. 여럿이 함께 갖는 규칙은 갖는 담당끼리 묶어 한 번만 적는다
function rosterText(hub, projectId, fresh) {
  const agents = agentsOf(hub, projectId);
  const { shared, own, more } = fresh ? rosterRules(agents) : { shared: [], own: new Map(), more: new Map() };
  const rules = (agent) => [...(own.get(agent.id) ?? []).map((text) => `늘 지킬 규칙: ${text}`), more.get(agent.id) && `늘 지킬 규칙 ${more.get(agent.id)}개가 더 있다. 이 담당에게 맡기기 전에 read_memories 로 본다(agent: ${agent.name})`].filter(Boolean).map((text) => `\n  - ${text}`).join('');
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

// guide 는 받아서 살필 쪽이 읽는가. 오너가 작업자의 보고를 들여다볼 때는 담당에게 하는 말을 빼야 한다
export function reportText(hub, report, { guide = true } = {}) {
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
  ])}${afterRestart ? `\n${askText(child.id, { why: plain(afterRestart.why), todo: plain(afterRestart.todo) }, unmerged)}` : guide && report.result !== 'done' ? `\n${causeText(child, report)}` : ''}`;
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
  switch: '사용자가 다른 모델로 이어서 하게 했다. 멈춘 곳에서 이어서 한다. 이미 끝낸 일은 되풀이하지 않는다.',
  rerun: '오너가 이 배정을 다시 실행시켰다. 파일의 지금 상태를 확인하고 멈춘 곳에서 이어서 한다. 함께 멈춘 작업자의 일은 되살아나지 않으니, 남았으면 다시 나누거나 직접 한다.',
};

// 다시 실행시킨 것이 오너인지, 화면의 단추를 누른 사용자인지. 우편의 by 로 안다
const PRESSED = '사용자가 화면의 단추로 이 배정을 다시 실행시켰다.';
const pressed = ({ by }) => by === 'user';
const because = (why) => (why ? ` 까닭: ${why}` : '');
const resumeText = (body) => (body.why === 'rerun' && pressed(body) ? RESUME.rerun.replace('오너가 이 배정을 다시 실행시켰다.', PRESSED) : RESUME[body.why]);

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
function outsideText(hub, { id, what, why, from, by }) {
  const target = hub.store.get('assignments', id);
  if (what === 'stop' && target.status !== 'cancelled') return '';
  if (what === 'rerun' && target.status === 'cancelled') return '';
  const did = { stop: '멈췄다', edit: '고쳤다', rerun: '다시 실행시켰다' }[what];
  const next = {
    stop: '사용자가 새로 지시하기 전에는 이 일을 다시 맡기거나 실행하지 않는다.',
    edit: `지금 목표: ${target.goal}\n사용자가 시킨 것이니 되돌리지 않는다. 보고가 오면 이 목표에 맞춰 본다.`,
    rerun: `지금 목표: ${target.goal}\n같은 일을 새로 맡기지 말고 보고를 기다린다.`,
  }[what];
  if (what === 'rerun' && pressed({ by })) return `[사용자가 다시 실행한 배정 #${id} ${target.name}]\n${PRESSED}${because(why)}\n${next}`;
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

function stoppedFiles(hub, id, next = '이 배정을 다시 실행하면 거기서 이어 한다') {
  const all = [hub.store.get('assignments', id), ...descendantsOf(hub, id)];
  const files = [...new Set(all.flatMap((item) => hub.store.all('SELECT path FROM snapshots WHERE assignment_id = ? AND undo_id IS NULL ORDER BY id', item.id)).map((change) => change.path))];
  const apart = [...new Set(all.flatMap((item) => heldBack(hub, item)))];
  return [files.length && ` 이미 고친 파일은 그대로 있다: ${files.join(', ')}.`, apart.length && ` 제 사본에서 고쳤고 프로젝트 폴더에는 합치지 않은 파일이 있다: ${apart.join(', ')}. ${next}.`].filter(Boolean).join('') || ' 고친 파일은 없다.';
}

function itemText(hub, item, { assignment, issue, told }) {
  const { body } = item;
  const store = hub.store;
  switch (item.kind) {
    case 'assign': return assignment.role === 'verifier' ? verifierText(hub, issue, judgedLines(assignment, issue)) : [assignmentText(hub, assignment, issue), body.restart && startText(hub, body.restart)].filter(Boolean).join('\n\n');
    case 'message': return messageText(hub, body.messageId);
    case 'report': return reportText(hub, store.get('reports', body.reportId));
    case 'returned': return `[되돌려 보냄 ${assignment.send_backs}/${MAX_SEND_BACKS} · 배정 #${assignment.id}]\n${body.reason}\n고친 뒤 report 를 다시 부른다.`;
    case 'question': { const question = store.get('questions', body.questionId); return question.status === 'open' ? questionText(question, store.get('assignments', question.from_id)) : ''; }
    case 'answer': { const question = store.get('questions', body.questionId); return `[답 ${tag(question)} · ${question.answered_by === 'user' ? '사용자' : question.answered_by}]\n${question.text}\n→ ${question.answer}`; }
    case 'verified': return verifiedText(hub, body.id);
    case 'failed': {
      const { name, status } = store.get('assignments', body.id);
      // 이 소식을 읽기 전에 사용자가 다시 시도하거나 다른 모델로 옮겼다
      if (status !== 'failed') return `[실패했던 배정 #${body.id} ${name}]\n그 뒤에 다시 실행시켜 지금은 '${LABEL[status]}' 이다. 같은 일을 새로 맡기지 않는다.`;
      return `[실패 #${body.id} ${name}]\n${body.reason}.${stoppedFiles(hub, body.id)}\n${assignment.role === 'owner' ? '잠깐의 문제였으면 rerun_assignment 로 한 번 더 돌리고, 다른 방법으로 맡겨 풀 수 있으면 그렇게 하고, 아니면 raise_failure 로 원인 한 줄과 범위를 줄인 배정을 올린다.' : '다른 방법으로 다시 맡기거나 직접 하고, 안 되면 report 에 원인을 적는다.'}${unheardText(hub, body.id)}`;
    }
    case 'cancelled': return cancelledText(hub, body);
    case 'stopped': return store.get('assignments', body.id).status === 'cancelled' ? `[멈춘 배정 #${body.id} ${store.get('assignments', body.id).name}]\n네가 멈춘 일이 이제 완전히 꺼졌다(${body.reason}).${stoppedFiles(hub, body.id)} 이어서 할 것이 있으면 맡기거나 rerun_assignment 로 다시 실행하고, 없으면 report 로 알린다. 앞에서 report 를 불렀어도 결과가 나가지 않았으니 다시 부른다.${unheardText(hub, body.id)}` : '';
    case 'edited': return body.steer ? steerText(hub, assignment, body.steer) : editedText(hub, body, { assignment, issue, told });
    case 'steered': return steeredText(hub, body);
    case 'order': { const target = store.get('assignments', body.id); return `[작업자의 배정 #${body.id} ${target.name}]\n${body.what === 'rerun' && pressed(body) ? `${PRESSED}${because(body.why)}` : `오너가 이 배정을 ${body.what === 'edit' ? '고쳤다' : '다시 실행시켰다'}. 까닭: ${body.why}`}\n지금 목표: ${target.goal}\n보고가 오면 이 목표에 맞춰 본다.`; }
    case 'outside': return outsideText(hub, body);
    case 'approval': return approvalText(store.get('approvals', body.approvalId));
    case 'resume': return `[이어서 하기]\n${resumeText(body)}${because(body.reason)}`;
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

// ── 다른 회사의 AI 에게서 이어받기 ── 앞의 대화를 볼 수 없으므로 허브에 남은 기록에서 뽑아 준다. 시작할 때마다 새로 뽑아, 옮긴 AI 가 또 막혔다 시작해도 빠지지 않는다
const MAX_SAID = 6;
const MAX_ACTS = 25;
const MAX_JOBS = 12;
const flat = (text, size) => { const line = plain(text).replace(/\s+/g, ' ').trim(); return line.length > size ? `${line.slice(0, size)}…` : line; };
const tail = (list, max, unit) => [list.length > max && `… 앞의 ${unit} ${list.length - max}개는 줄임`, ...list.slice(-max)];

const isHandover = (hub, assignment, provider) => assignment.role !== 'verifier' && Boolean(hub.store.one('SELECT 1 AS x FROM runs WHERE assignment_id = ? AND provider <> ? AND progressed = 1 LIMIT 1', assignment.id, provider));

// 앞 AI 가 받았지만 끝까지 처리하지 못했을 수 있는 것: 마지막으로 제대로 끝난 턴 뒤에 전한 것과, 마지막으로 되돌려 보낸 까닭
function unfinishedItems(hub, assignment, items) {
  const since = hub.store.one("SELECT max(id) AS id FROM runs WHERE assignment_id = ? AND outcome IN ('done', 'reported')", assignment.id).id ?? 0;
  const given = hub.store.all("SELECT * FROM inbox WHERE assignment_id = ? AND run_id IS NOT NULL AND kind NOT IN ('assign', 'resume', 'nudge', 'seats') ORDER BY id", assignment.id).filter((item) => !item.body.steer); // 사용자가 직접 보낸 방향은 recapText 가 모두 싣는다
  const back = items.some((item) => item.kind === 'returned') ? null : given.findLast((item) => item.kind === 'returned');
  return given.filter((item) => item.run_id > since || item === back);
}

function handoverText(hub, assignment, issue, left) {
  const said = hub.store.all("SELECT json_extract(data_json, '$.text') AS text FROM events WHERE assignment_id = ? AND kind = 'text' AND json_extract(data_json, '$.sub') IS NOT 1 ORDER BY id", assignment.id).map((item) => `- ${flat(item.text, 500)}`);
  const acts = hub.store.all(`SELECT t.command, r.exit_code, r.is_error FROM events t LEFT JOIN events r ON r.run_id = t.run_id AND r.call_id = t.call_id AND r.kind = 'tool_result'
    WHERE t.assignment_id = ? AND t.kind = 'tool' AND t.command IS NOT NULL ORDER BY t.id`, assignment.id)
    .map((item) => `- ${flat(item.command, 200)} → ${item.is_error === null ? '끝을 보지 못함' : item.is_error ? `실패${item.exit_code === null ? '' : `(종료 코드 ${item.exit_code})`}` : '성공'}`);
  const jobs = childrenOf(hub, assignment.id).filter((child) => child.status === 'accepted' && child.role !== 'verifier').map((child) => `- #${child.id} ${child.name}: ${flat(child.goal, 120)} → ${flat(lastReport(hub, child.id)?.summary ?? '', 300)}`);
  const asked = hub.store.all("SELECT * FROM questions WHERE from_id = ? AND kind = 'question' AND status = 'open' ORDER BY id", assignment.id).map((item) => `- ${tag(item)} ${flat(item.text, 300)}`);
  const cards = hub.store.all("SELECT * FROM approvals WHERE assignment_id = ? AND status = 'pending' ORDER BY id", assignment.id).map((card) => `- ${flat(card.body.command ?? card.title, 300)}`);
  const files = stoppedFiles(hub, assignment.id, '그 사본에서 그대로 이어 한다').trim();
  const sections = [
    `[이어받는 일 #${assignment.id}]\n다른 AI 가 하던 일을 사용자가 너에게 옮겼다. 앞의 대화는 볼 수 없어, 허브에 남은 기록에서 뽑아 적는다. 기록은 줄인 것이고 앞 AI 의 말은 틀렸을 수 있으니, 무엇이든 하기 전에 파일의 지금 상태부터 살피고 남은 것만 이어서 한다. 앞 AI 가 고친 것을 되돌리거나 처음부터 다시 하지 않는다.`,
    block('앞 AI 가 고친 파일 · 허브가 직접 견준 것', [files]),
    block('앞 AI 가 돌린 명령 · 오래된 것부터', acts.length ? tail(acts, MAX_ACTS, '명령') : []),
    block('앞 AI 가 남긴 말 · 오래된 것부터', said.length ? tail(said, MAX_SAID, '말') : []),
    block('끝나서 받아들인 하위 배정', jobs.length ? tail(jobs, MAX_JOBS, '배정') : []),
    block('이미 물어 답을 기다리는 질문 · 다시 묻지 않는다', asked),
    block('이미 올려 사용자의 승인을 기다리는 것 · 다시 올리지 않는다', cards),
  ];
  const texts = left.map((item) => itemText(hub, item, { assignment, issue, told: true })).filter(Boolean);
  if (texts.length) sections.push('[앞 AI 가 받았지만 끝내지 못했을 수 있는 것]\n아래는 앞 AI 에게 전한 것이다. 이미 처리했을 수도 있으니 지금 상태와 견줘 남은 것만 한다.', ...texts);
  return sections.filter(Boolean).join('\n\n');
}

// 대화를 새로 시작할 때(처음이거나, 이어 갈 수 없을 때) 앞의 일을 알려 준다
function recapText(hub, assignment, issue, items) {
  if (assignment.role === 'owner') {
    const skip = new Set(items.filter((item) => item.kind === 'message').map((item) => item.body.messageId));
    const messages = hub.store.all("SELECT * FROM messages WHERE issue_id = ? AND sender <> 'system' ORDER BY id DESC LIMIT 12", issue.id).reverse().filter((message) => !skip.has(message.id) && leftOf(message));
    const talk = block('앞선 대화', messages.map((message) => `${message.sender === 'user' ? `사용자 · M${message.id}${message.meta?.kind === 'steer' && message.meta.to !== assignment.id && !message.meta.fromIssue ? ` · 배정 #${message.meta.to} 에 직접 한 말` : ''}` : '나'}: ${leftOf(message).slice(0, 600)}`));
    // 대화가 길어 떼어 낸 말이 위의 목록에서 밀려나도 덧붙인 것은 전한다
    const split = hub.store.all("SELECT * FROM messages WHERE issue_id = ? AND json_extract(meta_json, '$.splitFrom') IS NOT NULL ORDER BY id", issue.id).filter((message) => !skip.has(message.id) && leftOf(message));
    return [talk, ...split.map((message) => splitText(hub, message))].filter(Boolean).join('\n\n');
  }
  if (items.some((item) => item.kind === 'assign')) return '';
  const steers = block('사용자가 앞서 이 배정에 직접 한 말', hub.store.all("SELECT body_json FROM inbox WHERE assignment_id = ? AND run_id IS NOT NULL AND kind = 'edited' AND json_extract(body_json, '$.steer') IS NOT NULL ORDER BY id", assignment.id).map((item) => hub.store.get('messages', item.body.steer).text));
  if (assignment.role === 'verifier') return [verifierText(hub, issue, judgedLines(assignment, issue)), steers].filter(Boolean).join('\n\n');
  const answered = hub.store.all("SELECT * FROM questions WHERE from_id = ? AND status = 'answered' ORDER BY id", assignment.id);
  return [assignmentText(hub, assignment, issue), block('앞서 받은 답', answered.map((item) => `${item.text} → ${item.answer}`)), steers].filter(Boolean).join('\n\n');
}

// 오너가 멈춘 것은 다시 실행시킬 수 있으므로, 앞의 대화를 모르는 새 대화에서는 함께 보인다
function childrenText(hub, assignment, shown, fresh) {
  const revivable = (child) => fresh && assignment.role === 'owner' && child.cancelled_by === 'owner';
  const children = childrenOf(hub, assignment.id).filter((child) => !shown.has(child.id) && child.status !== 'accepted' && (child.status !== 'cancelled' || revivable(child)));
  return block('하위 배정', children.map((child) => `- #${child.id} ${child.name}: ${child.status === 'cancelled' ? `${child.reason} · rerun_assignment 로 다시 실행할 수 있음` : LABEL[child.status]}${child.hold === 'restart' ? ' · 사용자가 허브를 재시작하면 저절로 시작함' : ''}${child.status === 'reported' ? ` · 등급 ${lastReport(hub, child.id).level} · accept 나 send_back 이 필요함` : ''}`));
}

export function buildPrompt(hub, { assignment, issue, project, items, fresh, session = null, provider = null }) {
  const parts = [];
  if (assignment.role === 'owner') parts.push(block('프로젝트', [`${project.name} (${project.path})`]), cardText(hub, issue), rosterText(hub, project.id, fresh), toolText(hub, project.id), briefText(hub, project.id, issue.id));
  if (['lead', 'worker'].includes(assignment.role)) parts.push(placeText(hub, assignment, session));
  const taken = fresh && isHandover(hub, assignment, provider);
  const left = taken ? unfinishedItems(hub, assignment, items) : [];
  if (fresh) parts.push(recapText(hub, assignment, issue, [...items, ...left]), taken && handoverText(hub, assignment, issue, left));
  if (fresh && assignment.role === 'owner' && hasTestSteps(hub, assignment.id)) parts.push(testSteps);
  const shown = new Set([...items, ...left].filter((item) => item.kind === 'report').map((item) => item.body.id));
  const asked = new Set([...items, ...left].filter((item) => item.kind === 'question').map((item) => item.body.questionId));
  parts.push(childrenText(hub, assignment, shown, fresh));
  for (const question of askedTo(hub, assignment.id)) if (!asked.has(question.id)) parts.push(questionText(question, hub.store.get('assignments', question.from_id)));
  const told = fresh || items.some((item) => item.kind === 'assign');
  for (const item of items) parts.push(itemText(hub, item, { assignment, issue, told }));
  if (assignment.role === 'owner' && items.some((item) => item.kind === 'answer' && hub.store.get('questions', item.body.questionId).answered_by === 'user')) parts.push(`[허브] 위의 답은 ${ANSWERED}.`);
  // 지시문은 대화를 시작할 때 굳으므로, 전부터 이어 온 대화도 알도록 그때그때 적는다
  if (assignment.role === 'owner' && items.some((item) => item.kind === 'message' && hub.store.get('messages', item.body.messageId).meta?.kind !== 'steer') && childrenOf(hub, assignment.id).some(isActive)) parts.push('[허브] 담당이 일하는 중에 온 말이다. 끝나기를 기다리지 않는다. 지금 일과 따로 할 수 있으면 split_issue 로 떼어 내고, 같은 일에 덧붙인 것이면 같은 담당에게 delegate 로 바로 맡긴다. 다른 담당이나 새 경로가 필요하면 지금 propose_plan 을 올린다.');
  // 기억은 배정을 받을 때와 대화를 새로 시작할 때만 넣는다. 이어 가는 대화에는 이미 들어 있다
  if (assignment.role === 'lead' && (fresh || items.some((item) => item.kind === 'assign'))) parts.push(memoryText(hub, assignment, issue));
  // 함께 도는 배정은 그때그때 달라지므로 턴마다 넣는다
  if (['lead', 'worker'].includes(assignment.role)) parts.push(besideText(hub, assignment, project.id));
  return parts.filter(Boolean).join('\n\n');
}
