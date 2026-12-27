// 여러 화면이 함께 쓰는 작은 부품.
import { useEffect, useState } from 'react';
import { effective } from './shortcuts.js';
import { useHub } from './store.js';
import { PROVIDER, chargeAt, span } from './format.js';

// 상태 모양 ● ◆ ■ ✓ ○ ‖. 글꼴마다 크기가 달라 글자 대신 그린다
const MARKS = {
  run: ['실행', <circle cx="7" cy="7" r="4.5" />], ask: ['답 필요', <path d="M7 1.4L12.6 7 7 12.6 1.4 7z" />], fail: ['실패', <rect x="2.5" y="2.5" width="9" height="9" />],
  ok: ['완료', <path d="M2.2 7.4l3.3 3.4 6.3-7.4" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" />],
  wait: ['대기', <circle cx="7" cy="7" r="4" fill="none" stroke="currentColor" strokeWidth="1.5" />], lim: ['한도 충전 기다림', <path d="M3.4 2h2.2v10H3.4zM8.4 2h2.2v10H8.4z" />],
};
export const Mark = ({ is }) => <svg className={`mark ${is}`} viewBox="0 0 14 14" width="14" height="14" fill="currentColor" role="img" aria-label={MARKS[is][0]}><title>{MARKS[is][0]}</title>{MARKS[is][1]}</svg>;

const LEVELS = { 판단: [1, '코드를 읽고 판단만 함'], 검사됨: [2, '테스트를 실제로 돌림'], 실행됨: [3, '앱을 켜서 확인함'], '사용자 확인': [4, '내가 직접 눌러 봄'] };
export const Level = ({ is }) => (is ? <span className={`level l${LEVELS[is][0]}`} title={LEVELS[is][1]}>{is}</span> : null);

// 감싼 단추에 단축키 힌트를 붙인다. Alt 를 누르고 있으면 보인다
export function Keyed({ id, wide = false, children }) {
  const { state } = useHub();
  return <span className={`keyed${wide ? ' wide' : ''}`} data-shortcut={effective(state?.settings.shortcuts)[id]}>{children}</span>;
}

function useNow(ms = 30_000) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => { const timer = setInterval(() => setNow(Date.now()), ms); return () => clearInterval(timer); }, [ms]);
  return now;
}
// 시작한 지 얼마나 됐는지. 1분이 안 되면 비워 둔다
export function Since({ at }) {
  const now = useNow();
  return at && now - at >= 60_000 ? ` · ${span(now - at)}` : null;
}

const WINDOWS = [['five_hour', '5시간'], ['seven_day', '주간']];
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
              {name} {Math.round(item.used * 100)}%{item.resetsAt && (full ? ` · ${chargeAt(item.resetsAt)} 충전` : id === 'five_hour' && <span className="more"> · {span(item.resetsAt - now)} 뒤 충전</span>)}
            </span>
          );
        }),
      ])}
    </div>
  );
}

export const Top = ({ mark = null, title, children }) => <header className="top">{mark && <Mark is={mark} />}<h1 title={title}>{title}</h1>{children}</header>;

export async function copy(text) { await navigator.clipboard.writeText(text); }
