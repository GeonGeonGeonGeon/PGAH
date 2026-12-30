// 설정 한 화면: AI 모델, 프로젝트, 담당과 기억, 알림, 툴, AI 가 일할 때 쓰는 것, 등록한 기기, 오래된 파일, 버전. 단축키는 명령 팔레트에서 바꾼다.
import { useState } from 'react';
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
import { Cleanup } from './Cleanup.jsx';
import { Cloud } from './Cloud.jsx';
import { Copies } from './Copies.jsx';
import { Devices } from './Devices.jsx';
import { ProfileList } from './Profiles.jsx';
import { ProjectForm, askRemove, openAdd } from './Projects.jsx';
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
            <div className="row" key={`agent-${agent.id}`}><div className="grow" title={agent.area}>└ {agent.name}만<div className="what">{nameOf(state.projects, agent.projectId)}</div></div><ModelSelect label={`${agent.name} 모델`} value={agent.model ?? null} fallback={modelName(state.models, state.roles?.lead)} onChange={(model) => act(() => call(`/agents/${agent.id}/model`, { model }))} /></div>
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

export const Settings = () => <main className="main"><Top title="설정"><Usage /></Top><div className="body" data-scroll tabIndex={-1}><div className="settings"><Models /><Projects /><ProfileList /><Devices /><Notify /><Tools /><Using /><Cleanup /><Version /></div></div></main>;
