// 할 수 있는 동작의 목록. 화면이 떠 있는 동안 자기가 처리할 동작을 걸어 두고, 단축키와 명령 팔레트가 이름으로 부른다.
import { useEffect, useRef } from 'react';

// 팔레트에 보이는 순서
export const ACTIONS = [
  { id: 'complete', label: '이 문제 완료' },
  { id: 'reopen', label: '완료 취소' },
  { id: 'changes', label: '변경 파일 보기' },
  { id: 'stop', label: '이 문제 중단', hint: '담당과 작업자 모두 멈춤' },
  { id: 'models', label: '이번 문제만 모델 바꾸기' },
  { id: 'hold', label: '이 문제 보류하거나 풀기' },
  { id: 'next-todo', label: '다음 답할 것' },
  { id: 'next-running', label: '다음 진행 중 문제' },
  { id: 'prev-running', label: '이전 진행 중 문제' },
  { id: 'input', label: '입력창으로 가기' },
  { id: 'new', label: '새 요청' },
  { id: 'new-hub', label: '허브 프로젝트에 새 요청' },
  { id: 'home', label: '홈' },
  { id: 'recent', label: '최근 작업 보기', hint: '완료한 문제 포함' },
  { id: 'search', label: '문제 검색', hint: '입력칸 밖에서는 / 키' },
  { id: 'add-project', label: '프로젝트 추가', hint: '전에 제거한 것도 다시 추가' },
  { id: 'trains', label: '순환선 보기', hint: '모든 프로젝트의 담당을 기차로' },
  { id: 'usage', label: '사용량 보기', hint: '쓴 금액, 한도, 금액 알림' },
  { id: 'md',label: 'MD 리더 열기' },
  { id: 'settings', label: '설정' },
  { id: 'toggle-left', label: '왼쪽 패널 접기·펴기' },
  { id: 'toggle-right', label: '오른쪽 패널 접기·펴기' },
  { id: 'restart', label: '빌드 후 재시작', hint: '실행 중인 일은 끊기지 않음' },
];
export const PALETTE = { id: 'palette', label: '명령 팔레트', hint: '모든 동작을 찾아 실행' };
// 키를 정할 수 있는 모든 것
export const KEYED = [...ACTIONS, PALETTE];

const handlers = new Map(); // 동작 → 나중에 건 것이 먼저인 목록
export const canRun = (id) => Boolean(handlers.get(id)?.length);
export function runAction(id) { return handlers.get(id)?.at(-1)?.current?.(); }

// { 동작: 함수 | null }. null 이면 지금은 할 수 없는 동작이다. base 는 다른 화면이 걸지 않았을 때만 쓰는 바탕이다
export function useActions(map, { base = false } = {}) {
  const refs = useRef({});
  for (const [id, run] of Object.entries(map)) { refs.current[id] ??= { current: null }; refs.current[id].current = run; }
  const ids = Object.keys(map).filter((id) => map[id]).join(' ');
  useEffect(() => {
    const own = ids.split(' ').filter(Boolean).map((id) => [id, refs.current[id]]);
    for (const [id, ref] of own) handlers.set(id, base ? [ref, ...(handlers.get(id) ?? [])] : [...(handlers.get(id) ?? []), ref]);
    return () => { for (const [id, ref] of own) handlers.set(id, handlers.get(id).filter((item) => item !== ref)); };
  }, [ids]);
}
// Alt+↑↓ 도 같은 방식으로 건다. 화면마다 옮길 목록이 다르다
export function runMove(step) { handlers.get('move')?.at(-1)?.current?.(step); }
