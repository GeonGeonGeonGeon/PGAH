// Claude 의 도구 가운데 허브가 아는 것. 여기에 없으면(CLI 새 버전에 생긴 도구) 훅이 막는다(runner/adapters/claude.js, runner/hook.js).

// 훅이 부를 때마다 검사하는 도구. CHANGING 은 끝난 뒤에도 살핀다
export const CHANGING = ['Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'Bash', 'PowerShell'];
export const CHECKED = [...CHANGING, 'Read', 'Grep', 'Glob'];

// 전부터 훅 없이 돌던 도구. Monitor 의 명령은 CLI 가 Bash 의 훅으로 보내므로, CHECKED 에 넣으면 같은 명령을 두 번 검사한다
const FREE = ['Agent', 'Task', 'TaskOutput', 'TaskStop', 'TaskCreate', 'TaskGet', 'TaskList', 'TaskUpdate', 'TodoWrite', 'ToolSearch', 'WebFetch', 'WebSearch',
  'ListMcpResourcesTool', 'ReadMcpResourceTool', 'ReadMcpResourceDirTool', 'ListAgents', 'SendMessage', 'ReportFindings', 'Monitor', 'Workflow', 'ScheduleWakeup',
  'CronCreate', 'CronDelete', 'CronList', 'RemoteTrigger', 'EnterWorktree', 'ExitWorktree'];

// 모르는 도구에 걸리는 훅의 matcher. MCP 도구(mcp__ 로 시작)는 걸리지 않아 부를 때마다 훅을 띄우지 않는다
export const UNKNOWN = `^(?!mcp__|(?:${[...CHECKED, ...FREE].join('|')})$)`;
// CLI 는 도구의 옛 별칭도 matcher 와 견줘, 아는 도구인데 별칭 때문에 걸리기도 한다. 그래서 훅은 진짜 이름으로 다시 본다
export const isUnknown = (name) => new RegExp(UNKNOWN).test(name);
