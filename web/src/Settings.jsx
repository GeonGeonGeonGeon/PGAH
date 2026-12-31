// 설정 한 화면. 상자는 숨기지 않고 모두 그려 기본과 고급으로 묶고(GROUPS), 목차와 찾기(Contents)로 옮겨 간다.
import { useEffect, useRef, useState } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { Switch } from '@astryxdesign/core/Switch';
import { TextInput } from '@astryxdesign/core/TextInput';
import { call } from './api.js';
import { ROLES, modelName } from './format.js';
import { Logins } from './Logins.jsx';
import { ModelSelect } from './ModelPicker.jsx';
import { isTouch } from './narrow.js';
import { askPermission } from './Notifier.jsx';
import { Top, Usage } from './parts.jsx';
import { Backups } from './Backups.jsx';
import { Cleanup } from './Cleanup.jsx';
import { Cloud } from './Cloud.jsx';
import { Copies } from './Copies.jsx';
import { Devices } from './Devices.jsx';
import { ProfileList } from './Profiles.jsx';
import { ProjectForm, askRemove, openAdd } from './Projects.jsx';
import { Shortcuts } from './Shortcuts.jsx';
import { act, useHub } from './store.js';
import { Version } from './Updates.jsx';

const nameOf = (list, id) => list.find((item) => item.id === id)?.name;

function Models() {
  const { state } = useHub();
  const save = (role, choice) => act(() => call('/roles', { ...state.roles, [role]: choice }));
  return (
    <section className="box">
      <h2>AI 모델</h2>
      <div className="rows">
        {ROLES.flatMap(({ id, name, what }) => [
          <div className="row" key={id}><div className="grow">{name}<div className="what">{what}</div></div><ModelSelect label={`${name} 모델`} value={state.roles?.[id] ?? null} off={id === 'verifier'} onChange={(choice) => save(id, choice)} /></div>,
          ...(id === 'lead' ? state.agents.map((agent) => (
            <div className="row" key={`agent-${agent.id}`}><div className="grow" title={agent.area}>└ {agent.name}만<div className="what">{nameOf(state.projects, agent.projectId)}</div></div><ModelSelect label={`${agent.name} 모델`} value={agent.model ?? null} fallback={modelName(state.models, state.roles?.lead)} base={state.roles?.lead} onChange={(model) => act(() => call(`/agents/${agent.id}/model`, { model }))} /></div>
          )) : []),
        ])}
      </div>
      <h3 style={{ marginTop: 16 }}>로그인</h3>
      <Logins />
    </section>
  );
}

const NOTIFY = [['card', '화면 카드', '답할 것이 생기거나 결과가 오면 오른쪽 아래에'], ['browser', '브라우저 알림', '이 탭이 가려져 있을 때'], ['sound', '소리', '이 탭이 가려져 있을 때']];
function Notify() {
  const { state } = useHub();
  const { notify } = state.settings;
  const touch = isTouch(); // 휴대폰은 앱을 닫아 둔 동안의 알림을 띄우지 못한다. 설정은 PC 와 함께 쓰므로 여기서도 바꿀 수 있다
  const blocked = !touch && notify.browser &&'Notification' in window && Notification.permission === 'denied';
  const save = (key, value) => { if (key === 'browser' && value) askPermission(); act(() => call('/settings', { notify: { ...notify, [key]: value } })); };
  return (
    <section className="box">
      <h2>알림</h2>
      <div className="rows">{NOTIFY.map(([key, name, what]) => <div className="row" key={key}><div className="grow">{name}<div className="what">{key === 'browser' && blocked ? <span className="tone-ask">브라우저가 이 주소의 알림을 막고 있습니다. 주소창 왼쪽의 사이트 설정에서 허용하세요</span> : touch && key !== 'card' ? `${what}. PC 에서만 됩니다` : what}</div></div><Switch label={name} isLabelHidden value={notify[key]} onChange={(value) => save(key, value)} /></div>)}</div>
    </section>
  );
}

const EMPTY = { name: '', purpose: '', command: '', input: '' };
function ToolForm({ tool, onClose }) {
  const [value, setValue] = useState(tool ? { ...EMPTY, name: tool.name, purpose: tool.purpose, command: tool.command, input: tool.input ?? '' } : EMPTY);
  const field = (key, label, placeholder) => <TextInput label={label} placeholder={placeholder} value={value[key]} onChange={(text) => setValue({ ...value, [key]: text })} />;
  const save = async () => { if (await act(() => call(tool ? `/tools/${tool.id}` : '/tools', { ...value, input: value.input.trim() || null }))) onClose(); };
  return (
    <div className="form">
      {field('name', '이름', 'price-check')}{field('purpose', '용도', '가격표와 화면 금액을 비교한다')}{field('command', '실행 명령', 'node tools/price-check.js')}{field('input', '인자 설명 (없으면 비움)', '비교할 파일 경로')}
      <div className="acts" style={{ marginTop: 0 }}><Button size="sm" variant="primary" label={tool ? '저장' : '등록'} isDisabled={!value.name.trim() || !value.purpose.trim() || !value.command.trim()} onClick={save} /><Button size="sm" variant="ghost" label="그만두기" onClick={onClose} /></div>
    </div>
  );
}
function Tools() {
  const { state } = useHub();
  const [editing, setEditing] = useState(null); // 툴 번호 또는 'new'
  return (
    <section className="box">
      <h2>등록된 툴</h2>
      <p className="quiet" style={{ margin: 0 }}>담당과 작업자가 프로젝트 폴더에서 실행할 수 있는 명령입니다. 연속 2번 실패하면 저절로 꺼집니다.</p>
      <div className="rows">
        {state.tools.map((tool) => (editing === tool.id ? <ToolForm key={tool.id} tool={tool} onClose={() => setEditing(null)} /> : (
          <div className="row" key={tool.id}><div className="grow">{tool.name}<div className="what">{tool.purpose} · <span className="mono">{tool.command}</span></div>{!tool.enabled && <div className="what tone-fail">꺼짐 · {tool.disabled_reason}</div>}</div><Button size="sm" label="고치기" onClick={() => setEditing(tool.id)} /><Switch label={`${tool.name} 켜기`} isLabelHidden value={Boolean(tool.enabled)} onChange={(enabled) => act(() => call(`/tools/${tool.id}`, { enabled }))} /></div>
        )))}
      </div>
      {editing === 'new' ? <ToolForm onClose={() => setEditing(null)} /> : <div className="acts"><Button size="sm" label="툴 등록" onClick={() => setEditing('new')} /></div>}
    </section>
  );
}

function Projects() {
  const { state } = useHub();
  const [editing, setEditing] = useState(null);
  const stop = () => setEditing(null);
  return (
    <section className="box">
      <h2>프로젝트</h2>
      <div className="rows">
        {state.projects.map((project) => (editing === project.id ? <ProjectForm key={project.id} project={project} action="저장" onDone={stop}><Button variant="ghost" label="그만두기" onClick={stop} /></ProjectForm> : (
          <div key={project.id}>
            <div className="row"><div className="grow">{project.name}{project.isHub && <span className="quiet"> · 허브</span>}<div className="what mono">{project.path}</div>{project.missing && <div className="what tone-fail">폴더가 없습니다. 옮겼으면 고치기에서 다시 골라 주세요</div>}</div><Button size="sm" label="고치기" onClick={() => setEditing(project.id)} /><Button size="sm" label="제거" onClick={() => askRemove(project)} /></div>
            <Copies project={project} />
            <Cloud project={project} />
          </div>
        )))}
      </div>
      <div className="acts"><Button size="sm" label="프로젝트 추가" onClick={openAdd} /></div>
    </section>
  );
}

function Using() {
  const { state } = useHub();
  const on = state.projects.filter((project) => project.codegraph).map((project) => project.name);
  const rows = [
    ['코드그래프', on.length ? `색인이 있어 연결됨: ${on.join(', ')}` : '색인(.codegraph)이 있는 프로젝트가 없음', on.length > 0], ['웹 검색', '묻지 않고 허용', true],
    ['위험한 명령', '실행 직전에 멈추고 물어봄', true], ['스테이징·커밋·push·태그', '막음. 직접 합니다', true],
  ];
  return <section className="box"><h2>AI 가 일할 때</h2><div className="rows">{rows.map(([name, what, ok]) => <div className="row" key={name}><span className="grow">{name}</span><span className={ok ? undefined : 'quiet'}>{what}</span></div>)}</div></section>;
}

// words: 화면에 없는 말로 찾아도 나오게 하는 다른 이름
const GROUPS = [
  { name: '기본 설정', what: '처음에 정하고 가끔 바꾸는 것', parts: [
    { id: 'models', name: 'AI 모델과 로그인', words: '강도 계정 클로드 코덱스 claude codex gpt', Box: Models },
    { id: 'projects', name: '프로젝트', words: '폴더 저장소 사본 클라우드 웹 토큰 git', Box: Projects },
    { id: 'profiles', name: '담당과 기억', words: '규칙 사실 메모 에이전트', Box: ProfileList },
    { id: 'notify', name: '알림', words: '알람 푸시', Box: Notify },
    { id: 'shortcuts', name: '단축키', words: '키보드 자판 핫키', Box: Shortcuts },
    { id: 'devices', name: '등록한 기기', words: '휴대폰 핸드폰 모바일 연결 코드', Box: Devices },
  ] },
  { name: '고급 설정', what: '몰라도 쓸 수 있는 것과 관리', parts: [
    { id: 'tools', name: '등록된 툴', words: '도구 명령 tool', Box: Tools },
    { id: 'using', name: 'AI 가 일할 때', words: '권한 허용 커밋 푸시 인터넷', Box: Using },
    { id: 'backups', name: '백업', words: '복구 복원 저장', Box: Backups },
    { id: 'cleanup', name: '오래된 파일', words: '정리 삭제 용량 디스크 첨부', Box: Cleanup },
    { id: 'version', name: '버전', words: '업데이트 새 버전', Box: Version },
  ] },
];
const PARTS = GROUPS.flatMap((group) => group.parts);
const placeOf = (id) => document.getElementById(`set-${id}`);
const plain = (text) => text.replace(/\s+/g, '').toLowerCase();

// 찾은 것 { id, row, label }. 상자 이름이 맞으면 상자로, 안의 줄이 맞으면 그 줄로 간다. 줄은 그린 글에서 찾아 프로젝트나 툴의 이름으로도 나온다
function search(words) {
  const wanted = plain(words);
  if (!wanted) return null;
  const hits = PARTS.flatMap((part) => {
    if (plain(part.name).includes(wanted)) return [{ id: part.id, rank: 0 }];
    const own = placeOf(part.id);
    const row = [...(own?.querySelectorAll('.row') ?? [])].find((item) => plain(item.textContent).includes(wanted));
    if (row) return [{ id: part.id, rank: 1, row, label: row.querySelector('.grow')?.firstChild?.textContent }];
    return plain(part.words + (own?.textContent ?? '')).includes(wanted) ? [{ id: part.id, rank: 2 }] : [];
  });
  return hits.sort((a, b) => a.rank - b.rank);
}

function show({ id, row }) {
  const place = placeOf(id);
  const target = row?.isConnected ? row : place;
  target.scrollIntoView({ block: row ? 'center' : 'start' });
  place.focus({ preventScroll: true });
  (row ? target : target.firstElementChild ?? target).animate?.([{ boxShadow: '0 0 0 2px var(--color-info)' }, { boxShadow: '0 0 0 2px var(--color-info)', offset: 0.6 }, { boxShadow: '0 0 0 2px transparent' }], 1600);
}

// 목차. 넓으면 왼쪽에, 좁으면 위에 한 줄로 붙어 있다
function Contents({ body }) {
  const [at, setAt] = useState(PARTS[0].id);
  const [words, setWords] = useState('');
  const [found, setFound] = useState(null);
  const jumped = useRef(false); // 목차로 온 뒤 직접 움직이기 전까지는 고른 것을 그대로 가리킨다. 맨 아래의 상자는 화면 위까지 올라오지 못한다
  const nav = useRef(null);
  useEffect(() => {
    const box = body.current;
    const look = () => {
      if (jumped.current) return;
      const far = box.scrollHeight - box.clientHeight;
      if (far <= 0) return;
      // 기준선은 내려갈수록 화면 위에서 아래로 내려간다. 짧은 상자도 저마다 한 번은 걸린다
      const line = box.getBoundingClientRect().top + 60 + (box.scrollTop / far) * (box.clientHeight - 60);
      setAt(PARTS.findLast((part) => placeOf(part.id).getBoundingClientRect().top <= line)?.id ?? PARTS[0].id);
    };
    const free = () => { jumped.current = false; };
    const own = ['wheel', 'touchmove', 'pointerdown', 'keydown'];
    box.addEventListener('scroll', look, { passive: true });
    for (const type of own) box.addEventListener(type, free, { passive: true });
    return () => { box.removeEventListener('scroll', look); for (const type of own) box.removeEventListener(type, free); };
  }, []);
  // 한 줄로 놓였을 때 지금 것이 가려지지 않게 옆으로 민다
  useEffect(() => {
    const [line, now] = [nav.current, nav.current.querySelector('[aria-current]')];
    if (now && line.scrollWidth > line.clientWidth) line.scrollTo({ left: now.offsetLeft - (line.clientWidth - now.offsetWidth) / 2 });
  }, [at, found]);
  const open = (hit) => { jumped.current = true; setAt(hit.id); show(hit); };
  const find = (text) => { setWords(text); setFound(search(text)); };
  const onKeyDown = (event) => { if (event.key === 'Enter' && !event.nativeEvent.isComposing && event.target.tagName === 'INPUT' && found?.length) { event.preventDefault(); open(found[0]); } };
  const item = (hit) => {
    const { name } = PARTS.find((part) => part.id === hit.id);
    return <button type="button" key={hit.id} aria-current={hit.id === at ? 'location' : undefined} onClick={() => open(hit)}>{name}{hit.label && <small> › {hit.label}</small>}</button>;
  };
  return (
    <div className="settings-toc" onKeyDown={onKeyDown}>
      <TextInput label="설정 찾기" isLabelHidden hasClear size="sm" placeholder="설정 찾기" value={words} onChange={find} />
      <nav aria-label="설정 목차" ref={nav}>
        {found ? found.map(item) : GROUPS.map((group) => [<b key={group.name}>{group.name}</b>, ...group.parts.map(item)])}
        {found?.length === 0 && <span className="quiet" role="status">맞는 설정이 없습니다</span>}
      </nav>
    </div>
  );
}

export function Settings() {
  const body = useRef(null);
  return (
    <main className="main">
      <Top title="설정"><Usage /></Top>
      <div className="body" data-scroll tabIndex={-1} ref={body}>
        <div className="settings">
          <Contents body={body} />
          <div className="settings-parts">
            {GROUPS.map((group) => (
              <section key={group.name} aria-label={group.name}>
                <h2 className="settings-group">{group.name} <small>{group.what}</small></h2>
                {group.parts.map(({ id, name, Box }) => <div className="part" id={`set-${id}`} key={id} data-name={name} tabIndex={-1}><Box /></div>)}
              </section>
            ))}
          </div>
        </div>
      </div>
    </main>
  );
}
