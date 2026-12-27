// 허브 도구의 모양(6장, 부록 B). 형식이 틀리면 고칠 곳을 짚어 바로 돌려준다.
import { CLAIMABLE } from '../core/evidence.js';
import { SUMMARY_LIMIT } from '../core/prompt.js';

const text = (description, extra = {}) => ({ type: 'string', minLength: 1, description, ...extra });
const list = (items, description, extra = {}) => ({ type: 'array', items, description, ...extra });
const object = (properties, required = [], extra = {}) => ({ type: 'object', properties, required, additionalProperties: false, ...extra });
const number = (description) => ({ type: 'integer', description });

const question = object({
  text: text('물을 것 한 문장'), why: text('왜 애매한지'), options: list(text('선택지'), '선택지. 추천을 맨 앞에', { minItems: 2, maxItems: 5 }),
}, ['text', 'why', 'options']);

const check = object({
  id: text('C1, C2 …'), what: text('확인할 것'), minLevel: { type: 'string', enum: CLAIMABLE, description: '필요한 증거 등급. 테스트·빌드는 검사됨, 프로그램을 켜서 볼 것만 실행됨' }, command: text('확인 명령 하나. 여러 개면 항목을 나눈다'),
}, ['id', 'what', 'minLevel']);

const assignment = (to) => object({
  to: text(to), goal: text('끝났을 때의 상태 한 문장'), rules: list(text('R1'), '지켜야 할 카드 규칙 번호'),
  context: text('받는 쪽이 모르는 사실'), paths: list(text('경로'), '고칠 수 있는 파일이나 폴더. 프로젝트 기준'),
  readOnly: { type: 'boolean', description: '파일을 고치지 않는 조사면 true' }, checks: list(check, '확인 방법'),
}, ['to', 'goal', 'rules', 'paths', 'readOnly', 'checks']);

const reportFields = (role) => ({
  result: { type: 'string', enum: ['done', 'partial', 'blocked'] },
  summary: text(`결론부터. ${SUMMARY_LIMIT[role]}자 이하`, { maxLength: SUMMARY_LIMIT[role] }),
  unverified: list(text('확인하지 못한 것과 이유'), role === 'worker' ? '확인하지 못한 것. 없으면 빈 배열' : '내가 새로 알게 된, 확인하지 못한 것만. 아래 보고의 미확인은 허브가 이어 붙이므로 말을 바꿔서도 다시 적지 않는다. 없으면 빈 배열'),
  resolved: list(object({ id: text('Q3, U4, V5'), by: text('무엇으로 해결했는지') }, ['id', 'by']), '아래에서 올라온 미확인·질문·검증 지적 중 해결한 것'),
});

const report = (role) => ({
  description: '위로 보고하고 배정을 마친다. 끝나면 반드시 부른다. 고칠 것이 있으면 같은 턴에서 다시 불러 바꿀 수 있다.',
  inputSchema: object({
    ...reportFields(role),
    changedFiles: list(text('경로'), '바꾼 파일. 없으면 빈 배열'),
    checks: list(object({
      id: text('배정에 적힌 번호. 스스로 더한 확인은 새 번호'), what: text('스스로 더한 확인이면 무엇인지'),
      level: { type: 'string', enum: CLAIMABLE, description: '판단=읽고 판단, 검사됨=컴파일·테스트를 돌려 통과, 실행됨=프로그램을 켜서 확인' },
      command: text('실제로 돌린 명령 그대로. 종료 코드가 없는 MCP 도구면 도구 이름'), exitCode: number('종료 코드. 오류 표시 없이 끝났으면 0. 진짜 값은 허브가 실행 기록에서 읽는다'), note: text('덧붙일 말'),
    }, ['id', 'level']), '확인한 것. 검사됨·실행됨은 command 와 exitCode 가 필요하고, 실행 기록에 없으면 판단으로 내려간다'),
    questions: list(question, '일을 막지는 않지만 정해야 할 것'),
  }, ['result', 'summary', 'changedFiles', 'checks', 'unverified']),
});

const ownerReport = {
  description: '사용자에게 결과를 보고하고 턴을 마친다. 질문에 답만 할 때도 이것으로 답한다. 증거 등급·바뀐 파일·미확인은 허브가 붙인다.',
  inputSchema: object({ ...reportFields('owner'), commitMessage: text('파일을 바꿨으면 커밋 메시지 한 줄') }, ['result', 'summary']),
};

const verifierReport = {
  description: '검증 결과를 적고 마친다. 규칙은 빠짐없이 적고, 지적은 확실한 것만 적는다. 없으면 빈 배열.',
  inputSchema: object({
    rules: list(object({ id: text('R1'), kept: { type: 'string', enum: ['yes', 'no', 'unknown'], description: '지킴 / 어김 / 읽어서는 알 수 없음' }, why: text('판단한 근거 한 줄') }, ['id', 'kept', 'why']), '규칙마다 하나씩'),
    findings: list(object({ rule: text('어긴 규칙 번호'), file: text('파일'), what: text('무엇이 잘못됐는지 한두 문장', { maxLength: 300 }), repro: text('다시 일으키는 방법. 규칙 번호가 없으면 꼭 적는다', { maxLength: 300 }) }, ['what']), '고쳐야 할 것'),
  }, ['rules', 'findings']),
};

const DEFINITIONS = {
  find_issues: { description: '이 프로젝트에서 비슷한 문제를 찾는다. 완료한 문제도 찾는다.', inputSchema: object({ query: text('증상이나 낱말') }, ['query']) },
  save_issue: {
    description: '문제 카드를 채우거나 고친다. 적은 칸만 바뀐다. 기존 문제의 증상이나 결과를 다시 말한 것이면 sameAs 에 그 번호를 적어 그쪽으로 옮긴다. 새 기능은 옮기지 않는다.',
    inputSchema: object({
      title: text('제목. 40자 안팎', { maxLength: 60 }),
      rules: list(object({ id: text('고칠 규칙이면 R1. 새 규칙이면 뺀다'), kind: { type: 'string', enum: ['must', 'mustNot', 'protect'], description: '해야 하는 것 / 하면 안 되는 것 / 건드리면 안 되는 것' }, text: text('규칙. 이 글만 읽는 검증자도 알아듣게 대상과 기준을 적는다. 예: discounted 의 결과는 1원 아래를 버린 정수다') }, ['kind', 'text']), '더하거나 고칠 규칙'),
      repro: object({ where: text('어디서'), environment: text('어떤 실행 환경'), since: text('언제부터'), frequency: text('항상·가끔') }),
      tried: list(object({ what: text('시도한 것'), revertedWhy: text('되돌린 이유') }, ['what']), '시도한 것'),
      level: { type: 'string', enum: ['L0', 'L1', 'L2', 'L3'], description: 'L0 답변 / L1 한 영역의 작은 수정 / L2 한 영역을 나눔 / L3 여러 영역' },
      levelReason: text('이 단계를 고른 이유 한 줄'), sameAs: number('같은 문제의 번호'),
    }),
  },
  propose_plan: {
    description: 'L2·L3 계획을 올려 승인을 받는다. L2 는 담당 한 명에게 배정 하나만 적고, 작업자로 나누기는 계획 글에 적는다. 승인되면 assignments 가 바로 시작되므로 delegate 를 다시 부르지 않는다. 올린 뒤 턴을 끝낸다.',
    inputSchema: object({
      level: { type: 'string', enum: ['L2', 'L3'] }, reason: text('이 단계인 이유 한 줄'),
      text: text('10줄 이내: 규칙, 누가 무엇을, 고칠 파일 범위, 확인 방법, 위험'), assignments: list(assignment('담당 이름'), '승인되면 시작할 배정', { minItems: 1 }),
    }, ['level', 'reason', 'text', 'assignments']),
  },
  propose_agent: {
    description: '새 담당을 제안한다. 사용자가 승인해야 만들어진다. 올린 뒤 턴을 끝낸다.',
    inputSchema: object({ name: text('이름 20자 이하', { maxLength: 20 }), area: text('맡을 영역'), paths: list(text('경로'), '맡을 경로'), why: text('기존 담당으로 안 되는 이유') }, ['name', 'area', 'paths', 'why']),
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
        where: list(text('src/cart.js: cartTotal, useCart'), '근거가 되는 파일과 그 안의 심볼 이름. fact 는 꼭 적는다'),
      }, ['kind', 'text']), '제안할 기억', { minItems: 1, maxItems: 5 }),
    }, ['items']),
  },
  find_memory: { description: '내 기억에서 찾는다. 배정에 적힌 것 말고 더 있을 때 쓴다.', inputSchema: object({ query: text('찾을 낱말') }, ['query']) },
  use_tool: { description: '등록된 툴을 실행한다. 맞는 툴이 있으면 직접 스크립트를 짜기 전에 먼저 쓴다.', inputSchema: object({ name: text('툴 이름'), args: list({ type: 'string' }, '명령 뒤에 붙일 인자') }, ['name', 'args']) },
};

const ROLE_TOOLS = {
  owner: ['find_issues', 'save_issue', 'propose_plan', 'propose_agent', 'raise_failure', 'ask_user', 'delegate', 'report', 'answer', 'accept', 'send_back', 'read_report'],
  lead: ['delegate', 'report', 'ask_up', 'answer', 'accept', 'send_back', 'read_report', 'suggest_memory', 'find_memory', 'use_tool'],
  worker: ['report', 'ask_up', 'use_tool'],
  verifier: ['report', 'use_tool'],
};

// 이 역할에 여는 도구 목록(MCP tools/list 모양). 등록된 툴이나 쌓인 기억이 없으면 그것을 쓰는 도구는 뺀다
export function toolsForRole(role, usable = [], memory = false) {
  return ROLE_TOOLS[role].filter((name) => (name !== 'use_tool' || usable.length) && (name !== 'find_memory' || memory)).map((name) => {
    if (name === 'report') return { name, ...({ owner: ownerReport, verifier: verifierReport }[role] ?? report(role)) };
    if (name === 'delegate') return {
      name, description: `${role === 'owner' ? '담당' : '작업자'}에게 배정 여러 개를 한 번에 만든다. 만들면 바로 시작한다. 맡긴 뒤 턴을 끝낸다.`,
      inputSchema: object({ assignments: list(assignment(role === 'owner' ? '담당 이름' : '작업자 이름(새로 짓는다)'), '배정', { minItems: 1 }) }, ['assignments']),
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
    const missing = schema.required.filter((key) => value[key] === undefined || value[key] === null).map((key) => `${at ? `${at}.` : ''}${key}: 꼭 필요합니다`);
    const errors = Object.entries(value).flatMap(([key, item]) => {
      const path = `${at ? `${at}.` : ''}${key}`;
      if (!schema.properties[key]) return [`${path}: 없는 칸입니다(${Object.keys(schema.properties).join(', ')})`];
      return item === null ? [] : validate(schema.properties[key], item, path);
    });
    return [...missing, ...errors];
  }
  return [];
}
