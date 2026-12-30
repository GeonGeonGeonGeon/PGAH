// 클로드 코드 웹(Anthropic 의 클라우드)으로 보내는 일: 요청칸의 안내, 문제 화면의 상태 카드, 오너·담당이 없는 자리의 글.
import { useState } from 'react';
import { AlertDialog } from '@astryxdesign/core/AlertDialog';
import { Button } from '@astryxdesign/core/Button';
import { call } from './api.js';
import { Card } from './Cards.jsx';
import { when } from './format.js';
import { Fold, copy } from './parts.jsx';
import { go } from './route.js';
import { act } from './store.js';
import { problem, toast } from './toasts.js';

const WEB = 'https://claude.ai/';
const LIST = `${WEB}code`; // 웹의 작업 목록
// 서버가 준 주소라도 클로드 웹이 아니면 열지 않는다
const linkOf = (url) => (typeof url === 'string' && url.startsWith(WEB) ? url : null);

// 상태마다 [짧은 이름, 카드의 제목, 카드의 모양, 글의 색]. 서버가 이 화면보다 새것이면 모르는 상태가 올 수 있다
const STATES = {
  sending: ['보내는 중', '클로드 코드 웹으로 보내는 중입니다', 'plain', 'tone-run'],
  sent: ['웹에서 작업 중', '클로드 코드 웹에서 작업 중입니다', 'plain', 'tone-run'],
  failed: ['시작하지 못함', '웹에서 시작하지 못했습니다', 'bad', 'tone-fail'],
  unsure: ['시작됐는지 모름', '웹에서 시작됐는지 알 수 없습니다', 'need', 'tone-ask'],
  arrived: ['결과가 올라옴', '결과 브랜치가 GitHub 에 올라왔습니다', 'review', 'tone-review'],
};
const stateOf = ({ state }) => (Object.hasOwn(STATES, state) ? STATES[state] : ['상태를 알 수 없음', '상태를 알 수 없습니다', 'plain', undefined]);
export function CloudState({ cloud }) {
  const [name, , , tone] = stateOf(cloud);
  return <>클로드 코드 웹 · <b className={tone}>{name}</b></>;
}
// 이어 말하는 칸의 안내
export const cloudPlaceholder = ({ state }) => (['sent', 'arrived'].includes(state) ? '웹에서 하는 일에 이어서 말하기' : '웹에서 시작된 뒤에 말을 전할 수 있습니다');

// ── 보내지 못하는 까닭 ── 파일이 많으면 앞의 몇 개만 바로 보이고 나머지는 접는다
const SHOWN = 6;
const Names = ({ files }) => <ul className="marks">{files.map((file) => <li key={file} className="mono">{file}</li>)}</ul>;
const Problems = ({ items }) => items.map(({ text, files }, index) => (
  <div key={index} className="cloud-problem">
    {text}
    {files?.length > 0 && <Names files={files.slice(0, SHOWN)} />}
    {files?.length > SHOWN && <Fold title={`나머지 파일 ${files.length - SHOWN}개`}><Names files={files.slice(SHOWN)} /></Fold>}
  </div>
));

// ── 요청칸 ── 웹을 골랐을 때 보내기 전에 알아야 할 것. blocked: 보내기 전 확인에서 걸린 것
export const isReady = (project) => project?.cloud?.ready === true;
export const NO_FILES = '클로드 코드 웹으로는 파일을 보낼 수 없습니다';
export const notReady = (project) => `'${project.name}' 프로젝트는 아직 클로드 코드 웹에 연결하지 않았습니다. 설정의 프로젝트에서 연결하면 보낼 수 있습니다.`;
export function CloudNote({ project, hasFiles, isBusy, blocked }) {
  if (project && !isReady(project)) return <div className="cloud-note"><span className="tone-ask">{notReady(project)}</span><Button size="sm" label="설정 열기" onClick={() => go('/settings')} /></div>;
  if (isBusy) return <div className="cloud-note" role="status">GitHub 에 올리지 않은 수정이 없는지 확인하고 보냅니다. 아직 PC 를 끄지 마세요.</div>;
  return (
    <div className="cloud-note">
      {hasFiles && <div className="tone-ask">{NO_FILES}. 붙인 파일을 빼거나 돌릴 곳을 &#39;이 PC&#39; 로 바꿔 주세요.</div>}
      {blocked ? (
        <div role="alert">
          <b className="tone-ask">보내지 않았습니다. 먼저 해결할 것이 있습니다</b>
          <Problems items={blocked.problems ?? []} />
          <div>쓴 글은 그대로 있습니다. 해결한 뒤 &#39;웹으로 보내기&#39; 를 다시 눌러 주세요.</div>
          {blocked.repo && <div>보낼 곳: <span className="mono">{[blocked.repo, blocked.branch].filter(Boolean).join(' · ')}</span></div>}
        </div>
      ) : <div>GitHub 에 올려 둔 내용으로 웹에서 일합니다. 웹에서 시작된 뒤에는 PC 를 꺼도 계속됩니다. 모델 고르기와 첨부는 쓸 수 없습니다.</div>}
    </div>
  );
}

// ── 문제 화면 ──
function Receive({ command }) {
  const onCopy = () => copy(command).then(() => toast({ title: '명령을 복사했습니다', ms: 2500, key: 'copied' }), () => problem('복사하지 못했습니다. 명령을 직접 골라 복사해 주세요'));
  return (
    <>
      <div className="cloud-receive">이 PC 에서 결과를 받아 보는 명령</div>
      <pre className="code mono">{command}</pre>
      <div className="acts"><Button size="sm" label="명령 복사" onClick={onCopy} /></div>
    </>
  );
}

function Told({ cloud: { state, error, problems, fetch: command } }) {
  const cause = error && <div><b>까닭</b>: {error}</div>;
  if (state === 'sending') return <div>아직 PC 를 끄지 마세요. 웹에서 시작되면 여기에 알려 드립니다.</div>;
  if (state === 'sent') return <div>이제 PC 를 꺼도 계속됩니다. 결과가 GitHub 에 올라오면 PGAH 가 켜져 있을 때 알려 드립니다.</div>;
  if (state === 'failed') return <>{cause}<Problems items={problems ?? []} /><div className="quiet">까닭을 해결한 뒤 다시 보내면 같은 요청으로 시작합니다.</div></>;
  // 서버의 글에 까닭과 할 일이 함께 있다
  if (state === 'unsure') return <div>{error || '이미 웹에서 돌고 있을 수 있어 저절로 다시 보내지 않습니다. 웹 목록에 같은 일이 있는지 확인하고, 없을 때만 다시 보내 주세요.'}</div>;
  if (state !== 'arrived') return null;
  return (
    <>
      <div>일부만 먼저 올라왔을 수 있습니다. <b>웹에서 일이 끝났는지 먼저 확인해 주세요.</b></div>
      <div>PGAH 는 결과를 합치지 않습니다. 살펴본 뒤 직접 합쳐 주세요.</div>
      {command && <Receive command={command} />}
    </>
  );
}

const ELSEWHERE = ['done', 'memory', 'tidy']; // 다른 자리에 제 카드나 단추가 있는 답할 것
export function CloudTask({ view }) {
  const { issue, cloud, todos } = view;
  const [isAsking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [, title, tone] = stateOf(cloud);
  const isUnsure = cloud.state === 'unsure';
  const canResend = issue.status === 'open' && (isUnsure || cloud.state === 'failed');
  const url = linkOf(cloud.url);
  const link = url ? ['웹에서 열기', url] : isUnsure ? ['웹 목록 열기', LIST] : null;
  const resend = async () => { setBusy(true); await act(() => call(`/issues/${issue.id}/cloud/resend`, {})); setBusy(false); setAsking(false); };
  const facts = [cloud.sentAt && `${when(cloud.sentAt)} 보냄`, cloud.arrivedAt && `${when(cloud.arrivedAt)} 결과 올라옴`].filter(Boolean).join(' · ');
  return (
    <Card todo={todos.find((todo) => !ELSEWHERE.includes(todo.kind))?.key} by="클로드 코드 웹" title={title} tone={tone}>
      <Told cloud={cloud} />
      {facts && <div className="small cloud-facts">{facts}</div>}
      {cloud.branch && <div className="small">브랜치 <span className="mono">{cloud.branch}</span>{cloud.commit && <> · 커밋 <span className="mono">{cloud.commit.slice(0, 8)}</span></>}</div>}
      {(link || canResend) && (
        <div className="acts">
          {link && <Button data-first size="sm" variant="primary" label={link[0]} href={link[1]} target="_blank" rel="noopener noreferrer" />}
          {canResend && <Button data-first={link ? undefined : ''} size="sm" variant={link ? 'secondary' : 'primary'} label="다시 보내기" isLoading={busy && !isAsking} onClick={() => (isUnsure ? setAsking(true) : resend())} />}
        </div>
      )}
      {isAsking && <AlertDialog isOpen onOpenChange={() => setAsking(false)} title="웹 목록에 같은 일이 없는지 확인하셨나요?" description="이미 돌고 있는데 다시 보내면 같은 일이 두 번 돕니다. 목록에 없을 때만 다시 보내 주세요." actionLabel="확인함, 다시 보내기" actionVariant="primary" cancelLabel="그만두기" isActionLoading={busy} onAction={resend} />}
    </Card>
  );
}

// ── 이 PC 의 오너·담당과 바뀐 파일이 없는 자리 ──
export const CloudOrg = ({ cloud }) => <div className="quiet"><div><CloudState cloud={cloud} /></div>웹에서 하는 일이라 이 PC 의 오너와 담당은 없습니다. 자세한 진행은 웹에서 볼 수 있습니다.</div>;
export const CloudFiles = () => <p className="quiet">웹에서 고친 파일은 이 PC 에 저절로 들어오지 않아 여기에 보이지 않습니다. 결과가 올라오면 받아 보는 명령이 대화에 나옵니다.</p>;
