// 도구 호출 한 번을 사람이 읽을 한 줄로 바꾼다. 조직도의 '지금 하는 일'과 진행 기록이 함께 쓴다.
import { isTestCommand } from '../shared/commands.js';

const base = (file) => String(file).replace(/\\/g, '/').split('/').pop();
const cut = (text, max) => { const flat = String(text).replace(/\s+/g, ' ').trim(); return flat.length > max ? `${flat.slice(0, max)}…` : flat; };

const HUB = {
  find_issues: '비슷한 문제 찾기', save_issue: '문제 카드 적기', split_issue: '새 문제로 떼어 내기',propose_plan: '계획 올리기', propose_agent: '새 담당 만들기', edit_agent: '담당 정보 고치기', read_memories: '담당들의 기억 보기', split_agent: '담당 나누기', move_memories: '기억 옮기기', stop_assignment: '맡긴 일 멈추기', edit_assignment: '맡긴 일 고치기', rerun_assignment: '맡긴 일 다시 실행하기', raise_failure: '실패 알리기', ask_user: '질문 올리기',
  delegate: '일 나눠 맡기기', report: '보고하기', ask_up: '위에 묻기', answer: '질문에 답하기', accept: '보고 받아들이기', send_back: '되돌려 보내기', read_report: '보고 원문 읽기', use_tool: '등록된 툴 쓰기', suggest_memory: '기억할 것 제안하기', find_memory: '지난 기억 찾기',
};
const ACTS = {
  Read: ['읽는 중', '읽음', 'file_path'], view_image: ['그림 보는 중', '그림 봄', 'path'], Grep: ['찾는 중', '찾음', 'pattern'], Glob: ['찾는 중', '찾음', 'pattern'],
  WebSearch: ['웹에서 찾는 중', '웹 검색', 'query'], WebFetch: ['웹 페이지 읽는 중', '웹 페이지 읽음', 'url'], Agent: ['코드 살펴보는 중', '코드 살펴봄', null], Task: ['코드 살펴보는 중', '코드 살펴봄', null],
};

// 잘려서 풀 수 없는 입력도 있어 한 칸만 따로 찾는다
function field(input, key) {
  if (!key || !input) return null;
  try { return JSON.parse(input)[key] ?? null; } catch { return new RegExp(`"${key}":"((?:[^"\\\\]|\\\\.)*)`).exec(input)?.[1] ?? null; }
}

// { now: '하는 중', done: '한 일', target: '무엇을' }
export function describeTool({ name, command, data }) {
  if (command) return isTestCommand(command) ? { now: '테스트·빌드 돌리는 중', done: '테스트·빌드', target: cut(command, 200) } : { now: '명령 실행 중', done: '명령', target: cut(command, 200) };
  if (data?.edit) return { now: '고치는 중', done: '고침', target: (data.files ?? []).map(base).join(', ') };
  const hub = HUB[/^mcp__hub__(\w+)$/.exec(name)?.[1]];
  if (hub) return { now: `${hub} 중`, done: hub, target: '' };
  const act = ACTS[name];
  if (act) { const target = field(data?.input, act[2]); return { now: act[0], done: act[1], target: target ? cut(act[2].endsWith('path') ? base(target) : target, 120) : '' }; }
  const server = /^mcp__(\w+?)__/.exec(name)?.[1];
  return server ? { now: `${server} 로 찾는 중`, done: `${server} 도구`, target: name.split('__').pop() } : { now: '도구 쓰는 중', done: '도구', target: name ?? '' };
}

export function nowText(event) {
  if (!event) return '시작하는 중';
  if (event.kind === 'text') return '생각을 정리하는 중';
  const { now, target } = describeTool(event);
  if (event.command) return `${now} · ${target}`;
  return target ? `${target} ${now}` : now;
}
