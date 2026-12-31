// 허브 도구의 모양(6장, 부록 B). 형식이 틀리면 고칠 곳을 짚어 바로 돌려준다.
import { CLAIMABLE } from '../core/evidence.js';
import { CAUSES, SUMMARY_LIMIT } from '../core/prompt.js';

// 단계를 나누는 기준. 도구 설명과 허브의 거절 글이 함께 쓰고, prompts/owner.md 에도 같은 말로 적는다(test/read-only-leads.test.js 가 견준다)
export const LEVELS = { L0: '파일을 고치지 않는 답변과 조사', L1: '담당 한 명이 고치는 작은 일', L2: '담당 한 명이 고치는 큰 일', L3: '담당 여럿이 고치는 일' };
export const LEVEL_COUNT = '담당 수는 파일을 고치는 담당만 진행 중인 담당까지 세고, 배정 수는 단계를 바꾸지 않는다';
const levelText = (...names) => `${names.map((name) => `${name} ${LEVELS[name]}`).join(' / ')}. ${LEVEL_COUNT}`;

const text = (description, extra = {}) => ({ type: 'string', minLength: 1, description, ...extra });
const list = (items, description, extra = {}) => ({ type: 'array', items, description, ...extra });
const object = (properties, required = [], extra = {}) => ({ type: 'object', properties, required, additionalProperties: false, ...extra });
const number = (description) => ({ type: 'integer', description });
// 나중에 더한 필수 칸. 그 전에 시작한 세션은 이 칸을 모르므로, 모델에게는 필수로 보이되 빠져도 받는다. 심볼이라 MCP 로 나가는 모양에는 없다
const ADDED = Symbol('나중에 더한 필수 칸');

const question = object({
  text: text('물을 것 한 문장'), why: text('왜 애매한지'), options: list(text('선택지'), '선택지. 추천을 맨 앞에', { minItems: 2, maxItems: 5 }),
}, ['text', 'why', 'options']);

const check = object({
  id: text('C1, C2 …'), what: text('확인할 것'), minLevel: { type: 'string', enum: CLAIMABLE, description: '필요한 증거 등급. 테스트·빌드는 검사됨, 프로그램을 켜서 볼 것만 실행됨' }, command: text('확인 명령 하나. 여러 개면 항목을 나눈다'),
}, ['id', 'what', 'minLevel']);

const fields = {
  goal: text('끝났을 때의 상태 한 문장'), rules: list(text('R1'), '지켜야 할 카드 규칙 번호'),
  context: text('받는 쪽이 모르는 사실'), paths: list(text('경로'), '고칠 수 있는 파일이나 폴더. 프로젝트 기준'),
  readOnly: { type: 'boolean', description: '파일을 고치지 않는 조사면 true' }, checks: list(check, '확인 방법'),
};
const assignment = (to, more = {}) => object({ to: text(to), ...fields, ...more }, ['to', 'goal', 'rules', 'paths', 'readOnly', 'checks']);
// 허브 자신을 재시작해야만 이어 할 수 있는 일(core/restart.js)
const LATER = { afterRestart: text('사용자가 이 허브(PGAH 서버)를 재시작해야만 할 수 있는 일일 때만, 재시작이 필요한 까닭을 사용자가 알아들을 쉬운 말로 적는다. AI 없이 기다리다가 재시작하면 저절로 시작하고, 필요한 코드가 이미 돌고 있으면 바로 시작한다. 기다리지 않게 바꾸려면 멈추고 이 칸 없이 새로 맡긴다', { maxLength: 200 }) };
const ORDERED = text('다른 문제의 배정일 때만 적는다. 사용자가 이 문제에서 그 배정을 그렇게 하라고 시킨 말의 번호. [사용자 · M12] 의 M12, 물어서 받은 답이면 Q3. 시킨 말이 없으면 하지 않는다');
const WHY = text('왜 그렇게 하는지 한 문장. 대화에 그대로 보이니 사용자가 알아들을 쉬운 말로 적는다', { maxLength: 200 });

const reportFields = (role) => ({
  result: { type: 'string', enum: ['done', 'partial', 'blocked'] },
  summary: text(`결론부터. ${SUMMARY_LIMIT[role]}자 이하`, { maxLength: SUMMARY_LIMIT[role] }),
  unverified: list(text('확인하지 못한 것과 이유'), role === 'worker' ? '확인하지 못한 것. 없으면 빈 배열' : '내가 새로 알게 된, 확인하지 못한 것만. 아래 보고의 미확인은 허브가 이어 붙이므로 말을 바꿔서도 다시 적지 않는다. 없으면 빈 배열'),
  resolved: list(object({ id: text('Q3, U4, V5'), by: text('무엇으로 해결했는지') }, ['id', 'by']), '아래에서 올라온 미확인·질문·검증 지적 중 해결한 것'),
});

// 받는 쪽이 할 일이 갈래마다 다르다(core/prompt.js 의 CAUSES). 꼭 골랐는지는 result 와 함께 봐야 해서 handlers.js 가 본다
const cause = (role) => ({
  type: 'string', enum: Object.keys(CAUSES),
  description: `result 가 partial 이나 blocked 면 꼭 고르고, done 이면 뺀다. restart=허브(PGAH 서버)를 재시작해야 이어 할 수 있음(${role === 'lead' ? 'afterRestart 도 적는다' : '까닭과 재시작 뒤에 할 일은 summary 에'}), repeat=고친 것 없이 같은 명령이 두 번 실패함, decision=위에서 정해 주어야 함, file=다른 배정이 고치는 파일이라 못 고침, other=그 밖. 여럿이면 앞의 것. 자세한 까닭과 남은 일은 summary 에 적는다`,
});

const report = (role) => ({
  description: '위로 보고하고 배정을 마친다. 끝나면 반드시 부른다. 고칠 것이 있으면 같은 턴에서 다시 불러 바꿀 수 있다.',
  inputSchema: object({
    ...reportFields(role),
    cause: cause(role),
    changedFiles: list(text('경로'), '바꾼 파일. 없으면 빈 배열'),
    checks: list(object({
      id: text('배정에 적힌 번호. 스스로 더한 확인은 새 번호'), what: text('스스로 더한 확인이면 무엇인지'),
      level: { type: 'string', enum: CLAIMABLE, description: '판단=읽고 판단, 검사됨=컴파일·테스트를 돌려 통과, 실행됨=프로그램을 켜서 확인' },
      command: text('실제로 돌린 명령 그대로. 종료 코드가 없는 MCP 도구면 도구 이름'), exitCode: number('종료 코드. 오류 표시 없이 끝났으면 0. 진짜 값은 허브가 실행 기록에서 읽는다'), note: text('덧붙일 말'),
    }, ['id', 'level']), '확인한 것. 검사됨·실행됨은 command 와 exitCode 가 필요하고, 실행 기록에 없으면 판단으로 내려간다'),
    questions: list(question, '일을 막지는 않지만 정해야 할 것'),
    ...(role === 'lead' && {
      afterRestart: object({ why: text('재시작이 필요한 까닭 한 문장. 사용자가 알아들을 쉬운 말로', { maxLength: 200 }), todo: text('재시작 뒤에 할 일과 확인할 명령') }, ['why', 'todo'],
        { description: '사용자가 이 허브(PGAH 서버)를 재시작해야만 이어 할 수 있는 일이 남았을 때만 적는다. 프로젝트의 앱이나 개발 서버를 다시 켜는 것은 해당하지 않는다. 지금 할 수 있는 일은 모두 마치고 result 는 partial, cause 는 restart 로 적는다. 남은 일은 오너가 이어받아, 재시작되면 저절로 시작하게 한다' }),
    }),
  }, ['result', 'summary', 'changedFiles', 'checks', 'unverified']),
});

const ownerReport = {
  description: '사용자에게 결과를 보고하고 턴을 마친다. 질문에 답만 할 때도 이것으로 답한다. 화면에는 summary 만 보이고 details 는 접혀 있다. 증거 등급·바뀐 파일·미확인은 허브가 붙인다.',
  inputSchema: object({
    ...reportFields('owner'),
    summary: text(`개발 지식 없이도 읽히는 결론과 사용자가 느끼는 달라진 점만. 파일·함수·명령 이름과 과정은 적지 않는다. ${SUMMARY_LIMIT.owner}자 이하`, { maxLength: SUMMARY_LIMIT.owner }),
    details: text('펼쳐 볼 자세한 내용: 바뀐 파일과 까닭, 고른 방법, 알아 둘 점. 마크다운. 덧붙일 것이 없으면 뺀다'), commitMessage: text('파일을 바꿨으면 커밋 메시지 한 줄'),
  }, ['result', 'summary']),
};

const verifierReport = {
  description: '검증 결과를 적고 마친다. 규칙은 빠짐없이 판단하되 지킨 것은 kept 에 번호만 적는다. 지적은 확실한 것만 적고, 없으면 빈 배열.',
  inputSchema: object({
    kept: list(text('R1'), '지킨 규칙의 번호만'),
    // 앞 버전에서 시작한 검증자는 지킨 규칙(yes)도 여기에 적는다
    rules: list(object({ id: text('R1'), kept: { type: 'string', enum: ['no', 'unknown', 'yes'], description: '어김 / 읽어서는 알 수 없음 / 지킴(지킨 것은 여기 말고 위의 kept 에)' }, why: text('판단한 근거 한 줄') }, ['id', 'kept', 'why']), '어겼거나 읽어서 알 수 없는 규칙만 하나씩. 없으면 뺀다'),
    findings: list(object({ rule: text('어긴 규칙 번호. 보고가 사실과 다른 것이면 뺀다'), file: text('파일'), what: text('무엇이 잘못됐는지 한두 문장', { maxLength: 300 }), repro: text('보고의 어느 말이 무엇과 다른지. rule 이 없으면 꼭 적는다', { maxLength: 300 }) }, ['what']), '규칙을 어긴 것과 보고가 사실과 다른 것만'),
  }, ['findings']),
};

const DEFINITIONS = {
  find_issues: { description: '이 프로젝트에서 비슷한 문제를 찾는다. 완료한 문제도 찾는다. 끝나지 않은 문제면 그 배정의 번호와 상태도 함께 보인다.', inputSchema: object({ query: text('증상이나 낱말. 배정이나 문제의 번호로 찾으려면 #81') }, ['query']) },
  save_issue: {
    description: '문제 카드를 채우거나 고친다. 적은 칸만 바뀐다. 기존 문제의 증상이나 결과를 다시 말한 것이면 sameAs 에 그 번호를 적어 그쪽으로 옮긴다. 새 기능은 옮기지 않는다.',
    inputSchema: object({
      title: text('제목. 40자 안팎', { maxLength: 60 }),
      rules: list(object({ id: text('고칠 규칙이면 R1. 새 규칙이면 뺀다'), kind: { type: 'string', enum: ['must', 'mustNot', 'protect'], description: '해야 하는 것 / 하면 안 되는 것 / 건드리면 안 되는 것' }, text: text('규칙. 이 글만 읽는 검증자도 알아듣게 대상과 기준을 적는다. 예: discounted 의 결과는 1원 아래를 버린 정수다') }, ['kind', 'text']), '더하거나 고칠 규칙. 앞으로 지킬 것만 적는다'),
      retract: list(object({ id: text('R1'), why: WHY }, ['id', 'why']), '거둘 규칙. 잘못 적었거나 사용자가 바꾼 것만. 거두면 되살릴 수 없고 번호도 다시 쓰지 않는다'),
      repro: object({ where: text('어디서'), environment: text('어떤 실행 환경'), since: text('언제부터'), frequency: text('항상·가끔') }),
      tried: list(object({ what: text('시도한 것'), revertedWhy: text('되돌린 이유') }, ['what']), '시도한 것'),
      level: { type: 'string', enum: ['L0', 'L1', 'L2', 'L3'], description: levelText('L0', 'L1', 'L2', 'L3') },
      levelReason: text('이 단계를 고른 이유 한 줄'),
      testAsked: text('사용자가 테스트 담당의 검증을 직접 요청했을 때만, 그 말의 번호. [사용자 · M12] 의 M12, 물어서 받은 답이면 Q3. 적으면 검증을 맡기고 다시 확인하는 절차를 돌려준다'),
      sameAs: number('같은 문제의 번호'),
    }),
  },
  split_issue: {
    description: '지금 일과 상관없이 따로 할 수 있는 사용자의 말을 새 문제로 떼어 낸다. 새 문제의 오너가 바로 시작하고, 이 문제의 진행 중인 배정은 그대로 돈다. 말과 붙인 파일은 허브가 옮기므로 여기서는 그 일을 하지 않는다. 떼어 낼 것이 여럿이면 하나씩 부른다.',
    inputSchema: object({
      message: text('떼어 낼 말의 번호. [사용자 · M12] 의 M12'), part: text('그 말의 일부만 떼어 내면 그 부분을 사용자가 쓴 글자 그대로. 말 전체면 뺀다'),
      title: text('새 문제의 제목. 40자 안팎', { maxLength: 60 }), context: text('이 대화를 모르면 알 수 없는 사실. "그 버튼" 이 무엇인지 같은 것'),
    }, ['message', 'title']),
  },
  propose_plan: {
    description: 'L2·L3 계획을 올린다. risk 를 빼면 묻지 않고 바로 시작하고 계획은 대화에 알린다. risk 를 적으면 사용자의 승인을 받은 뒤 시작한다. 어느 쪽이든 assignments 가 저절로 시작되므로 delegate 를 다시 부르지 않는다. 따로 할 수 있는 일이면 같은 담당에게도 배정을 여러 개로 적어 함께 돌린다. 읽기만 하는 조사는 계획 없이 delegate 로 맡긴다. 작업자로 나누기는 계획 글에 적는다. 다른 배정이 도는 중에도 올릴 수 있고, 고칠 경로가 겹쳐도 바로 시작한다. 같은 파일은 허브가 차례로 고치게 한다. 올린 뒤 턴을 끝낸다.',
    inputSchema: object({
      level: { type: 'string', enum: ['L2', 'L3'], description: levelText('L2', 'L3') }, reason: text('이 단계인 이유 한 줄'),
      text: text('사용자가 읽는 계획. 개발 지식 없이도 이해할 쉬운 말로 10줄 이내: 무엇이 달라지는지, 누가 무엇을 하는지, 어떻게 확인하는지'),
      risk: text('잘되던 기능이 안 되거나 오류가 날 위험이 있을 때만 적는다. 무엇이 왜 망가질 수 있는지 쉬운 말로. 도구나 명령을 쓴다는 것, 고칠 파일이 많다는 것만으로는 위험이 아니다. 없으면 뺀다'),
      noRisk: text('허브가 위험해 보이는 일이 있다고 되물었는데 위험이 없을 때만 적는다. 왜 없는지 사용자도 알아들을 쉬운 말로 한 문장. 계획과 함께 남는다', { maxLength: 300 }),
      assignments: list(assignment('담당 이름', LATER), '시작할 배정', { minItems: 1 }),
    }, ['level', 'reason', 'text', 'assignments']),
  },
  propose_agent: {
    description: '새 담당을 만든다. 승인을 받지 않고 바로 만들어지며 대화에 알린다. 만든 뒤 같은 턴에서 이어서 맡긴다.',
    inputSchema: object({ name: text('이름 20자 이하', { maxLength: 20 }), area: text('맡을 영역'), paths: list(text('경로'), '맡을 경로'), why: text('기존 담당으로 안 되는 이유') }, ['name', 'area', 'paths', 'why']),
  },
  edit_agent: {
    description: '이미 있는 담당의 이름·맡은 영역·경로를 고친다. 적은 칸만 바뀌고, 승인을 받지 않고 바로 바뀌며 대화에 한 줄 남는다. 담당은 프로젝트가 함께 쓰므로 다른 문제에도 적용된다.',
    inputSchema: object({ agent: text('고칠 담당의 지금 이름'), name: text('새 이름 20자 이하', { maxLength: 20 }), area: text('새로 맡을 영역 전체'), paths: list(text('경로'), '새로 맡을 경로 전체'), why: WHY }, ['agent', 'why']),
  },
  read_memories: {
    description: '담당들에게 쌓인 기억(지켜야 할 규칙, 알아낸 사실)을 번호와 함께 모두 본다. 번호가 같으면 여러 담당이 함께 갖는 기억이다.',
    inputSchema: object({ agent: text('한 담당만 볼 때 그 이름. 모두 보려면 뺀다'), page: number('이어서 볼 쪽') }),
  },
  split_agent: {
    description: '담당 한 명을 기억까지 나눠 둘 이상으로 쪼갠다. 승인을 받지 않고 바로 바뀌며 대화에 한 줄 남는다. 원래 담당은 keep 의 영역으로 남아 하던 배정을 잇고, others 에 적지 않은 기억도 그대로 갖는다. 기억 번호는 read_memories 로 본다.',
    inputSchema: object({
      agent: text('나눌 담당의 지금 이름'),
      keep: object({ name: text('새 이름 20자 이하. 그대로면 뺀다', { maxLength: 20 }), area: text('남아서 맡을 영역'), paths: list(text('경로'), '남아서 맡을 경로'), memories: list(text('기억 번호'), 'others 에도 주면서 함께 가질 기억') }, ['area', 'paths']),
      others: list(object({ name: text('이름 20자 이하', { maxLength: 20 }), area: text('맡을 영역'), paths: list(text('경로'), '맡을 경로'), memories: list(text('기억 번호'), '가져갈 기억. 여럿에게 적으면 함께 갖는다') }, ['name', 'area', 'paths', 'memories']), '새로 나뉘어 나올 담당', { minItems: 1 }),
      why: WHY,
    }, ['agent', 'keep', 'others', 'why']),
  },
  move_memories: {
    description: '기억을 다른 담당에게 옮기거나 여러 담당이 함께 갖게 한다. 승인을 받지 않고 바로 바뀌며 대화에 한 줄 남는다.',
    inputSchema: object({ from: text('지금 가진 담당'), memories: list(text('기억 번호'), 'read_memories 에서 본 번호', { minItems: 1 }), to: list(text('담당 이름'), '가질 담당 모두. from 도 계속 가지려면 함께 적는다', { minItems: 1 }), why: WHY }, ['from', 'memories', 'to', 'why']),
  },
  stop_assignment: {
    description: '이 문제의 끝나지 않은 배정을 멈춘다. 그 아래 작업자도 함께 멈춘다. 고친 파일은 그대로 남는다. 사용자에게 묻지 않고 쓴다. 다른 문제의 배정은 사용자가 시켰을 때만, 그 말의 번호를 message 에 적어 멈춘다.',
    inputSchema: object({ id: number('배정 번호'), why: WHY, message: ORDERED }, ['id', 'why']),
  },
  edit_assignment: {
    description: '이 문제의 끝나지 않은 배정이나 멈춘·실패한 배정의 내용을 고친다. 적은 칸만 바뀌고, 목록은 새 목록 전체를 적는다. 일하는 중이면 하던 실행을 멈추고 같은 대화에서 고친 내용으로 이어 간다. 멈춘 배정은 고친 뒤 rerun_assignment 로 실행한다. 새로 맡길 때와 같은 검사를 거친다. 잘되던 기능을 망가뜨릴 위험이 새로 생기면 고치지 말고 propose_plan 에 risk 를 적어 올린다. 다른 문제의 배정은 사용자가 시켰을 때만, 그 말의 번호를 message 에 적어 고친다. 규칙 번호와 경로는 그 문제의 카드와 계획으로 검사한다.',
    inputSchema: object({ id: number('배정 번호'), why: WHY, message: ORDERED, ...fields }, ['id', 'why']),
  },
  rerun_assignment: {
    description: '실패했거나 네가 멈춘 배정을 같은 대화에서 다시 실행시킨다. 사용자가 멈춘 배정은 사용자가 새로 말한 뒤에만 된다. 같은 까닭으로 또 실패했으면 되풀이하지 말고 내용을 고치거나 raise_failure 로 올린다. 다른 문제의 배정은 사용자가 시켰을 때만, 그 말의 번호를 message 에 적어 다시 실행한다. 결과는 그 문제의 오너가 받는다.',
    inputSchema: object({ id: number('배정 번호'), why: WHY, message: ORDERED }, ['id', 'why']),
  },
  raise_failure: {
    description: '스스로 풀 수 없는 실패를 사용자에게 올린다. 화면에 원인과 함께 "다시 시도" 와 "범위 줄여 다시" 가 보인다. 올린 뒤 턴을 끝낸다.',
    inputSchema: object({ id: number('실패한 배정 번호'), cause: text('원인 한 줄'), smaller: assignment('담당 이름') }, ['id', 'cause', 'smaller']),
  },
  ask_user: { description: '사용자에게 물을 것을 모아 한 번에 올린다. 화면에 선택지 단추로 보인다. 올린 뒤 턴을 끝낸다.', inputSchema: object({ questions: list(question, '질문', { minItems: 1 }) }, ['questions']) },
  ask_up: { description: '위로 묻는다. 물은 뒤 턴을 끝내면 답이 왔을 때 허브가 깨운다.', inputSchema: object({ questions: list(question, '질문', { minItems: 1 }) }, ['questions']) },
  answer: { description: '아래에서 온 질문에 답한다. 모르는 것은 추측하지 말고 위로 묻는다. 사용자가 단추 대신 말로 답한 질문을 닫을 때도 쓴다.', inputSchema: object({ id: text('Q3'), answer: text('답'), basis: text('근거: 규칙 번호, 파일, 사용자의 답') }, ['id', 'answer', 'basis']) },
  accept: { description: '아래의 보고를 받아들인다.', inputSchema: object({ id: number('배정 번호') }, ['id']) },
  send_back: { description: '이유를 적어 되돌려 보낸다. 배정마다 2번까지.', inputSchema: object({ id: number('배정 번호'), reason: text('빠진 것과 다시 할 것') }, ['id', 'reason']) },
  read_report: { description: '아래 배정의 보고 원문을 읽는다.', inputSchema: object({ id: number('배정 번호') }, ['id']) },
  suggest_memory: {
    description: '다음 문제에서도 쓸 것만 기억으로 제안한다. 사용자가 승인하면 저장되고 다음에 깨울 때 보인다. report 와 같은 턴에 한 번 부른다. 다시 부르면 앞의 제안을 대신한다.',
    inputSchema: object({
      items: list(object({
        kind: { type: 'string', enum: ['rule', 'fact'], description: 'rule=이 영역에서 늘 지킬 것(사용자가 앞으로도 그렇게 하라고 한 것), fact=코드를 읽어 알아낸 것' }, text: text('한 문장. 줄 번호는 쓰지 않는다', { maxLength: 200 }),
        why: text('왜 앞으로 쓸모 있는지 한 문장. 개발을 모르는 사용자가 이것만 읽고 기억할지 정하니, 모르면 무엇이 잘못되는지를 쉬운 말로 적고 파일·코드 이름은 쓰지 않는다', { maxLength: 200 }),
        where: list(text('src/cart.js: cartTotal, useCart'), '근거가 되는 파일과 그 안의 심볼 이름. fact 는 꼭 적는다'),
      }, ['kind', 'text', 'why'], { [ADDED]: ['why'] }), '제안할 기억', { minItems: 1, maxItems: 5 }),
    }, ['items']),
  },
  find_memory: { description: '내 기억에서 찾는다. 배정에 적힌 것 말고 더 있을 때 쓴다.', inputSchema: object({ query: text('찾을 낱말') }, ['query']) },
  who_else: { description: '같은 프로젝트에서 지금 함께 도는 다른 배정 모두의 목표와 고치는 파일을 본다. 턴을 시작할 때 받은 [함께 도는 배정] 이 오래됐거나 일부만 실렸을 때 쓴다.', inputSchema: object({}) },
  project_status: {
    description: '이 프로젝트의 진행 중 문제 전부와 돌고 있는 세션을 본다. 화면 왼쪽 목록과 같은 상태, 상태별 개수, 완료대기가 아닌 까닭, 마지막 보고와 사용자 말의 때, 살아 있는 배정의 번호·상태·지금 하는 일·기다리는 까닭이 나온다. 보기만 하고 아무것도 바꾸지 않는다.',
    inputSchema: object({ issue: number('자세히 볼 문제 하나의 번호. 전체를 보려면 뺀다') }),
  },
  use_tool: { description: '등록된 툴을 실행한다. 맞는 툴이 있으면 직접 스크립트를 짜기 전에 먼저 쓴다.', inputSchema: object({ name: text('툴 이름'), args: list({ type: 'string' }, '명령 뒤에 붙일 인자') }, ['name', 'args']) },
};

const ROLE_TOOLS = {
  owner: ['find_issues', 'project_status','save_issue', 'split_issue','propose_plan', 'propose_agent', 'edit_agent', 'read_memories', 'split_agent', 'move_memories', 'stop_assignment', 'edit_assignment', 'rerun_assignment', 'raise_failure', 'ask_user', 'delegate', 'report', 'answer', 'accept', 'send_back', 'read_report'],
  lead: ['delegate', 'report', 'ask_up', 'answer', 'accept', 'send_back', 'read_report', 'suggest_memory', 'find_memory', 'who_else', 'use_tool'],
  worker: ['report', 'ask_up', 'who_else', 'use_tool'],
  verifier: ['report'], // 받은 것을 읽고 판단만 한다. 등록된 툴로 시험이나 실험을 돌리지 않는다
};

// 이 역할에 여는 도구 목록(MCP tools/list 모양). 등록된 툴이나 쌓인 기억이 없으면 그것을 쓰는 도구는 뺀다
export function toolsForRole(role, usable = [], memory = false) {
  return ROLE_TOOLS[role].filter((name) => (name !== 'use_tool' || usable.length) && (name !== 'find_memory' || memory)).map((name) => {
    if (name === 'report') return { name, ...({ owner: ownerReport, verifier: verifierReport }[role] ?? report(role)) };
    if (name === 'delegate') return {
      name, description: `${role === 'owner' ? '담당' : '작업자'}에게 배정 여러 개를 한 번에 만든다. 만들면 바로 시작한다. ${role === 'owner' ? '같은 담당에게 여러 개를 맡겨도 되고, 앞 배정이 진행 중이어도 덧붙일 수 있다. 읽기만 하는 조사(readOnly)는 단계와 상관없이 규칙이나 계획 없이 여러 담당에게 바로 맡길 수 있다. ' : ''}고칠 경로가 겹쳐도 함께 돌고, 같은 파일만 먼저 고친 쪽이 끝난 뒤에 고친다. 맡긴 뒤 턴을 끝낸다.`,
      inputSchema: object({ assignments: list(role === 'owner' ? assignment('담당 이름', LATER) : assignment('작업자 이름(새로 짓는다)'), '배정', { minItems: 1 }) }, ['assignments']),
    };
    if (name === 'use_tool') return { ...DEFINITIONS.use_tool, name, description: `${DEFINITIONS.use_tool.description}\n${usable.map((tool) => `- ${tool.name}: ${tool.purpose}${tool.input ? ` / 입력: ${tool.input}` : ''}`).join('\n')}` };
    return { name, ...DEFINITIONS[name] };
  });
}

// 모델이 가끔 다음 칸들을 앞 칸의 글 끝에 뭉쳐 보낸다: '…</summary>\n<parameter name="checks">[…]'. 빠진 칸이면 나눠 담는다
export function repair(schema, args) {
  const fixed = { ...args };
  for (const [key, value] of Object.entries(args)) {
    if (typeof value !== 'string') continue;
    const parts = value.split(/(?:<\/\w+>\s*)?<parameter name="(\w+)">/);
    if (parts.length < 3 || !parts.every((part, index) => index % 2 === 0 || (schema.properties[part] && args[part] === undefined))) continue;
    fixed[key] = parts[0].trimEnd();
    for (let i = 1; i < parts.length; i += 2) {
      const text = parts[i + 1].replace(/<\/(parameter|\w+)>\s*$/, '').trim();
      try { fixed[parts[i]] = schema.properties[parts[i]].type === 'string' ? text : JSON.parse(text); } catch { return args; }
    }
  }
  return fixed;
}

// 쓰지 않는 칸을 null 로 채워 보내는 모델이 있다. 그대로 두면 적지 않은 단계나 제목을 지우므로 안 적은 것과 같게 본다
export function dropNulls(value) {
  if (Array.isArray(value)) return value.map(dropNulls);
  if (value === null || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).filter(([, item]) => item !== null).map(([key, item]) => [key, dropNulls(item)]));
}

const TYPE = { string: '글', array: '목록', object: '묶음', integer: '정수', boolean: 'true/false' };
const typeOf = (value) => (Array.isArray(value) ? 'array' : Number.isInteger(value) ? 'integer' : value === null ? 'null' : typeof value);

// 위 모양에서 쓰는 만큼만 보는 검사기. 틀린 곳을 모두 모아 돌려준다
export function validate(schema, value, at = '') {
  const where = at || '입력';
  if (typeOf(value) !== schema.type) return [`${where}: ${TYPE[schema.type]} 이어야 합니다`];
  if (schema.enum && !schema.enum.includes(value)) return [`${where}: ${schema.enum.join(' | ')} 중 하나여야 합니다`];
  if (schema.type === 'string') {
    const length = [...value].length;
    if (schema.minLength && !value.trim()) return [`${where}: 비어 있습니다`];
    if (schema.maxLength && length > schema.maxLength) return [`${where}: ${length}자입니다. ${schema.maxLength}자 이하로 줄이세요`];
  }
  if (schema.type === 'array') {
    if (value.length < (schema.minItems ?? 0)) return [`${where}: ${schema.minItems}개 이상이어야 합니다`];
    if (value.length > (schema.maxItems ?? Infinity)) return [`${where}: ${schema.maxItems}개 이하여야 합니다`];
    return value.flatMap((item, index) => validate(schema.items, item, `${at}[${index}]`));
  }
  if (schema.type === 'object') {
    const missing = schema.required.filter((key) => (value[key] === undefined || value[key] === null) && !schema[ADDED]?.includes(key)).map((key) => `${at ? `${at}.` : ''}${key}: 꼭 필요합니다`);
    const errors = Object.entries(value).flatMap(([key, item]) => {
      const path = `${at ? `${at}.` : ''}${key}`;
      if (!schema.properties[key]) return [`${path}: 없는 칸입니다(${Object.keys(schema.properties).join(', ')})`];
      return item === null ? [] : validate(schema.properties[key], item, path);
    });
    return [...missing, ...errors];
  }
  return [];
}
