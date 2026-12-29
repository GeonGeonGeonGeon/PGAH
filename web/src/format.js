// 시각·크기·이름을 화면 글로 바꾼다.
const two = (value) => String(value).padStart(2, '0');
export const clock = (at) => { const date = new Date(at); return `${two(date.getHours())}:${two(date.getMinutes())}`; };

const dayOf = (at) => { const date = new Date(at); return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime(); };
const daysAgo = (at, now = Date.now()) => Math.round((dayOf(now) - dayOf(at)) / 86400_000);
export const date = (at) => { const day = new Date(at); return `${day.getMonth() + 1}월 ${day.getDate()}일`; };
export const when = (at) => { const days = daysAgo(at); return `${days === 0 ? '오늘' : days === 1 ? '어제' : date(at)} ${clock(at)}`; };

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
// AI 가 일한 총 시간. spent = { ms: 끝난 실행의 합, since: 도는 중이면 셈을 이어 갈 시각 }. 실행한 적이 없거나 서버가 주지 않으면 null
export function total(spent, now = Date.now()) {
  if (!spent || !(spent.ms > 0 || spent.since)) return null;
  const ms = (spent.ms || 0) + (spent.since ? Math.max(0, now - spent.since) : 0);
  return ms < 60_000 ? '총 1분 미만' : `총 ${span(ms)}`;
}
// 충전 시각. 오늘 안이면 시각만
export const chargeAt = (at) => (daysAgo(at) === 0 ? clock(at) : when(at));

// 달러. 보통은 센트까지 적고, 1센트보다 작으면 0 으로 보이지 않게 0 이 아닌 숫자가 두 개 나올 때까지 적는다
export function dollars(value) {
  if (!value) return '$0';
  const digits = value < 0.01 ? { maximumSignificantDigits: 2 } : { minimumFractionDigits: 2, maximumFractionDigits: 2 };
  return `$${value.toLocaleString('en-US', digits)}`;
}
// 쓴 금액. { cost: 달러 합, unpriced: 금액을 모르는 실행 수 }. 모르는 실행은 cost 에 들어 있지 않고, 그런 실행만 있으면 0달러를 쓴 것이 아니다
export const priceOf = ({ cost, unpriced }) => (!cost && unpriced ? '금액 모름' : dollars(cost));
export const unknown = ({ unpriced }) => (unpriced ? `금액을 모르는 실행 ${unpriced}번` : '');
// 총 시간 옆에 적는 금액. 아직 금액의 기록이 없거나 서버가 주지 않으면(재시작 전) null
export const paidText = (paid) => (paid?.cost || paid?.unpriced ? priceOf(paid) : null);

const MB = 1024 * 1024;
export const size = (bytes) => (bytes >= 1024 * MB ? `${(bytes / MB / 1024).toFixed(1)}GB` : bytes >= MB ? `${(bytes / MB).toFixed(1)}MB` : `${Math.max(1, Math.round(bytes / 1024))}KB`);
export const fileName = (path) => path.split('/').pop();

// 사본 방식(Copies.jsx). 서버가 이 화면보다 새것이면 모르는 상태가 올 수 있다
export const copyState = (state) => ({ working: '일하는 중', merging: '합치는 중', kept: '합치지 않은 내용이 있음', merged: '합침' })[state] ?? '상태를 알 수 없음';
// 사본 방식을 켤 수 없는 까닭. 서버(workcopy.js)의 짧은 말을 풀어 쓰고, 모르는 글은 온 그대로 보인다
const NO_COPY = [
  [/^프로젝트 폴더가 없음$/, '프로젝트 폴더를 찾을 수 없습니다.'],
  [/^git 이 설치되어 있지 않음$/, '이 PC 에 git 이 설치되어 있지 않습니다. 사본은 git 으로 만들고 합칩니다.'],
  [/^git 저장소가 아님$/, '이 폴더는 git 저장소가 아닙니다. 사본은 git 으로 만들고 합칩니다.'],
  [/^git 이 이 폴더를 읽지 못함: ([^]*)$/, 'git 이 이 폴더를 읽지 못했습니다. git 이 알린 말: $1'],
  [/^일부 기록만 받은 저장소[^]*$/, '저장소의 지난 기록을 일부만 받아 둔 폴더입니다. 기록을 모두 받으면 켤 수 있습니다.'],
  [/^다른 저장소의 git 객체를 빌려 쓰는 저장소임$/, '다른 저장소의 자료를 빌려 쓰는 저장소입니다. 따로 온전히 받은 폴더에서만 켤 수 있습니다.'],
  [/^일부 파일만 받은 저장소[^]*$/, '저장소의 파일을 일부만 받아 둔 폴더입니다. 파일을 모두 받으면 켤 수 있습니다.'],
  [/^하위 저장소[^]*$/, '안에 다른 저장소를 이어 둔 것(submodule)이 있습니다. 이런 프로젝트는 아직 사본으로 만들지 못합니다.'],
  [/^안에 다른 git 저장소가 있음: ([^]*)$/, '프로젝트 안에 다른 git 저장소가 들어 있습니다: $1'],
  [/^저장소가 이 폴더를 통째로 무시함$/, '위쪽 폴더의 git 저장소가 이 폴더를 통째로 빼 두었습니다(.gitignore).'],
  [/^사본을 둘 곳이 없음 · ([^]*)$/, '사본을 둘 만한 폴더를 찾지 못했습니다. 살펴본 곳: $1'],
];
export function copyWhy(why) {
  const known = NO_COPY.find(([pattern]) => pattern.test(why ?? ''));
  return known ? why.replace(...known) : why || '까닭을 알 수 없습니다.';
}

export const STEPS = ['대기', '계획', '작업', '검증', '완료'];
export const EFFORT = { low: '낮음', medium: '보통', high: '높음', xhigh: '매우 높음', max: '최대' };
export const PROVIDER = { claude: 'Claude', codex: 'Codex', fake: '시험용' };
export const ROLES = [
  { id: 'owner', name: '오너', what: '나와 대화하고 일을 나눕니다' },
  { id: 'lead', name: '담당', what: '맡은 영역을 계획하고 결과를 모읍니다' },
  { id: 'worker', name: '작업자', what: '나눠 받은 일을 합니다' },
  { id: 'verifier', name: '검증자', what: '결과 보고가 맞는지 한 번 확인합니다' },
];
export function modelName(models, choice) {
  if (choice === 'off') return '사용 안 함';
  const model = models.find((item) => item.id === choice?.id);
  return model ? `${model.label}${choice.effort ? ` · ${EFFORT[choice.effort]}` : ''}` : '고르지 않음';
}
