// 설정의 프로젝트마다 있는 클로드 코드 웹 연결: 준비하는 순서, 주소와 토큰 넣기, 보낼 수 있는지 확인, 연결 끊기. 목록에 붙는 '웹' 표시도 여기 있다.
import { useEffect, useRef, useState } from 'react';
import { AlertDialog } from '@astryxdesign/core/AlertDialog';
import { Button } from '@astryxdesign/core/Button';
import { TextInput } from '@astryxdesign/core/TextInput';
import { call } from './api.js';
import { Fold, copy } from './parts.jsx';
import { act } from './store.js';
import { toast } from './toasts.js';

export const CLOUD_HINT = '클로드 코드 웹에서 하는 일';
export const CloudTag = ({ of: { cloud } }) => (cloud ? <span className="cloud-tag" title={CLOUD_HINT}>웹</span> : null);

const Out = ({ to, children }) => <a className="mdlink" href={to} target="_blank" rel="noreferrer">{children}</a>;
// 웹 화면에 적힌 이름. 공식 문서(code.claude.com/docs/en/routines)와 맞춘다
const Name = ({ children }) => <b className="ui">{children}</b>;

// 토큰 칸은 가리되 비밀번호 칸으로 만들지 않는다. 비밀번호 칸이면 브라우저가 토큰을 저장하겠다고 나선다
const HIDES = globalThis.CSS?.supports('-webkit-text-security', 'disc');
const isToken = (text) => /^\s*sk-ant-/.test(text);

function Steps({ project, prompt }) {
  const [isOpen, setOpen] = useState(false);
  // https 가 아닌 주소로 연 휴대폰에서는 브라우저가 복사를 막는다. 그때는 지시문을 펼쳐 직접 고르게 한다
  const take = () => copy(prompt).then(
    () => toast({ title: '지시문을 복사했습니다', ms: 2500, key: 'copied' }),
    () => { setOpen(true); toast({ title: '복사하지 못했습니다', text: '펼쳐진 지시문을 직접 골라 복사해 주세요', ms: 6000, key: 'copied' }); },
  );
  return (
    <>
      <p className="quiet">웹의 단추와 메뉴는 영어 이름으로 적었습니다.</p>
      <ol className="cloud-steps">
        <li><b>GitHub 연결하기</b><p><Out to="https://claude.ai/code">claude.ai/code</Out> 를 열어 로그인하고, 화면이 안내하는 대로 GitHub 를 연결합니다. 비공개 저장소라면 <Out to="https://github.com/apps/claude/installations/new">Claude GitHub App</Out> 도 그 저장소에 설치합니다.</p></li>
        <li>
          <b>예약 작업에 지시문과 저장소 넣기</b>
          <p><Out to="https://claude.ai/code/routines">예약 작업(Scheduled tasks, 전 이름 Routines)</Out> 에서 <Name>New task</Name> 나 <Name>New</Name> 를 누릅니다. <Name>Set up manually</Name> 가 보이면 그것을 고릅니다. 이름을 적고 아래 지시문을 붙여 넣은 뒤, <Name>Repository</Name> 에서 '{project.name}' 의 저장소를 고릅니다.</p>
          <div className="acts"><Button size="sm" label="지시문 복사" isDisabled={!prompt} onClick={take} /><Button size="sm" variant="ghost" label={isOpen ? '지시문 접기' : '지시문 보기'} isDisabled={!prompt} aria-expanded={isOpen} onClick={() => setOpen(!isOpen)} /></div>
          {isOpen && <pre className="cloud-prompt" tabIndex={0}>{prompt}</pre>}
        </li>
        <li><b>필요 없는 연결 서비스 빼기</b><p><Name>Advanced settings</Name> 의 <Name>Connectors</Name> 에는 연결해 둔 서비스가 모두 들어 있습니다. 이 일에 필요 없는 것은 뺍니다.</p></li>
        <li><b>API 를 골라 만들고 주소와 토큰 넣기</b><p><Name>Trigger</Name> 에서 <Name>API</Name> 를 고르고 <Name>Create</Name> 를 누릅니다. 이때 나오는 토큰은 <b>한 번만 보이니</b> 바로 복사해 아래에 넣습니다. 주소는 만든 작업의 이름 옆 메뉴에서 <Name>Edit</Name> 를 누르면 <Name>Trigger</Name> 의 <Name>Fire URL</Name> 에 있습니다. 토큰을 놓쳤으면 같은 곳의 <Name>Regenerate</Name> 로 새로 만듭니다.</p></li>
        <li><b>main 보호하기 (권함)</b><p>GitHub 저장소의 <Name>Settings</Name> → <Name>Rules</Name> → <Name>Rulesets</Name> 에서 main 보호 규칙을 켜 두면, 웹의 Claude 가 실수로 main 에 바로 올리는 것을 GitHub 가 막아 줍니다.</p></li>
      </ol>
    </>
  );
}

function Keys({ project, data, onSaved }) {
  const [url, setUrl] = useState(data.url ?? '');
  const [token, setToken] = useState(''); // 여기에만 둔다. 초안이나 브라우저 저장소에 적지 않고, 저장하면 바로 비운다
  const [busy, setBusy] = useState(false);
  const isSame = url.trim() === (data.url ?? '') && !token.trim();
  const isReady = Boolean(url.trim() && (token.trim() || data.hasToken)) && !isSame && !busy;
  const save = async () => {
    setBusy(true);
    const done = await act(() => call(`/projects/${project.id}/cloud`, { url: url.trim(), ...(token.trim() && { token: token.trim() }) }));
    setBusy(false);
    if (!done) return;
    setToken('');
    toast({ title: '클로드 코드 웹 연결을 저장했습니다', text: project.name, ms: 4000, key: 'cloud' });
    onSaved();
  };
  // 토큰을 주소 칸에 잘못 붙여 넣어도 그대로 드러나지 않게 토큰 칸으로 옮긴다
  const onUrl = (text) => { if (isToken(text)) setToken(text.trim()); else setUrl(text); };
  const onKeyDown = (event) => { if (event.key === 'Enter' && event.target.tagName === 'INPUT' && !event.nativeEvent.isComposing && isReady) { event.preventDefault(); save(); } };
  return (
    <div className="form" onKeyDown={onKeyDown}>
      <TextInput label="주소 (Fire URL)" placeholder="https://api.anthropic.com/…/fire" value={url} onChange={onUrl} autoComplete="off" spellCheck={false} inputMode="url" autoCapitalize="none" hasAutoCorrect={false} />
      <TextInput containerClassName="cloud-token" type={HIDES ? 'text' : 'password'} label={data.hasToken ? '토큰 · 넣음' : '토큰'} placeholder={data.hasToken ? '바꿀 때만 새 토큰을 넣습니다' : '복사한 토큰을 붙여 넣습니다'} value={token} onChange={setToken} autoComplete="off" spellCheck={false} autoCapitalize="none" hasAutoCorrect={false} />
      <div className="acts" style={{ marginTop: 0 }}><Button size="sm" variant="primary" label={data.hasToken ? '저장' : '저장하고 연결'} isLoading={busy} isDisabled={!isReady} onClick={save} /></div>
    </div>
  );
}

function Checked({ of: { ok, repo, branch, problems } }) {
  const where = [repo && `저장소 ${repo}`, branch && `브랜치 ${branch}`].filter(Boolean).join(' · ');
  return (
    <div role="status">
      <p>{ok ? <span className="tone-ok">웹으로 보낼 수 있습니다.</span> : <span className="tone-ask">지금은 웹으로 보낼 수 없습니다.</span>}{where && <span className="quiet"> {where}</span>}</p>
      {problems?.length > 0 && <ul className="marks">{problems.map((item) => (
        <li key={`${item.kind} ${item.text}`}>{item.text}{item.files?.length > 0 && <Fold title={`파일 ${item.files.length}개`}><ul className="cloud-files mono">{item.files.map((file) => <li key={file}>{file}</li>)}</ul></Fold>}</li>
      ))}</ul>}
      {ok && <p className="quiet">주소와 토큰이 맞는지는 처음 보낼 때 알 수 있습니다.</p>}
    </div>
  );
}

function Setup({ project, isOn }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [checked, setChecked] = useState(null);
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState(false); // 연결을 끊을지 묻는 중
  const turn = useRef(0); // 먼저 물은 것의 늦은 답이 새 값을 덮지 않게 한다
  const url = `/projects/${project.id}/cloud`;
  const load = async () => {
    const mine = turn.current += 1;
    const [value, failure] = await call(url).then((got) => [got, null], (caught) => [null, caught.message]);
    if (mine !== turn.current) return;
    if (value) setData(value);
    setError(failure);
  };
  // 다른 창에서 연결하거나 끊은 것도 따라간다
  useEffect(() => { setChecked(null); load(); return () => { turn.current += 1; }; }, [project.path, isOn]);
  const check = async () => {
    setBusy(true);
    setChecked(null);
    const value = await act(() => call(`${url}/check`));
    if (value) setChecked(value);
    setBusy(false);
  };
  const cut = async () => {
    setAsking(false);
    setBusy(true);
    if (await act(() => call(url, { off: true }))) {
      toast({ title: '클로드 코드 웹 연결을 끊었습니다', text: project.name, ms: 4000, key: 'cloud' });
      setChecked(null);
      await load();
    }
    setBusy(false);
  };
  const failed = error && <p className="quiet"><span className="tone-fail" role="alert">웹 연결의 상태를 읽지 못했습니다: {error}</span> <button type="button" className="mdlink" onClick={load}>다시 읽기</button></p>;
  if (!data) return failed || <p className="quiet">읽는 중</p>;
  const steps = <Steps project={project} prompt={data.prompt} />;
  return (
    <>
      {failed}
      {isOn ? <Fold title="연결하는 순서 다시 보기">{steps}</Fold> : steps}
      {/* 연결하거나 끊으면 새 칸으로 시작해, 쓰다 만 토큰이 남지 않는다 */}
      <Keys key={`${data.url ?? ''} ${data.hasToken}`} project={project} data={data} onSaved={() => { setChecked(null); load(); }} />
      <div className="acts"><Button size="sm" label="보낼 수 있는지 확인" isLoading={busy} onClick={check} />{(isOn || data.hasToken) && <Button size="sm" variant="ghost" label="연결 끊기" isDisabled={busy} onClick={() => setAsking(true)} />}</div>
      {checked && <Checked of={checked} />}
      {asking && <AlertDialog isOpen onOpenChange={() => setAsking(false)} width={480} title={`${project.name} 의 웹 연결 끊기`} description="PGAH 에 넣어 둔 토큰을 지워, 새 요청을 웹으로 보낼 수 없게 됩니다. 이미 보낸 일은 웹에서 계속되고, 웹에 만든 예약 작업도 그대로 남습니다. 다시 연결하려면 웹에서 토큰을 새로 만들어 넣어야 합니다." actionLabel="연결 끊기" cancelLabel="그만두기" onAction={cut} />}
    </>
  );
}

export function Cloud({ project }) {
  const [isOpen, setOpen] = useState(false);
  if (project.cloud === undefined) return null; // 이 기능이 아직 없는 허브
  const isOn = Boolean(project.cloud?.ready);
  return (
    <div className="copies cloud">
      <div className="row">
        <div className="grow">클로드 코드 웹 <span className={isOn ? 'tone-ok' : 'quiet'}>· {isOn ? '연결됨' : '연결 안 됨'}</span><div className="what">연결하면 새 요청을 골라서 웹으로 보낼 수 있고, 보낸 일은 PC 를 꺼도 계속됩니다. 실험 기능이며 Claude 사용량을 함께 씁니다.</div></div>
        <Button size="sm" label={isOpen ? '접기' : isOn ? '연결 고치기' : '연결하기'} aria-expanded={isOpen} onClick={() => setOpen(!isOpen)} />
      </div>
      {isOpen && <Setup project={project} isOn={isOn} />}
    </div>
  );
}
