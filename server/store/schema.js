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
`];
