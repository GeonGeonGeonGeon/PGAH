// 여러 화면이 함께 쓰는 작은 부품.
import { useEffect, useState } from 'react';
import { effective } from './shortcuts.js';
import { go, issuePath, useRoute } from './route.js';
import { useHub } from './store.js';
import { PROVIDER, chargeAt, madeOf, paidText, span, total, unknown } from './format.js';

// 상태 모양 ◆ ■ ✓ ○ ‖ □(내가 중단시킴) 와 깃발(완료대기), 도는 중에만 도는 고리. 고리는 가운데가 차 있어 멈춰 두어도 빈 원(대기)과 다르다.
// 글꼴마다 크기가 달라 글자 대신 그린다
const MARKS = {
  run: ['도는 중', <><circle cx="7" cy="7" r="2.6" /><path d="M7 1.3A5.7 5.7 0 1 1 1.3 7" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" /></>], ask: ['응답대기',<path d="M7 1.4L12.6 7 7 12.6 1.4 7z" />], fail: ['실패', <rect x="2.5" y="2.5" width="9" height="9" />],
  ok: ['완료', <path d="M2.2 7.4l3.3 3.4 6.3-7.4" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" />],
  review: ['완료대기', <path d="M3 1.4h1.5v.9h7.9L10.1 5.2l2.3 2.9H4.5v4.5H3z" />],
  wait: ['대기', <circle cx="7" cy="7" r="4" fill="none" stroke="currentColor" strokeWidth="1.5" />], lim: ['한도 충전 기다림', <path d="M3.4 2h2.2v10H3.4zM8.4 2h2.2v10H8.4z" />],
  stop: ['중단', <rect x="2.7" y="2.7" width="8.6" height="8.6" rx="1" fill="none" stroke="currentColor" strokeWidth="1.9" />],
};
// 서버가 이 화면보다 새것이면 모르는 상태가 올 수 있다. 그때는 '대기' 모양으로 보인다
export function Mark({ is }) {
  const known = Object.hasOwn(MARKS, is) ? is : 'wait';
  const [name, shape] = MARKS[known];
  return <svg className={`mark ${known}`} viewBox="0 0 14 14" width="14" height="14" fill="currentColor" role="img" aria-label={name}><title>{name}</title>{shape}</svg>;
}
// 서버가 정한 진행 상태의 글. 도는 중이거나 눈여겨볼 것만 상태 모양과 같은 색으로 드러내고, 멈춰 기다리는 것은 흐리게 둔다
export const toneOf = (mark) => (['run', 'ask', 'review', 'fail', 'lim', 'stop'].includes(mark) ? ` tone-${mark}` : '');
export const Progress = ({ of: { mark, progress } }) => (progress ? <span className={`progress${toneOf(mark)}`}>{progress}</span> : null);

// 문제의 번호. 오너와 허브가 대화에서 부르는 번호(issue.id)다. 제목이 잘려도 남게 제목 글의 맨 앞에 둔다
export const No = ({ id }) => <><span className="no">#{id}</span> </>;

const LEVELS = { 판단: [1, '코드를 읽고 판단만 함'], 검사됨: [2, '테스트를 실제로 돌림'], 실행됨: [3, '앱을 켜서 확인함'], '사용자 확인': [4, '내가 직접 눌러 봄'] };
// 서버가 이 화면보다 새것이면 모르는 등급이 올 수 있다. 그때는 이름만 보인다
export function Level({ is }) {
  const [rank, meaning] = Object.hasOwn(LEVELS, is) ? LEVELS[is] : [1];
  return is ? <span className={`level l${rank}`} title={meaning}>{is}</span> : null;
}
// 등급의 뜻. 휴대폰에서는 title 을 볼 수 없어 등급을 늘어놓는 곳에 글로 함께 둔다
export const LevelGuide = () => <dl className="levels" aria-label="등급의 뜻">{Object.entries(LEVELS).map(([name, [, meaning]]) => <div key={name}><dt><Level is={name} /></dt><dd>{meaning}</dd></div>)}</dl>;

// 기다리게 만든 작업(blocker). 다른 문제의 것이면 눌러서 그 문제로 가고, 이 문제의 것이면 갈 곳이 없어 글로만 보인다
export const ANSWER = '답하면 풀립니다';
export function Blocker({ of: blocker }) {
  const { id: here } = useRoute();
  const { issueId, title, name, line, needsMe } = blocker;
  const isHere = issueId === here;
  const hint = [title, [name, line].filter(Boolean).join(' · '), needsMe && `내 답을 기다리는 중 · ${ANSWER}`].filter(Boolean).join('\n');
  const inside = <>
    <span className="small">막고 있는 작업</span><b>{isHere ? '이 문제 안의 일' : title}</b>{name && <span className="by">{name}</span>}
    {needsMe ? <span className="tone-ask">내 답을 기다리는 중 · <b>{ANSWER}</b></span> : line && <span className="by">{line}</span>}
    {!isHere && <span className="tone-run">열기 ›</span>}
  </>;
  const look = `blocker${needsMe ? ' need' : ''}`;
  return isHere ? <div className={look} title={hint}>{inside}</div> : <button type="button" className={look} title={hint} onClick={() => go(issuePath(issueId))}>{inside}</button>;
}

// 감싼 단추에 단축키 힌트를 붙인다. Alt 를 누르고 있으면 보인다
export function Keyed({ id, wide = false, children }) {
  const { state } = useHub();
  return <span className={`keyed${wide ? ' wide' : ''}`} data-shortcut={effective(state?.settings.shortcuts)[id]}>{children}</span>;
}

// 제목만 보이고 누르면 펼친다
export function Fold({ title, children }) {
  const [open, setOpen] = useState(false);
  return <div><button type="button" className="fold" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? '▾' : '▸'} {title}</button>{open && children}</div>;
}

export function useNow(ms = 30_000) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => { if (!ms) return undefined; const timer = setInterval(() => setNow(Date.now()), ms); return () => clearInterval(timer); }, [ms]);
  return now;
}
// 시작한 지 얼마나 됐는지. 1분이 안 되면 비워 둔다
export function Since({ at }) {
  const now = useNow();
  return at && now - at >= 60_000 ? ` · ${span(now - at)}` : null;
}

// AI 가 일한 총 시간의 글. 도는 중일 때만 시계를 돌린다. 실행한 적이 없으면 null
export function useTotal(spent) {
  useNow(spent?.since ? 15_000 : 0);
  return total(spent);
}
export const TOTAL_HINT = 'AI가 실제로 일한 시간만 더했습니다. 답이나 충전을 기다린 시간은 뺍니다';
export function Total({ spent }) {
  const text = useTotal(spent);
  return text && <span className="total" title={TOTAL_HINT}>{text}</span>;
}
// 쓴 금액. 총 시간과 같은 범위의 합이고, AI 가 한 번의 일을 마칠 때마다 더해진다
export function Paid({ paid }) {
  const text = paidText(paid);
  return text && <span className="paid" title={['쓴 금액입니다. AI가 한 번의 일을 마칠 때마다 더해집니다', paid.estimated && '금액을 알려 주지 않는 AI의 몫은 공식 단가로 계산한 추정입니다', madeOf(paid), unknown(paid) && `${unknown(paid)}은 더하지 않았습니다`].filter(Boolean).join('\n')}>{text}</span>;
}
export const Worked = ({ of: { spent, paid } }) => <span className="worked"><Total spent={spent} /><Paid paid={paid} /></span>;

export const WINDOWS = [['five_hour', '5시간'], ['seven_day', '주간']];
export function Usage() {
  const { state } = useHub();
  const now = useNow();
  if (!state?.usage.length) return null;
  return (
    <div className="usage" aria-label="AI 사용량">
      {[...new Set(state.usage.map((item) => item.provider))].flatMap((provider) => [
        <span key={provider}>{PROVIDER[provider] ?? provider}</span>,
        ...WINDOWS.map(([id, name]) => {
          const item = state.usage.find((entry) => entry.provider === provider && entry.window === id);
          if (!item) return <span key={provider + id} />;
          // 충전 시각이 지났으면 그 전에 읽은 값은 더는 맞지 않는다
          if (item.resetsAt && item.resetsAt <= now) return <span key={provider + id}>{name} 충전됨</span>;
          const full = item.used >= 1;
          return (
            <span key={provider + id} className={full ? 'tone-lim' : undefined} title={item.resetsAt ? `${chargeAt(item.resetsAt)} 충전 · ${chargeAt(item.at)} 에 확인` : undefined}>
              {name} {Math.round(item.used * 100)}%{item.resetsAt && <> · {full && <span className="more">{chargeAt(item.resetsAt)}, </span>}{span(Math.max(60_000, item.resetsAt - now))} 뒤<span className="more"> 충전</span></>}
            </span>
          );
        }),
      ])}
    </div>
  );
}

export const Top = ({ mark = null, no = null, title, children }) => <header className="top">{mark && <Mark is={mark} />}<h1 title={title}>{no && <No id={no} />}{title}</h1>{children}</header>;

// 휴대폰이 http 주소로 열면 navigator.clipboard 가 없다. 그때는 안 보이는 칸의 글을 골라 브라우저의 복사 명령으로 복사한다
function copyBySelecting(text) {
  const was = document.activeElement;
  const area = Object.assign(document.createElement('textarea'), { value: text, readOnly: true });
  area.style.cssText = 'position:fixed;top:0;left:0;opacity:0;font-size:16px';
  (was?.closest('dialog') ?? document.body).append(area); // 창이 열려 있으면 그 밖의 칸은 고를 수 없다
  try {
    area.focus({ preventScroll: true });
    area.setSelectionRange(0, text.length);
    return document.execCommand('copy');
  } finally { area.remove(); was?.focus({ preventScroll: true }); }
}
export async function copy(text) {
  try { await navigator.clipboard.writeText(text); } catch {
    if (!copyBySelecting(text)) throw new Error('브라우저가 복사를 막았습니다. 글을 직접 골라 복사해 주세요');
  }
}
