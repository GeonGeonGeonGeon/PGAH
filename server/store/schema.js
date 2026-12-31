// DB 구조. 새 버전은 배열 끝에 더하기만 한다. 이미 배포한 항목은 고치지 않는다.
// 이름이 _json 으로 끝나는 칸은 db.js 가 자동으로 풀고 묶는다(rules_json ↔ row.rules).
export const MIGRATIONS = [`
CREATE TABLE projects (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, path TEXT NOT NULL UNIQUE,
  consent_at INTEGER, created_at INTEGER NOT NULL
);
CREATE TABLE agents (
  id INTEGER PRIMARY KEY, project_id INTEGER NOT NULL REFERENCES projects(id),
  name TEXT NOT NULL, area TEXT NOT NULL, paths_json TEXT NOT NULL DEFAULT '[]', model_json TEXT,
  created_at INTEGER NOT NULL, UNIQUE (project_id, name)
);
CREATE TABLE issues (
  id INTEGER PRIMARY KEY, project_id INTEGER NOT NULL REFERENCES projects(id),
  title TEXT NOT NULL, request TEXT NOT NULL,
  rules_json TEXT NOT NULL DEFAULT '[]', repro_json TEXT, tried_json TEXT NOT NULL DEFAULT '[]',
  level TEXT, level_reason TEXT, plan_json TEXT, models_json TEXT,
  status TEXT NOT NULL DEFAULT 'open', merged_into INTEGER REFERENCES issues(id),
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, closed_at INTEGER, held_at INTEGER
);
CREATE TABLE assignments (
  id INTEGER PRIMARY KEY, issue_id INTEGER NOT NULL REFERENCES issues(id),
  parent_id INTEGER REFERENCES assignments(id), role TEXT NOT NULL,
  agent_id INTEGER REFERENCES agents(id), name TEXT NOT NULL, goal TEXT NOT NULL,
  rules_json TEXT NOT NULL DEFAULT '[]', context TEXT, paths_json TEXT NOT NULL DEFAULT '[]',
  read_only INTEGER NOT NULL DEFAULT 0, checks_json TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'queued',
  hold TEXT, hold_ref INTEGER, ready_at INTEGER, not_before INTEGER, limit_at INTEGER, probe INTEGER NOT NULL DEFAULT 0,
  send_backs INTEGER NOT NULL DEFAULT 0, nudges INTEGER NOT NULL DEFAULT 0,
  errors INTEGER NOT NULL DEFAULT 0, error_key TEXT, reason TEXT, cancelled_by TEXT,
  provider TEXT, model TEXT, effort TEXT,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, started_at INTEGER, ended_at INTEGER
);
CREATE INDEX assignments_issue ON assignments(issue_id);
CREATE INDEX assignments_parent ON assignments(parent_id);
CREATE INDEX assignments_status ON assignments(status);
CREATE TABLE runs (
  id INTEGER PRIMARY KEY, issue_id INTEGER NOT NULL REFERENCES issues(id),
  assignment_id INTEGER NOT NULL REFERENCES assignments(id),
  token TEXT NOT NULL UNIQUE, provider TEXT NOT NULL, model TEXT NOT NULL, effort TEXT,
  session_id TEXT, resumed INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'starting', read_offset INTEGER NOT NULL DEFAULT 0,
  report_json TEXT, progressed INTEGER NOT NULL DEFAULT 0, progress_at INTEGER, stall_json TEXT,
  outcome TEXT, error TEXT, cost_total REAL, cost REAL, tokens_total_json TEXT, tokens_json TEXT,
  started_at INTEGER NOT NULL, ended_at INTEGER
);
CREATE INDEX runs_issue ON runs(issue_id);
CREATE INDEX runs_assignment ON runs(assignment_id);
CREATE INDEX runs_status ON runs(status);
CREATE TABLE inbox (
  id INTEGER PRIMARY KEY, assignment_id INTEGER NOT NULL REFERENCES assignments(id),
  kind TEXT NOT NULL, body_json TEXT NOT NULL, run_id INTEGER REFERENCES runs(id), created_at INTEGER NOT NULL
);
CREATE INDEX inbox_assignment ON inbox(assignment_id, run_id);
CREATE TABLE events (
  id INTEGER PRIMARY KEY, run_id INTEGER NOT NULL REFERENCES runs(id),
  assignment_id INTEGER NOT NULL REFERENCES assignments(id),
  at INTEGER NOT NULL, kind TEXT NOT NULL, call_id TEXT, name TEXT, command TEXT, signature TEXT,
  is_error INTEGER, exit_code INTEGER, data_json TEXT
);
CREATE INDEX events_run ON events(run_id, id);
CREATE INDEX events_call ON events(run_id, call_id);
CREATE INDEX events_assignment ON events(assignment_id, kind);
CREATE TABLE reports (
  id INTEGER PRIMARY KEY, assignment_id INTEGER NOT NULL REFERENCES assignments(id),
  run_id INTEGER REFERENCES runs(id), result TEXT NOT NULL, summary TEXT NOT NULL,
  body_json TEXT NOT NULL, checks_json TEXT NOT NULL DEFAULT '[]', level TEXT NOT NULL,
  files_json TEXT NOT NULL DEFAULT '{}', open_json TEXT NOT NULL DEFAULT '[]', created_at INTEGER NOT NULL
);
CREATE INDEX reports_assignment ON reports(assignment_id);
CREATE TABLE questions (
  id INTEGER PRIMARY KEY, issue_id INTEGER NOT NULL REFERENCES issues(id),
  from_id INTEGER NOT NULL REFERENCES assignments(id), to_id INTEGER REFERENCES assignments(id),
  kind TEXT NOT NULL, text TEXT NOT NULL, why TEXT, options_json TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'open', answer TEXT, answered_by TEXT,
  created_at INTEGER NOT NULL, answered_at INTEGER
);
CREATE INDEX questions_issue ON questions(issue_id, status);
CREATE TABLE messages (
  id INTEGER PRIMARY KEY, issue_id INTEGER NOT NULL REFERENCES issues(id),
  sender TEXT NOT NULL, text TEXT NOT NULL, meta_json TEXT, created_at INTEGER NOT NULL
);
CREATE INDEX messages_issue ON messages(issue_id);
CREATE TABLE approvals (
  id INTEGER PRIMARY KEY, issue_id INTEGER NOT NULL REFERENCES issues(id),
  assignment_id INTEGER NOT NULL REFERENCES assignments(id), run_id INTEGER REFERENCES runs(id),
  kind TEXT NOT NULL, title TEXT NOT NULL, body_json TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending', note TEXT, detached INTEGER NOT NULL DEFAULT 0, used_at INTEGER,
  created_at INTEGER NOT NULL, decided_at INTEGER
);
CREATE INDEX approvals_status ON approvals(status);
CREATE TABLE snapshots (
  id INTEGER PRIMARY KEY, issue_id INTEGER NOT NULL REFERENCES issues(id),
  assignment_id INTEGER NOT NULL REFERENCES assignments(id), run_id INTEGER NOT NULL REFERENCES runs(id),
  path TEXT NOT NULL, before_hash TEXT, after_hash TEXT, lost INTEGER NOT NULL DEFAULT 0,
  outside INTEGER NOT NULL DEFAULT 0, undo_id INTEGER, created_at INTEGER NOT NULL,
  UNIQUE (run_id, path)
);
CREATE INDEX snapshots_issue ON snapshots(issue_id);
CREATE TABLE undos (
  id INTEGER PRIMARY KEY, issue_id INTEGER NOT NULL REFERENCES issues(id),
  scope_json TEXT NOT NULL, items_json TEXT NOT NULL, created_at INTEGER NOT NULL, reverted_at INTEGER
);
CREATE TABLE attachments (
  id INTEGER PRIMARY KEY, issue_id INTEGER NOT NULL REFERENCES issues(id), message_id INTEGER REFERENCES messages(id),
  hash TEXT NOT NULL, name TEXT NOT NULL, mime TEXT, size INTEGER NOT NULL, created_at INTEGER NOT NULL
);
CREATE INDEX attachments_issue ON attachments(issue_id);
CREATE TABLE tools (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE, purpose TEXT NOT NULL, command TEXT NOT NULL, input TEXT,
  projects_json TEXT, enabled INTEGER NOT NULL DEFAULT 1, fail_streak INTEGER NOT NULL DEFAULT 0,
  disabled_reason TEXT, created_at INTEGER NOT NULL
);
CREATE TABLE calls (
  call_id TEXT PRIMARY KEY, run_id INTEGER NOT NULL REFERENCES runs(id),
  tool TEXT NOT NULL, result_json TEXT NOT NULL, created_at INTEGER NOT NULL
);
CREATE TABLE limits (
  id INTEGER PRIMARY KEY, provider TEXT NOT NULL, scope TEXT NOT NULL, window TEXT,
  resets_at INTEGER, probe_at INTEGER, probe_id INTEGER, active INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL, cleared_at INTEGER
);
CREATE TABLE usage (
  provider TEXT NOT NULL, window TEXT NOT NULL, used REAL NOT NULL, resets_at INTEGER, observed_at INTEGER NOT NULL,
  PRIMARY KEY (provider, window)
);
CREATE TABLE settings (key TEXT PRIMARY KEY, value_json TEXT NOT NULL);
`,
// 2 · 담당의 기억 파일, 기억 제안, 정리안
`
ALTER TABLE agents ADD COLUMN file TEXT;
CREATE TABLE memories (
  id INTEGER PRIMARY KEY, agent_id INTEGER NOT NULL REFERENCES agents(id), issue_id INTEGER NOT NULL REFERENCES issues(id),
  assignment_id INTEGER NOT NULL REFERENCES assignments(id), kind TEXT NOT NULL, text TEXT NOT NULL, where_json TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'pending', created_at INTEGER NOT NULL, decided_at INTEGER
);
CREATE INDEX memories_issue ON memories(issue_id, status);
CREATE INDEX memories_agent ON memories(agent_id, status);
CREATE TABLE tidies (
  id INTEGER PRIMARY KEY, agent_id INTEGER NOT NULL REFERENCES agents(id), issue_id INTEGER NOT NULL REFERENCES issues(id),
  status TEXT NOT NULL DEFAULT 'running', body_json TEXT, error TEXT, cost REAL, created_at INTEGER NOT NULL, decided_at INTEGER
);
CREATE INDEX tidies_agent ON tidies(agent_id, status);
`,
// 3 · 검증. run_id 는 검증이 끝날 때까지 들고 있는 오너의 보고, upto 는 검증한 마지막 변경(snapshots.id), message_id 는 그때까지의 마지막 사용자 말
`
CREATE TABLE verifications (
  id INTEGER PRIMARY KEY, issue_id INTEGER NOT NULL REFERENCES issues(id), assignment_id INTEGER NOT NULL REFERENCES assignments(id),
  run_id INTEGER NOT NULL REFERENCES runs(id), upto INTEGER NOT NULL, message_id INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'running', reason TEXT, created_at INTEGER NOT NULL
);
CREATE INDEX verifications_issue ON verifications(issue_id);
ALTER TABLE reports ADD COLUMN verification_id INTEGER REFERENCES verifications(id);
`,
// 4 · 제거한 프로젝트. 목록에서만 빠지고 기록은 남는다
`ALTER TABLE projects ADD COLUMN removed_at INTEGER;`,
// 5 · limits 는 한도뿐 아니라 새 실행을 막는 바깥 환경을 모두 담는다. kind 는 까닭(limit·network·service·login), tries 는 잇따라 떨어진 시험의 수
`
ALTER TABLE limits ADD COLUMN kind TEXT NOT NULL DEFAULT 'limit';
ALTER TABLE limits ADD COLUMN tries INTEGER NOT NULL DEFAULT 0;
`,
// 6 · 밖에서 들어오도록 등록한 기기. hash 는 그 기기만 가진 열쇠의 해시다
`
CREATE TABLE devices (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, hash TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL, seen_at INTEGER NOT NULL
);
`,
// 7 · 파일 자리(core/seats.js). 놓은 자리도 누가 바꿨는지 가리는 데 써서 지우지 않는다. seat_waits 는 고치려다 막힌 파일이다.
// 앞 버전이 시작한 배정의 훅은 자리를 받지 않으므로, 그 배정이 끝날 때까지는 맡은 경로를 통째로 쥔 것으로 둔다
`
CREATE TABLE seats (
  id INTEGER PRIMARY KEY, project_id INTEGER NOT NULL REFERENCES projects(id), assignment_id INTEGER NOT NULL REFERENCES assignments(id),
  path TEXT NOT NULL, created_at INTEGER NOT NULL, released_at INTEGER
);
CREATE INDEX seats_project ON seats(project_id, released_at);
CREATE INDEX seats_assignment ON seats(assignment_id, released_at);
CREATE TABLE seat_waits (
  assignment_id INTEGER NOT NULL REFERENCES assignments(id), path TEXT NOT NULL, created_at INTEGER NOT NULL,
  PRIMARY KEY (assignment_id, path)
);
INSERT INTO seats (project_id, assignment_id, path, created_at)
  SELECT i.project_id, a.id, p.value, coalesce(a.started_at, a.created_at) FROM assignments a JOIN issues i ON i.id = a.issue_id, json_each(a.paths_json) p
  WHERE a.read_only = 0 AND a.role IN ('lead', 'worker') AND (a.status IN ('running', 'waiting_children', 'waiting_answer', 'waiting_limit') OR (a.status = 'queued' AND a.started_at IS NOT NULL)
    OR EXISTS (SELECT 1 FROM runs r WHERE r.assignment_id = a.id AND r.status IN ('starting', 'running')));
`,
// 8 · 이 실행이 파일을 고칠 수 있었던 마지막 때. 사라진 실행의 ended_at 은 마지막 신호의 시각이라 그 뒤에 고친 것을 놓친다. 일한 시간은 ended_at 으로만 센다
`ALTER TABLE runs ADD COLUMN closed_at INTEGER;`,
// 9 · 셸 명령이 돌던 동안(works, 훅의 시계)과, 쥔 파일의 마지막 내용(seats.kept_*). 옆 배정의 명령이 그 파일을 바꾸면 되돌려 놓는다(core/keep.js).
// kept_hash 가 비고 kept_at 이 있으면 없는 파일이다. 내용은 kept_run 의 실행 폴더에, 비었으면 보관본 창고에 있다.
// edit_at 은 고치기 시작한 때, lost 는 그대로 둔 옆의 변경을 쥔 쪽에 알릴 것, unsure 는 그 변경을 했을 수도 있는 다른 배정들이다
`
CREATE TABLE works (
  id INTEGER PRIMARY KEY, run_id INTEGER NOT NULL REFERENCES runs(id), call_id TEXT NOT NULL, effect TEXT NOT NULL,
  since INTEGER NOT NULL, until INTEGER, UNIQUE (run_id, call_id)
);
ALTER TABLE seats ADD COLUMN kept_hash TEXT;
ALTER TABLE seats ADD COLUMN kept_run INTEGER;
ALTER TABLE seats ADD COLUMN kept_at INTEGER;
ALTER TABLE seats ADD COLUMN edit_at INTEGER;
ALTER TABLE seats ADD COLUMN lost_json TEXT;
ALTER TABLE seats ADD COLUMN unsure_json TEXT;
ALTER TABLE snapshots ADD COLUMN unsure_json TEXT;
`,
// 10 · 쥔 파일을 되돌리거나 그대로 둔 것을 그 배정에 알릴 것(core/keep.js 의 NOTES). 전하면 지운다. seats.lost_json 은 더 쓰지 않는다
`
CREATE TABLE seat_notes (
  id INTEGER PRIMARY KEY, assignment_id INTEGER NOT NULL REFERENCES assignments(id), kind TEXT NOT NULL,
  path TEXT NOT NULL, by_id INTEGER NOT NULL REFERENCES assignments(id), name TEXT
);
CREATE INDEX seat_notes_assignment ON seat_notes(assignment_id);
INSERT INTO seat_notes (assignment_id, kind, path, by_id, name)
  SELECT assignment_id, 'lost', path, json_extract(lost_json, '$.by'), json_extract(lost_json, '$.name') FROM seats WHERE released_at IS NULL AND json_extract(lost_json, '$.by') IS NOT NULL;
`,
// 11 · 사본 방식(core/workcopies.js). projects.copies 는 사용자가 켜는 스위치, carry 는 저장소가 무시해도 사본에 담을 경로다.
// copy_id 가 비었으면 원본에서 한 일이다. snapshots.copy_id 는 그 사본에서 합쳐 넣은 변경, own 은 합치기 전 그 사본이 고친 것만의 앞뒤(core/landed.js).
// copy_changes 는 실행이 사본에서 바꾼 파일이다. 합치기 전에는 문제의 변경이 아니라 snapshots 와 따로 적는다
`
ALTER TABLE projects ADD COLUMN copies INTEGER NOT NULL DEFAULT 0;
ALTER TABLE projects ADD COLUMN carry_json TEXT NOT NULL DEFAULT '[]';
CREATE TABLE copies (
  id INTEGER PRIMARY KEY, project_id INTEGER NOT NULL REFERENCES projects(id), assignment_id INTEGER NOT NULL REFERENCES assignments(id),
  name TEXT NOT NULL, place TEXT, root TEXT, stage TEXT NOT NULL DEFAULT 'making', why TEXT, try_at INTEGER, bytes INTEGER, left_json TEXT,
  merge_json TEXT, tries INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, merged_at INTEGER, removed_at INTEGER
);
CREATE INDEX copies_assignment ON copies(assignment_id);
ALTER TABLE assignments ADD COLUMN copy_id INTEGER;
ALTER TABLE runs ADD COLUMN copy_id INTEGER;
ALTER TABLE seats ADD COLUMN copy_id INTEGER;
ALTER TABLE snapshots ADD COLUMN copy_id INTEGER;
ALTER TABLE snapshots ADD COLUMN own_json TEXT;
CREATE TABLE copy_changes (
  id INTEGER PRIMARY KEY, copy_id INTEGER NOT NULL REFERENCES copies(id), issue_id INTEGER NOT NULL REFERENCES issues(id),
  assignment_id INTEGER NOT NULL REFERENCES assignments(id), run_id INTEGER NOT NULL REFERENCES runs(id),
  path TEXT NOT NULL, before_hash TEXT, after_hash TEXT, lost INTEGER NOT NULL DEFAULT 0,
  outside INTEGER NOT NULL DEFAULT 0, unsure_json TEXT, undo_id INTEGER, created_at INTEGER NOT NULL,
  UNIQUE (run_id, path)
);
CREATE INDEX copy_changes_copy ON copy_changes(copy_id);
CREATE INDEX copy_changes_assignment ON copy_changes(assignment_id);
`,
// 12 · 화면이 보낸 새 요청과 말(api/ui.js 의 once). 응답이 끊겨 같은 것을 다시 보내면 처음의 답을 돌려준다. place 는 보낸 주소다
`
CREATE TABLE sends (
  place TEXT NOT NULL, send_id TEXT NOT NULL, answer_json TEXT NOT NULL, created_at INTEGER NOT NULL,
  PRIMARY KEY (place, send_id)
);
CREATE INDEX sends_created ON sends(created_at);
`,
// 13 · 보고할 때 이미 들은 알림인가(core/keep.js 의 markTold). 들은 것은 배정이 끝난 뒤에 다시 전하지 않는다
`
ALTER TABLE seat_notes ADD COLUMN told INTEGER;
`,
// 14 · 클로드 코드 웹으로 보낸 문제(core/cloud.js). cloud_links 는 프로젝트마다 하나인 예약 작업의 주소와 토큰이다.
// projects 를 통째로 읽는 곳에 토큰이 딸려 가지 않게 따로 둔다
`
CREATE TABLE cloud_links (
  id INTEGER PRIMARY KEY, project_id INTEGER NOT NULL UNIQUE REFERENCES projects(id), url TEXT, token TEXT, created_at INTEGER NOT NULL
);
CREATE TABLE clouds (
  id INTEGER PRIMARY KEY, issue_id INTEGER NOT NULL UNIQUE REFERENCES issues(id), state TEXT NOT NULL, branch TEXT NOT NULL,
  session_id TEXT, url TEXT, commit_sha TEXT, error TEXT, problems_json TEXT NOT NULL DEFAULT '[]',
  sent_at INTEGER, arrived_at INTEGER, created_at INTEGER NOT NULL
);
`,
// 15 · 기억 제안이 왜 쓸모 있는지(core/memory.js 의 suggest). 사용자가 카드에서 보고 정하는 데만 쓰고 담당 파일에는 적지 않는다. 옛 제안은 비어 있다
`
ALTER TABLE memories ADD COLUMN why TEXT;
`,
// 16 · 지운 담당과 지운 기억(core/profile-edit.js). 담당은 표시만 하고, 본래 이름은 removed_name 에 두고 name 은 겹치지 않는 값으로 비켜 둔다.
// forgotten 은 지운 기억이다. held 는 갖고 있던 담당마다 { agent, raw: 파일에 적혀 있던 줄들 } 이다
`
ALTER TABLE agents ADD COLUMN removed_at INTEGER;
ALTER TABLE agents ADD COLUMN removed_name TEXT;
CREATE TABLE forgotten (
  id INTEGER PRIMARY KEY, project_id INTEGER NOT NULL REFERENCES projects(id), kind TEXT NOT NULL, text TEXT NOT NULL, where_json TEXT NOT NULL DEFAULT '[]',
  held_json TEXT NOT NULL, created_at INTEGER NOT NULL, restored_at INTEGER
);
`,
// 17 · '지금 다시 해 보기'(core/limits.js 의 tryNow). asked 는 지금의 시험을 사용자가 눌렀는지, again_at 은 다시 누를 수 있는 시각, failed 는 눌러서 떨어진 때와 까닭 { at, why }
`
ALTER TABLE limits ADD COLUMN asked INTEGER NOT NULL DEFAULT 0;
ALTER TABLE limits ADD COLUMN again_at INTEGER;
ALTER TABLE limits ADD COLUMN failed_json TEXT;
`];
