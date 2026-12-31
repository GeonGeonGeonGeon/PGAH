// 프로젝트 추가와 제거. 제거는 목록에서 빼기만 한다. 폴더는 건드리지 않고, 담당·기억·기록은 남아 있다가 같은 폴더를 다시 추가하면 돌아온다.
import fs from 'node:fs';
import path from 'node:path';
import { RuleError } from './states.js';
import { stopIssue } from './control.js';
import { renameProfiles } from './memory.js';
import { linkState } from './cloud.js';

const UNDO_MS = 60_000;
const CONSENT = '이 폴더에 있는 훅과 MCP 설정이 확인 없이 실행됩니다. 동의해야 추가할 수 있습니다';

export const liveProjects = (hub) => hub.store.all('SELECT * FROM projects WHERE removed_at IS NULL ORDER BY id');
// 윈도우는 폴더 이름의 대소문자를 가리지 않는다. 리눅스에서는 다른 폴더라, 같게 보면 다른 프로젝트의 담당과 기록이 돌아온다
const at = (hub, root) => hub.store.one(`SELECT * FROM projects WHERE path = ?${process.platform === 'linux' ? '' : ' COLLATE NOCASE'}`, root);

function folderOf(value) {
  const root = path.resolve(String(value ?? ''));
  if (!value || !fs.statSync(root, { throwIfNoEntry: false })?.isDirectory()) throw new RuleError(`폴더가 없습니다: ${value ?? ''}`);
  return root;
}

// 같은 폴더면 어떤 꼴로 적어도 같은 값. 번호가 커서 bigint 로 읽는다. 볼 수 없거나 번호를 주지 않는 곳이면 null 이다
function identity(place) {
  try {
    const { dev, ino } = fs.statSync(place, { bigint: true });
    return ino ? `${dev}:${ino}` : null;
  } catch { return null; }
}
function* parentsOf(place) {
  for (let here = place, up = path.dirname(here); up !== here; here = up, up = path.dirname(here)) yield up;
}

// 설치 폴더 안쪽의 폴더를 쓰면 그 프로젝트의 파일이 허브 저장소에 섞여 올라간다. 설치 폴더 자체(허브 프로젝트)는 괜찮다.
// 이어 주는 폴더(정션)로 돌아 들어온 것도 가리게 진짜 위치로 견준다.
// 이 PC 를 네트워크 경로(\\localhost\C$\…)로 적으면 진짜 위치의 글자도 달라, 위 폴더 가운데 설치 폴더와 같은 것이 있는지도 본다
function keepOutside(hub, root) {
  if (!hub.base) return;
  const [base, real] = [hub.base, root].map((place) => fs.realpathSync.native(place));
  const inner = path.relative(base, real);
  const home = identity(base);
  const inside = (inner && !path.isAbsolute(inner) && inner.split(path.sep)[0] !== '..')
    || (home && parentsOf(real).some((place) => identity(place) === home));
  if (inside) throw new RuleError('허브를 설치한 폴더 안쪽은 프로젝트로 쓸 수 없습니다. 프로젝트 파일이 허브 저장소에 섞여 올라갑니다. 폴더를 설치 폴더 밖으로 옮긴 뒤 추가해 주세요');
}

// 대상 폴더의 훅과 MCP 는 확인 없이 실행되므로 동의가 먼저다(7장). 전에 제거한 폴더면 그 프로젝트를 되살린다
export function addProject(hub, { name, path: folder, consent }) {
  const root = folderOf(folder);
  if (consent !== true) throw new RuleError(CONSENT);
  const old = at(hub, root);
  if (old && !old.removed_at) throw new RuleError(`이미 추가한 폴더입니다(${old.name})`);
  const given = String(name ?? '').trim();
  if (old) return restoreProject(hub, old.id, { consent, name: given });
  keepOutside(hub, root);
  const id = hub.store.insert('projects', { name: given || path.basename(root) || root, path: root, consent_at: hub.now(), created_at: hub.now() });
  hub.touch(null);
  return { id, restored: false };
}

// 방금 제거한 것을 되돌릴 때는 아무것도 묻지 않는다. 오래 지나면 폴더의 설정이 바뀌었을 수 있어 다시 동의를 받는다
export function restoreProject(hub, id, { consent, name = '' }) {
  const project = hub.store.get('projects', id);
  if (!project.removed_at) return { id, restored: false };
  if (hub.now() - project.removed_at > UNDO_MS) {
    folderOf(project.path);
    if (consent !== true) throw new RuleError(CONSENT);
  }
  hub.store.tx(() => {
    hub.store.update('projects', id, { removed_at: null, ...(consent === true && { consent_at: hub.now() }), ...(name && { name }) });
    if (name && name !== project.name) renameProfiles(hub, id, name);
    hub.touch(null);
    hub.store.after(() => hub.tick());
  });
  return { id, restored: true };
}

// 이름을 바꾸거나, 다른 PC 로 data/ 를 옮겼을 때 폴더를 다시 지정한다
export function setProject(hub, id, { name, path: folder, consent }) {
  const root = folder === undefined ? undefined : folderOf(folder);
  if (root !== undefined) {
    if (consent !== true) throw new RuleError(CONSENT);
    const other = at(hub, root);
    if (other && other.id !== id) throw new RuleError(other.removed_at ? `제거한 프로젝트 '${other.name}' 의 폴더입니다. 그 프로젝트를 다시 추가해 주세요` : `이미 추가한 폴더입니다(${other.name})`);
    if (!other) keepOutside(hub, root); // 이미 쓰던 폴더를 다시 고르는 것은 막지 않는다
  }
  if (name !== undefined && !String(name).trim()) throw new RuleError('이름을 적어 주세요');
  hub.store.tx(() => {
    hub.store.update('projects', id, { name: name && String(name).trim(), path: root, ...(root && { consent_at: hub.now() }) });
    if (name) renameProfiles(hub, id, String(name).trim());
  });
  hub.touch(null);
}

// 돌거나 저절로 이어질 일이 있는 문제. 내 답을 기다리는 문제는 그대로 두면 되므로 세지 않는다
const movingIn = (hub, id) => hub.store.all(`SELECT DISTINCT i.id FROM issues i JOIN assignments a ON a.issue_id = i.id
  WHERE i.project_id = ? AND i.status = 'open' AND a.status IN ('queued', 'returned', 'running', 'waiting_limit')`, id).map((issue) => issue.id);

export function removeProject(hub, id, { stop = false } = {}) {
  return hub.store.tx(() => {
    const moving = movingIn(hub, id);
    if (moving.length && !stop) throw new RuleError(`진행 중인 문제가 ${moving.length}개 있습니다. 멈추고 제거할지 정해 주세요`);
    for (const issueId of moving) stopIssue(hub, issueId);
    hub.store.update('projects', id, { removed_at: hub.now() });
    hub.touch(null);
    return { stopped: moving.length };
  });
}

// 화면의 목록과, 다시 추가할 수 있는 것
export function projectsView(hub) {
  const count = (table, id) => hub.store.one(`SELECT count(*) AS n FROM ${table} WHERE project_id = ?${table === 'issues' ? " AND status <> 'merged'" : ' AND removed_at IS NULL'}`, id).n;
  return {
    projects: liveProjects(hub).map(({ id, name, path: folder, copies }) => ({
      id, name, path: folder, copies: Boolean(copies), missing: !fs.existsSync(folder), codegraph: fs.existsSync(path.join(folder, '.codegraph')), isHub: path.resolve(folder) === path.resolve(hub.base ?? ''), moving: movingIn(hub, id).length, cloud: linkState(hub, id),
    })),
    removed: hub.store.all('SELECT * FROM projects WHERE removed_at IS NOT NULL ORDER BY removed_at DESC').map(({ id, name, path: folder, removed_at: at }) => ({
      id, name, path: folder, at, missing: !fs.existsSync(folder), agents: count('agents', id), issues: count('issues', id),
    })),
  };
}
