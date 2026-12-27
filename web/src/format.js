// 시각·크기·이름을 화면 글로 바꾼다.
const two = (value) => String(value).padStart(2, '0');
export const clock = (at) => { const date = new Date(at); return `${two(date.getHours())}:${two(date.getMinutes())}`; };

const dayOf = (at) => { const date = new Date(at); return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime(); };
const daysAgo = (at, now = Date.now()) => Math.round((dayOf(now) - dayOf(at)) / 86400_000);
export const when = (at) => { const days = daysAgo(at); const date = new Date(at); return `${days === 0 ? '오늘' : days === 1 ? '어제' : `${date.getMonth() + 1}월 ${date.getDate()}일`} ${clock(at)}`; };

// 최근 작업을 묶는 이름. 이번 주는 월요일부터다
export function groupOf(at, now = Date.now()) {
  const days = daysAgo(at, now);
  if (days <= 0) return '오늘';
  if (days === 1) return '어제';
  return days <= (new Date(now).getDay() + 6) % 7 ? '이번 주' : '그 이전';
}

export function span(ms) {
  const minutes = Math.max(0, Math.round(ms / 60_000));
  if (minutes < 60) return `${minutes}분`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours}시간${minutes % 60 ? ` ${minutes % 60}분` : ''}` : `${Math.floor(hours / 24)}일${hours % 24 ? ` ${hours % 24}시간` : ''}`;
}
// 충전 시각. 오늘 안이면 시각만
export const chargeAt = (at) => (daysAgo(at) === 0 ? clock(at) : when(at));

export const size = (bytes) => (bytes >= 1048576 ? `${(bytes / 1048576).toFixed(1)}MB` : `${Math.max(1, Math.round(bytes / 1024))}KB`);
export const fileName = (path) => path.split('/').pop();

export const STEPS = ['요청 정리', '계획 승인', '진행', '검증', '결과 보고', '완료'];
export const EFFORT = { low: '낮음', medium: '보통', high: '높음', xhigh: '매우 높음', max: '최대' };
export const PROVIDER = { claude: 'Claude', codex: 'Codex', fake: '시험용' };
export const ROLES = [
  { id: 'owner', name: '오너', what: '나와 대화하고 일을 나눕니다' },
  { id: 'lead', name: '담당', what: '맡은 영역을 계획하고 결과를 모읍니다' },
  { id: 'worker', name: '작업자', what: '나눠 받은 일을 합니다' },
  { id: 'verifier', name: '검증자', what: '규칙을 지켰는지 따로 확인합니다' },
];
export function modelName(models, choice) {
  if (choice === 'off') return '사용 안 함';
  const model = models.find((item) => item.id === choice?.id);
  return model ? `${model.label}${choice.effort ? ` · ${EFFORT[choice.effort]}` : ''}` : '고르지 않음';
}
