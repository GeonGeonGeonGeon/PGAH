// 설정의 '오래된 파일'. 닫은 지 30일 지난 문제의 첨부와 보관본을 보여 주고, 확인하면 지운다.
import { useEffect, useState } from 'react';
import { AlertDialog } from '@astryxdesign/core/AlertDialog';
import { Button } from '@astryxdesign/core/Button';
import { call } from './api.js';
import { size, when } from './format.js';
import { act, useHub } from './store.js';
import { problem, toast } from './toasts.js';

const SHOWN = 8;

export function Cleanup() {
  const { state } = useHub();
  const [data, setData] = useState(null);
  const [asking, setAsking] = useState(false);
  const load = () => call('/cleanup').then(setData, (error) => problem(error.message));
  // 서버가 폴더 크기를 모두 재는 일이라, 문제가 열리고 닫히거나 실행이 시작되고 끝날 때만 다시 읽는다
  const version = JSON.stringify([state.issues.map((issue) => issue.id), state.issues.some((issue) => issue.now?.since)]);
  useEffect(() => { load(); }, [version]);
  const run = async () => {
    setAsking(false);
    const done = await act(() => call('/cleanup', { issues: data.issues.map((issue) => issue.id) }));
    if (done) toast({ title: `오래된 파일 ${size(done.bytes)} 를 지웠습니다`, ms: 4000, key: 'cleanup' });
    load();
  };
  if (!data) return null;
  const { issues, days, bytes, busy } = data;
  return (
    <section className="box">
      <h2>오래된 파일</h2>
      <p className="quiet" style={{ margin: 0 }}>완료한 지 {days}일이 지난 문제에 붙인 파일과 되돌리기용 보관본입니다. 확인하기 전에는 지우지 않습니다.</p>
      {issues.length > 0 && <div className="rows">{issues.slice(0, SHOWN).map((issue) => <div className="row" key={issue.id}><div className="grow">{issue.title}<div className="what">{when(issue.closedAt)} 에 닫음</div></div><span className="quiet">{size(issue.bytes)}</span></div>)}{issues.length > SHOWN && <div className="row quiet">그 밖에 {issues.length - SHOWN}개</div>}</div>}
      <div className="acts">
        {issues.length ? <Button size="sm" label={`문제 ${issues.length}개 · ${size(bytes)} 정리`} isDisabled={busy} onClick={() => setAsking(true)} /> : <span className="quiet">정리할 것이 없습니다</span>}
        {issues.length > 0 && busy && <span className="quiet">일이 도는 동안에는 정리할 수 없습니다</span>}
      </div>
      {asking && <AlertDialog isOpen onOpenChange={() => setAsking(false)} width={520} title={`오래된 파일 ${size(bytes)} 정리`} description={`문제 ${issues.length}개에 붙인 파일, 되돌리기용 보관본, 실행 폴더를 지웁니다. 이 문제들은 되돌리기와 바뀐 내용 보기를 더 쓸 수 없습니다. 대화, 보고, 진행 기록은 그대로 남고 프로젝트 파일은 건드리지 않습니다.`} actionLabel="지우기" cancelLabel="그만두기" onAction={run} />}
    </section>
  );
}
