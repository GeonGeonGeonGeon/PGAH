// 오너와 나눈 말. 마지막 답변이 곧 결과이고, 확인한 것·미확인·커밋 메시지만 그 아래에 붙는다.
import { memo, useEffect, useRef, useState } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { Lightbox } from '@astryxdesign/core/Lightbox';
import { Link } from '@astryxdesign/core/Link';
import { call } from './api.js';
import { clock, dayTitle, sameDay, size, when } from './format.js';
import { Fold, Level, LevelGuide, copy } from './parts.jsx';
import { Rich } from './Rich.jsx';
import { act } from './store.js';
import { problem, toast } from './toasts.js';

// ── 진행 기록 ── 한 줄로 접어 두고 실패 수만 드러낸다
export function LogLines({ items, more }) {
  return (
    <div className="steplog" tabIndex={0} role="group" aria-label="진행 기록">
      {more && <span className="small">앞의 기록은 너무 많아 뺐습니다</span>}
      {items.map((item) => (
        <div key={item.id} style={{ flexWrap: 'wrap' }}>
          <span className="at">{clock(item.at)}</span><span className="by">{item.who}</span><span className={`act${item.failed ? ' tone-fail' : ''}`}>{item.act}{item.failed ? ' · 실패' : ''}</span><span className="target" style={{ flex: 1 }}>{item.target}</span>
          {item.output && <pre style={{ width: '100%' }}>{item.output}</pre>}
        </div>
      ))}
      {!items.length && <span className="small">기록이 없습니다</span>}
    </div>
  );
}

// 펼친 진행 기록. 다시 읽다가 실패하면 앞서 읽은 것은 남기고 까닭을 함께 보인다
export function LogBody({ data, error, onReload }) {
  return (
    <>
      {error && <p className="quiet unread"><span className="tone-fail" role="alert">진행 기록을 읽지 못했습니다: {error}</span> <button type="button" className="mdlink" onClick={onReload}>다시 읽기</button></p>}
      {data ? <LogLines {...data} /> : !error && <p className="quiet" role="status">읽는 중</p>}
    </>
  );
}

const LogFold = memo(({ issueId, log }) => {
  const [open, setOpen] = useState(false);
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [turn, setTurn] = useState(0);
  useEffect(() => {
    if (!open) return undefined;
    let isOld = false; // 늦게 온 앞의 답이 새 답을 덮지 않게 한다
    setError(null);
    call(`/issues/${issueId}/log?after=${log.after}`).then((value) => { if (!isOld) setData(value); }, (failed) => { if (!isOld) setError(failed.message); });
    return () => { isOld = true; };
  }, [open, issueId, log, turn]);
  return (
    <div>
      <button type="button" className="fold" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? '▾' : '▸'} 진행 기록 {log.count}개 · <span className={log.failed ? 'tone-fail' : undefined}>실패 {log.failed}</span></button>
      {open && <LogBody data={data} error={error} onReload={() => setTurn(turn + 1)} />}
    </div>
  );
});

function Files({ files }) {
  const [shown, setShown] = useState(null);
  if (!files.length) return null;
  const pictures = files.filter((file) => file.mime && !file.gone);
  const media = pictures.map((file) => ({ src: `/api/attachments/${file.id}`, alt: file.name }));
  return (
    <div className="pics">
      {pictures.map((file, index) => <button key={file.id} type="button" className="pic" aria-label={`${file.name} 크게 보기`} onClick={() => setShown(index)}><img src={`/api/attachments/${file.id}`} alt={file.name} loading="lazy" /></button>)}
      {files.filter((file) => file.gone).map((file) => <span key={file.id} className="small">{file.name} · 오래돼 정리함</span>)}
      {files.filter((file) => !file.mime && !file.gone).map((file) => <Link key={file.id} type="inherit" href={`/api/attachments/${file.id}`} download={file.name} hasUnderline>{file.name} · {size(file.size)}</Link>)}
      {shown !== null && <Lightbox isOpen onOpenChange={() => setShown(null)} media={media} defaultIndex={shown} hasZoom />}
    </div>
  );
}

// ── 결과 ──
// 처음에는 요약만 보인다. 나머지는 무엇이 몇 개 있는지만 드러내고 누르면 펼친다
function Checks({ result }) {
  if (!result.checks.length) return null;
  const confirm = (check) => act(() => call(`/reports/${check.reportId}/confirm`, { checkId: check.id }));
  return (
    <Fold title={`확인한 항목 ${result.checks.length}개`}>
      <LevelGuide />
      <div className="rows">
        {result.checks.map((check) => (
          <div className="row" key={`${check.reportId}:${check.id}`}>
            <Level is={check.level} />
            <div className="grow">{check.what}<div className="what">{check.by}{check.command && <> · <span className="mono">{check.command}</span></>}{check.reason && ` · ${check.reason}`}</div></div>
            {check.level !== '사용자 확인' && <Button size="sm" label="직접 확인함" tooltip="내가 직접 눌러 보고 맞았을 때 누릅니다" onClick={() => confirm(check)} />}
          </div>
        ))}
      </div>
    </Fold>
  );
}

function Unverified({ items, reportId }) {
  const [sending, setSending] = useState(null);
  if (!items.length) return null;
  const confirm = async (item) => { setSending(item.tag); await act(() => call(`/reports/${reportId}/confirm-unverified`, { tag: item.tag })); setSending(null); };
  const left = items.filter((item) => !item.done).length;
  const solved = items.length - left;
  return (
    <Fold title={<>{left > 0 && <b className="tone-ask">미확인 {left}개</b>}{left > 0 && solved > 0 && ' · '}{solved > 0 && `미확인이었다가 해결됨 ${solved}개`}</>}>
      <div className="rows">
        {items.map((item) => (
          <div className="row" key={item.tag}>
            <div className="grow"><span style={item.done ? { textDecoration: 'line-through', opacity: 0.6 } : undefined}>{item.text}</span>{item.done && item.byUser && <div className="what">내가 직접 확인함</div>}</div>
            {!item.done && <Button size="sm" label="직접 확인함" tooltip="내가 직접 보고 맞았을 때 누릅니다" isDisabled={sending !== null} onClick={() => confirm(item)} />}
          </div>
        ))}
      </div>
    </Fold>
  );
}

// 허브가 작업 전후 파일을 견줘 찾은 것. 보고한 쪽이 말하지 않아도 드러낸다
const FOUND = [['outside', '맡은 경로 밖에서 바뀐 파일'], ['unreported', '보고에 빠진 파일']];
const Found = ({ files }) => FOUND.map(([key, title]) => files[key].length > 0 && <Fold key={key} title={<b className="tone-ask">{title} {files[key].length}개</b>}><ul className="marks">{files[key].map((file) => <li key={file} className="mono">{file}</li>)}</ul></Fold>);
// 작은 수정이라 일부러 건너뛴 것(small)은 탈이 난 것이 아니라 경고 색을 쓰지 않는다. 검증한 것으로 보여서도 안 된다
function Verified({ done, small, text }) {
  if (done) return <div className="small" title={text}>검증 반영됨</div>;
  return <div className="small">{small ? '검증 건너뜀' : <span className="tone-ask">검증 못 함</span>} · {text}</div>;
}

const done = (title) => toast({ title, ms: 2500, key: 'copied' });
const take = (text, title) => copy(text).then(() => done(title), (error) => toast({ title: '복사하지 못했습니다', text: error.message, tone: 'error', ms: 6000, key: 'copied' }));
// 답변의 원문. 접어 둔 자세한 내용까지 담는다
export const wordsOf = ({ text, result }) => [text, result?.details].filter(Boolean).join('\n\n');

function Commit({ issueId, message, fileCount }) {
  const copyFiles = async () => {
    try {
      const { files } = await call(`/issues/${issueId}/changes`);
      await copy(files.filter((file) => file.state !== 'undone').map((file) => file.path).join('\n'));
      done('파일 경로를 복사했습니다');
    } catch (error) { problem(error.message); }
  };
  return (
    <div className="box said">
      <b>커밋 메시지</b> <span className="quiet">커밋은 직접 합니다</span>
      <div className="row"><span className="grow mono">{message}</span><Button size="sm" label="메시지 복사" onClick={() => take(message, '메시지를 복사했습니다')} />{fileCount > 0 && <Button size="sm" label={`파일 ${fileCount}개 복사`} onClick={copyFiles} />}</div>
    </div>
  );
}

const Owner = memo(({ message, isLast, issueId, fileCount, onDetail }) => {
  const { result } = message;
  return (
    <>
      <div className="said" data-answer>
        <div className="who">오너<time>{clock(message.at)}</time><Button size="sm" variant="ghost" label="답변 복사" onClick={() => take(wordsOf(message), '답변을 복사했습니다')} /></div>
        <div className="box">
          <Rich>{message.text}</Rich>
          {result && (
            <div style={{ display: 'grid', gap: 8, marginTop: 10 }}>
              {result.details && <Fold title="자세히"><div style={{ marginTop: 6 }}><Rich level={4}>{result.details}</Rich></div></Fold>}
              <Unverified items={result.unverified} reportId={result.reportId} />
              <Found files={result.files} />
              <Checks result={result} />
              {result.verified && <Verified {...result.verified} />}
              {result.originals.length > 0 && <div className="quiet">보고 원문: {result.originals.map((item, index) => <span key={item.id}>{index > 0 && ' · '}<button type="button" className="mdlink" onClick={() => onDetail(item.id)}>{item.name}</button></span>)}</div>}
            </div>
          )}
        </div>
      </div>
      {isLast && result?.commitMessage && <Commit issueId={issueId} message={result.commitMessage} fileCount={fileCount} />}
    </>
  );
});

function Mine({ message }) {
  const [open, setOpen] = useState(false);
  const plan = message.approval?.status === 'approved' && message.approval.text;
  return (
    <div className="me">
      <div className="who">나<time>{clock(message.at)}</time></div>
      <div className="mine">
        {message.text}
        <Files files={message.files} />
        {plan && <div><button type="button" className="fold" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? '▾' : '▸'} 승인한 계획</button>{open && <div style={{ whiteSpace: 'normal' }}><Rich level={4}>{plan}</Rich></div>}</div>}
      </div>
    </div>
  );
}

// 다른 문제의 배정을 멈췄다는 줄에서 바로 다시 실행한다. 지금 할 수 있는지는 서버가 정해 rerun 으로 준다
function Rerun({ messageId, assignmentId }) {
  const sending = useRef(false); // 단추가 막힌 모습으로 바뀌기 전에 또 눌려도 한 번만 보낸다
  const [busy, setBusy] = useState(false);
  const run = async () => {
    if (sending.current) return;
    sending.current = true; setBusy(true);
    await act(() => call(`/assignments/${assignmentId}/rerun`, { messageId }));
    sending.current = false; setBusy(false);
  };
  return <div className="acts"><Button size="sm" label="다시 실행" tooltip="멈춘 일을 이어서 합니다. 화면은 이 문제에 그대로 있습니다" isDisabled={busy} onClick={run} /></div>;
}
const Notice = ({ message }) => <div className={`center${message.text.includes('\n') ? ' lines' : ''}`}>{message.text}{message.rerun && <Rerun messageId={message.id} assignmentId={message.rerun.assignmentId} />}</div>;

const Say = memo(({ message, ...rest }) => (message.sender === 'user' ? <Mine message={message} /> : message.sender === 'owner' ? <Owner message={message} {...rest} /> : <Notice message={message} />));

export function Messages({ view, onDetail }) {
  const { issue, messages, logs, fileCount } = view;
  const after = new Map(logs.map((log) => [log.after, log]));
  const last = messages.findLast((message) => message.sender === 'owner')?.id;
  return (
    <>
      {messages.map((message, index) => (
        <div key={message.id} style={{ display: 'contents' }}>
          {(index === 0 || !sameDay(messages[index - 1].at, message.at)) && <div className="day">{dayTitle(message.at)}</div>}
          <Say message={message} isLast={message.id === last} issueId={issue.id} fileCount={message.id === last ? fileCount : 0} onDetail={onDetail} />
          {after.get(message.id)?.count > 0 && <LogFold issueId={issue.id} log={after.get(message.id)} />}
        </div>
      ))}
      {issue.status === 'done' && <div className="center">{when(issue.closedAt)} 에 완료했습니다</div>}
    </>
  );
}
