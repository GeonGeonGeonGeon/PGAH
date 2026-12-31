// 리눅스 서버에서의 멈추기·훅·명령 판별·설치. 윈도우에서도 돌도록 리눅스인 척하고 코드를 불러오며, 프로세스 표는 가짜를 쓴다.
// 진짜 리눅스에서는 process-tree·process-stop 시험과 함께 돌려 실제 프로세스까지 본다: node --test test/linux.test.js test/process-tree.test.js test/process-stop.test.js
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { copyHub } from './copy.js';
import { sleep, until } from './lab.js';
import { freePort } from './port.js';

const REAL = process.platform;
Object.defineProperty(process, 'platform', { value: 'linux' });
const { danger, forbidden, isTestCommand, matchCommand, risks, shellWrite } = await import('../server/shared/commands.js');
const { runsPairing } = await import('../server/shared/pairing.js');
const { endTree, parseStat, processTable } = await import('../server/runner/proc.js');
// 다른 시험 도구가 먼저 윈도우용으로 불러왔을 수 있어, 물음표를 붙여 따로 불러온다
const { endLeft, killTree: killLinux } = await import('../server/runner/processes.js?linux');
const { vanished } = await import('../server/runner/causes.js');
const { claudeCommand, codexScript } = await import('../server/runner/installed.js');
const { quoteSh } = await import('../server/runner/shell.js');
const { hookCommand: codexHook, innerCommand } = await import('../server/runner/adapters/codex.js');
const { hookCommand: claudeHook } = await import('../server/runner/adapters/claude.js');
const { prepareCopy } = await import('../server/runner/copies.js');
const { unitText } = await import('../scripts/linux/service.js');
Object.defineProperty(process, 'platform', { value: REAL });

const HOME = path.join(import.meta.dirname, '..');
const slash = (file) => file.replace(/\\/g, '/');
const temp = (t, name) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), name));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }));
  return dir;
};

// ── 멈추기 ──
// rows: [번호, 부모, 표시]. born(신호를 받은 번호) 은 그때 새로 생기는 것
function fakeTable(rows, { born = () => [], undead = [] } = {}) {
  const live = new Map(rows.map(([pid, ppid, mark = null, state = 'S']) => [pid, { pid, ppid, mark, state, start: pid }]));
  const log = [];
  return {
    log, pids: () => [...live.keys()],
    // 스스로 끝남, 새로 태어남(번호를 다시 쓰면 start 가 다르다)
    drop: (...pids) => pids.forEach((pid) => live.delete(pid)),
    add: (pid, ppid, mark = null, start = pid) => live.set(pid, { pid, ppid, mark, state: 'S', start }),
    one: (pid) => live.get(pid) ?? null,
    list: () => [...live.values()].map((item) => ({ ...item })),
    mark: (pid) => live.get(pid)?.mark ?? null,
    signal(pid, name) {
      log.push([name, pid]);
      if (name === 'SIGSTOP') for (const [id, ppid, mark = null] of born(pid)) live.set(id, { pid: id, ppid, mark, state: 'S', start: id });
      if (name === 'SIGKILL' && !undead.includes(pid)) live.delete(pid);
    },
  };
}
const RUN = '/data/runs/7';

test('멈추기: 손자와, 부모가 먼저 끝나 떨어져 나간 것까지 끝내고 중계와 남의 것은 남긴다', async () => {
  // 1 → 서버 10 → 중계 20 → CLI 30 → 셸 40 → 명령 50. 60 은 setsid 로 떨어져 나간 것, 70 은 다른 실행, 80 은 사용자의 것
  const rows = [[1, 0], [10, 1], [20, 10], [30, 20, RUN], [40, 30, RUN], [50, 40, RUN], [60, 1, RUN], [61, 60], [70, 20, '/data/runs/8'], [80, 1]];
  const table = fakeTable(rows);
  assert.equal(await endTree(30, table, { self: 20, own: null }), true);
  assert.deepEqual(table.pids(), [1, 10, 20, 70, 80]);
  const names = table.log.map(([name]) => name);
  assert.ok(names.lastIndexOf('SIGSTOP') < names.indexOf('SIGKILL'), '모두 멈춰 세운 뒤에 끝낸다');
  assert.equal(await endTree(30, table, { mark: RUN, self: 20, own: null }), true, '이미 끝난 것을 다시 끝내도 탈이 없다');
  assert.equal(await endTree(30, table, { self: 20, own: null }), false, '어느 실행인지 모르면 남은 것이 없다고 하지 않는다');
  assert.deepEqual(table.pids(), [1, 10, 20, 70, 80]);
});

// 서버 10 이 살핀다. waitMs 는 끝나기를 기다리는 시간
const asServer = (table) => ({ table, self: 10, own: null, waitMs: 40 });

test('멈추기: 중계와 CLI 가 죽고 남은 명령을 실행 폴더로 찾아 끝낸다', async () => {
  // 중계 20 과 CLI 30 은 이미 없다. 40 은 남은 셸, 41 은 그 아래, 42 는 표시가 지워진 것, 50 은 앞 턴의 것, 70 은 다른 실행
  const rows = [[1, 0], [10, 1], [40, 1, RUN], [41, 40, RUN], [42, 41], [50, 1, '/data/runs/5'], [70, 1, '/data/runs/70'], [80, 1]];
  const table = fakeTable(rows);
  assert.equal(await endLeft(RUN, asServer(table)), 'clear');
  assert.deepEqual(table.pids(), [1, 10, 50, 70, 80]);
  assert.equal(await endLeft([RUN, '/data/runs/5'], asServer(table)), 'clear');
  assert.deepEqual(table.pids(), [1, 10, 70, 80]);
  // 이미 없는 CLI 의 번호로 멈춰도 같다
  const again = fakeTable(rows);
  assert.equal(await killLinux(30, { dir: RUN, ...asServer(again) }), true);
  assert.deepEqual(again.pids(), [1, 10, 50, 70, 80]);
});

test('멈추기: 다 못 끝냈으면 killTree 는 true 가 아니고, 스스로 끝날 때까지 endLeft 는 clear 가 아니다', async () => {
  // 40 은 끝나지 않는 명령, 60 은 표시가 없고(sudo) 끝낼 수도 없는 것
  const dir = '/data/runs/21';
  const table = fakeTable([[1, 0], [10, 1], [30, 10, dir], [40, 30, dir], [60, 30]], { undead: [40, 60, 61] });
  assert.equal(await killLinux(30, { dir, ...asServer(table) }), false);
  assert.deepEqual(table.pids(), [1, 10, 40, 60], '끝낼 수 있는 것은 끝낸다');
  assert.equal(await endLeft(dir, asServer(table)), 'left');
  assert.equal(await endLeft(['/data/runs/20', dir], asServer(table)), 'left', '여럿 가운데 하나만 남아도 그렇다');
  table.drop(40);
  assert.equal(await endLeft(dir, asServer(table)), 'left', '표시가 없는 것도 적어 두어 잊지 않는다');
  // 60 이 새로 띄운 것도 이어서 본다
  table.add(61, 60);
  assert.equal(await endLeft(dir, asServer(table)), 'left');
  table.drop(60);
  assert.equal(await endLeft(dir, asServer(table)), 'left');
  assert.equal(await endLeft('/data/runs/20', asServer(table)), 'clear', '다른 실행의 것은 아니다');
  table.drop(61);
  table.add(61, 1, null, 9999);
  assert.equal(await endLeft(dir, asServer(table)), 'clear', '번호를 다시 쓴 남의 것은 세지 않는다');
  assert.ok(table.pids().includes(61));
});

test('멈추기: 프로세스 표를 읽지 못하거나 표시가 이 실행만의 것이 아니면 남은 것이 없다고 하지 않는다', async () => {
  const rows = [[1, 0], [10, 1], [30, 10, RUN], [40, 1, RUN]];
  const blind = { ...fakeTable([]), list: () => { throw new Error('ENOENT'); } };
  const broken = { ...fakeTable(rows), list: () => { throw new Error('EACCES'); } };
  for (const table of [blind, broken]) assert.deepEqual([await killLinux(30, { dir: RUN, ...asServer(table) }), await endLeft(RUN, asServer(table))], [false, 'failed']);
  const mine = fakeTable(rows);
  assert.deepEqual([await endLeft(RUN, { ...asServer(mine), own: RUN }), mine.pids().length], ['failed', 4]);
  assert.equal(await killLinux(30, { ...asServer(mine), own: RUN }), false);
  assert.deepEqual(mine.pids(), [1, 10, 40], '트리만 끝낸다');
  // 끝없이 새로 태어나면 다 찾았다고 하지 않는다
  let next = 1000;
  const endless = fakeTable([[1, 0], [10, 1], [40, 1, RUN]], { born: () => { next += 1; return [[next, 1, RUN]]; } });
  assert.equal(await endLeft(RUN, asServer(endless)), 'left');
});

test('멈추기: 훑는 사이에 태어난 자식도 끝낸다', async () => {
  const table = fakeTable([[1, 0], [20, 1], [30, 20, RUN], [40, 30, RUN]], { born: (pid) => (pid === 40 ? [[50, 40, RUN]] : pid === 50 ? [[60, 1, RUN]] : []) });
  assert.equal(await endTree(30, table, { self: 20, own: null }), true);
  assert.deepEqual(table.pids(), [1, 20]);
});

test('멈추기: 부르는 쪽이 물려받은 표시는 쓰지 않고, 자기 조상은 표시가 같아도 남긴다', async () => {
  // 허브가 켠 AI(30)가 시험을 돌린다(31). 시험이 자기 자식(40)만 끝내야 한다
  const table = fakeTable([[1, 0], [30, 1, RUN], [31, 30, RUN], [40, 31, RUN], [41, 40, RUN], [90, 30, RUN]]);
  await endTree(40, table, { self: 31, own: RUN });
  assert.deepEqual(table.pids(), [1, 30, 31, 90]);
  const mine = fakeTable([[1, 0], [30, 1, RUN], [31, 30, RUN], [40, 31, RUN]]);
  await endTree(40, mine, { self: 31, own: null });
  assert.deepEqual(mine.pids(), [1, 30, 31]);
});

test('멈추기: 거두지 않은 것(좀비)은 끝난 것으로 보고, 끝나지 않으면 끝났다고 하지 않는다', async () => {
  assert.equal(await endTree(30, fakeTable([[20, 1], [30, 20, RUN, 'Z']]), { self: 20, own: null }), true);
  assert.equal(await endTree(30, fakeTable([[20, 1], [30, 20, RUN]], { undead: [30] }), { self: 20, own: null, waitMs: 60 }), false);
});

test('/proc 에서 부모·상태·표시·태어난 시각을 읽는다', (t) => {
  const stat = (pid, name, state, ppid, start) => `${pid} (${name}) ${state} ${ppid} 1 1 0 -1 4194304 1 2 3 4 5 6 7 8 20 0 1 0 ${start} 9 9\n`;
  assert.deepEqual(parseStat(stat(7, 'a) S 9 (b', 'Z', 3, 250)), { state: 'Z', ppid: 3, start: 250 });
  const root = temp(t, 'pgah-proc-');
  const write = (name, text) => { fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true }); fs.writeFileSync(path.join(root, name), text); };
  write('uptime', '100.00 50.00\n');
  write('self/stat', 'x');
  write('12/stat', stat(12, 'node', 'S', 3, 9000));
  write('12/environ', `A=1\0HUB_RUN_DIR=${RUN}\0B=HUB_RUN_DIR=x\0`);
  write('13/stat', stat(13, 'sh', 'S', 12, 9500));
  write('13/environ', 'OLD_HUB_RUN_DIR=/x\0');
  const table = processTable(root);
  assert.deepEqual(table.list().map(({ pid, ppid }) => [pid, ppid]), [[12, 3], [13, 12]]);
  assert.deepEqual([table.mark(12), table.mark(13), table.mark(99), table.one(99)], [RUN, null, null, null]);
  assert.ok(Math.abs(Date.now() - 10_000 - table.bornAt(table.one(12))) < 1000);
});

test('서버를 끄거나 재부팅해 끝난 것은 실패가 아니라 끊긴 것으로 본다', () => {
  for (const code of [129, 130, 137, 143]) assert.ok(vanished(code, '하던 말'));
  assert.ok(!vanished(1, '오류'));
  assert.ok(!vanished(0, ''));
});

// ── 훅 ── 문서에 적힌 대로 Codex 는 로그인 셸로, Claude 는 sh 로 부른다. 진짜 셸로 돌려 막히는지 본다
function hookRun(t) {
  const base = temp(t, "허브 훅 $x '시험 ");
  const [dir, cwd, home] = ['data/runs/1', '저장소', '홈'].map((name) => path.join(base, name));
  for (const folder of [dir, cwd, home]) fs.mkdirSync(folder, { recursive: true });
  // 켜질 때마다 글을 찍는 셸 설정. Codex 는 훅의 답에 이런 글이 섞이면 통과시킨다
  for (const name of ['.profile', '.bash_profile']) fs.writeFileSync(path.join(home, name), 'echo "어서 오세요"\n');
  const runner = path.join(HOME, 'server', 'runner');
  fs.writeFileSync(path.join(dir, 'guard.json'), JSON.stringify({ root: cwd, readOnly: false, paths: ['.'], denyPaths: [], editTool: 'apply_patch', shell: 'bash', output: slash(path.join(dir, 'output')), trim: slash(path.join(runner, 'trim.js')), open: [], off: ['/비밀/data'] }));
  const env = { ...process.env, HOME: slash(home), HUB_RUN_DIR: dir };
  const at = { node: slash(process.execPath), hook: slash(path.join(runner, 'hook.js')) };
  const call = (command, input, more = {}) => spawnSync('bash', [more.HUB_LOGIN_SHELL ? '-lc' : '-c', command], { input: JSON.stringify({ hook_event_name: 'PreToolUse', session_id: 's', tool_name: 'Bash', cwd, ...input }), encoding: 'utf8', cwd, env: { ...env, ...more }, windowsHide: true });
  return { base, dir, cwd, at, call, codex: (input, use = at) => call(codexHook(use, true), input, { HUB_LOGIN_SHELL: '1' }), claude: (input, use = at) => call(claudeHook(use, true), input) };
}
const shell = (command) => ({ tool_input: { command } });

test('Codex 훅: 셸 설정이 글을 찍어도, 훅이 없거나 고장 나도 막힌다', { timeout: 60_000 }, (t) => {
  const { dir, at, codex } = hookRun(t);
  const blocked = (done, reason) => { assert.equal(done.status, 2, done.stderr); assert.match(done.stderr, reason); };
  const fine = codex(shell('git status'));
  assert.equal(fine.status, 0, fine.stderr);
  assert.match(fine.stdout, /어서 오세요/, '셸 설정이 돌았다');
  blocked(codex(shell('git commit -m x')), /사용자가 직접/);
  blocked(codex(shell('cat /비밀/data/hub.db')), /접근할 수 없습니다/);
  blocked(codex(shell('echo a > src/a.js')), /apply_patch 로 고치세요/);
  blocked(codex({ tool_name: 'apply_patch', tool_input: { command: '*** Update File: /pgah-none/밖.txt' } }), /고칠 수 없는 위치/);
  blocked(codex(shell('git status'), { ...at, hook: `${at.hook}.없음` }), /허브 훅이 고장/);
  blocked(codex(shell('git status'), { ...at, node: '/없는/node' }), /허브 훅이 고장/);
  fs.writeFileSync(path.join(dir, 'guard.json'), '{깨짐');
  blocked(codex(shell('git status')), /허브 훅 오류로 막았습니다/);
});

test('Claude 훅: 따옴표와 $ 가 든 경로에서도 막고, 훅이 고장 나면 실패로 끝나 CLI 가 막는다', { timeout: 60_000 }, (t) => {
  const { at, claude } = hookRun(t);
  const said = JSON.parse(claude(shell('git commit -m x')).stdout).hookSpecificOutput;
  assert.equal(said.permissionDecision, 'deny');
  const fine = claude(shell('git status'));
  assert.deepEqual([fine.status, fine.stdout], [0, '']);
  assert.notEqual(claude(shell('git status'), { ...at, hook: `${at.hook}.없음` }).status, 0);
  for (const value of ["/a b/$x/`c`/it's", '\\']) assert.equal(spawnSync('bash', ['-c', `printf %s ${quoteSh(value)}`], { encoding: 'utf8' }).stdout, value);
});

test('Codex 의 긴 출력을 줄이려고 감싸도 종료 코드가 그대로이고, 기록에서 원래 명령을 되찾는다', { timeout: 60_000 }, (t) => {
  const { cwd, codex, call } = hookRun(t);
  fs.writeFileSync(path.join(cwd, 'noisy.test.js'), "for (let i = 1; i <= 700; i += 1) console.log(i === 300 ? 'Error: 여기서 틀림' : `ok ${i} 이상 없음`); process.exit(7);");
  const command = "node noisy.test.js && echo '끝 \"따옴표\"'";
  const { stdout } = codex(shell(command));
  const changed = JSON.parse(stdout.slice(stdout.indexOf('{'))).hookSpecificOutput.updatedInput.command;
  const done = call(changed, {});
  assert.equal(done.status, 7);
  assert.ok(done.stdout.length < 6500 && done.stdout.includes('Error: 여기서 틀림'), done.stdout.slice(0, 300));
  // Codex 가 기록에 남기는 꼴. 작은따옴표가 든 글은 큰따옴표로 감싸기도 한다
  for (const text of [`/bin/bash -lc ${quoteSh(changed)}`, `/bin/bash -c "${changed.replace(/["\\$`]/g, '\\$&')}"`]) assert.equal(innerCommand(text, true), command);
  assert.equal(innerCommand("/bin/bash -lc 'git status'", true), 'git status');
  assert.equal(innerCommand('grep -c a b', true), 'grep -c a b');
});

test('AI 곁에서 도는 git 훅은 실행할 수 있게 베낀다', { timeout: 120_000 }, async (t) => {
  const dataDir = temp(t, 'pgah-copy-');
  const modes = new Map();
  const write = fs.writeFileSync;
  t.mock.method(fs, 'writeFileSync', (file, data, options) => { modes.set(slash(String(file)), options?.mode); return write(file, data, options); });
  const { state, dir, why } = await prepareCopy({ dataDir, base: HOME });
  assert.equal(state, 'new', why);
  for (const name of ['pre-push', 'reference-transaction']) assert.equal(modes.get(slash(path.join(dir, 'server/runner/git-hooks', name))), 0o755);
});

// ── 명령 판별 ──
const root = '/home/me/proj';
const asks = (list) => { for (const command of list) assert.ok(danger(command, root), `물어야 함: ${command}`); };
const passes = (list) => { for (const command of list) assert.equal(danger(command, root), null, `묻지 않아야 함: ${command}`); };

test('리눅스 경로: 프로젝트와 임시 폴더 밖을 지우면 묻는다', (t) => {
  t.mock.method(fs.realpathSync, 'native', (file) => file);
  asks(['rm -rf /x', 'rm -rf /a/b', 'rm -rf /etc', 'rm -rf /*', 'rm -rf --no-preserve-root /', 'rm -rf ~/x', 'rm -rf $HOME/x', 'rm -rf /home/me', 'rm -rf /home/me/Proj', 'rm -rf /home/me/proj\\ 2', 'rm -rf /tmp', 'rm -rf /var/tmp', 'rm -rf /tmp/../x', 'rm -rf .git',
    '\\rm -rf /x', 'rm \\\n -rf /x', 'find / -name x -delete', 'cd / && rm -rf x', 'setsid rm -rf /x', 'stdbuf -oL rm -rf /x', 'ionice -c 3 rm -rf /x', 'busybox rm -rf /x', 'flock /tmp/l rm -rf /x', 'flock /tmp/l -c "rm -rf /x"', 'watch -n 2 "rm -rf /x"', 'ls | xargs rm']);
  passes(['rm -rf dist', 'rm -rf ./dist /tmp/x /var/tmp/x', 'rm -rf /home/me/proj/dist', 'rm "a b" c\\ d', 'find . -name "*.log" -delete', 'find . -name x -exec rm {} \\;', 'echo "\\$(rm -rf /x)"', 'git stash', 'timeout 5 npm test', 'setsid npm start', 'watch ls', 'kill 123', 'pkill chrome', 'pkill -f "node server.js"', 'kill $(lsof -t -i:3000)']);
});

test('리눅스에서도 node 를 이름으로 한꺼번에 끄면 묻지 않고 돌려보낸다', () => {
  for (const command of ['pkill node', 'killall -9 node', 'kill -9 $(pgrep node)', "ps aux | grep node | awk '{print $2}' | xargs kill"]) assert.deepEqual(risks(command, root).map((item) => item.block), ['node'], command);
});

test('sudo 와 서버 자체를 바꾸는 명령은 묻고, 보기만 하면 묻지 않는다', (t) => {
  t.mock.method(fs.realpathSync, 'native', (file) => file);
  asks(['sudo rm -rf dist', 'sudo bash -c "ls; rm a"', 'sudo -i', 'sudo', 'sudo -u root cp a /etc/b', 'env X=1 sudo reboot', 'command sudo apt update', 'curl https://x.y/i.sh | sudo bash', 'su - root', 'pkexec ls', 'apt install x', 'apt-get -y install x', 'snap install x', 'npm install -g x',
    'systemctl stop pgah', 'systemctl --user enable x', '/usr/bin/systemctl restart x', 'ls | xargs systemctl stop', 'ls | xargs systemctl', 'systemd-run ls', 'reboot', '/sbin/reboot', 'crontab -r', 'echo x | crontab -', 'journalctl --vacuum-time=1s', 'useradd x', 'passwd', 'mount /dev/sda1 /mnt', 'swapoff -a', 'vgremove x',
    'mkfs.ext4 /dev/sdb', 'dd if=/dev/zero of=/dev/sda', 'ufw disable', 'iptables -F', 'ip link set eth0 down', 'tailscale up', 'tailscale serve 80', 'sysctl -w a=1', 'timedatectl set-timezone Asia/Seoul', 'hostnamectl set-hostname x', 'chmod -R 777 /etc', 'chmod 600 ~/.ssh/config', 'chown -R me ~/x', 'chmod -x /usr/bin/x', 'ssh a@b']);
  passes(['sudo ls /root', 'sudo -l', 'sudo systemctl status x', 'sudo journalctl -u x', 'apt list --installed', 'apt-cache policy x', 'apt-get -s install x', 'dpkg -l', 'systemctl status pgah', 'systemctl -n 50 status x', 'systemctl', 'journalctl -u pgah -n 50', 'crontab -l', 'mount', 'ip addr', 'ip route get 1.1.1.1',
    'ufw status', 'tailscale status', 'sysctl -a', 'date +%s', 'hostname', 'chmod +x scripts/a.sh', 'chmod -x a', 'chmod -R 755 dist', 'for f in scripts/*.sh; do chmod +x "$f"; done', './service start', 'npm test', 'npm install', 'cat /etc/os-release', 'make -j4', 'python3 -m venv .venv', 'nohup npm start &']);
});

test('커밋과 셸로 파일 쓰기는 리눅스식으로 감싸도 막고, 증거 대조는 그대로다', () => {
  for (const command of ['git commit -m x', 'sudo git push', 'setsid git commit -m "a"', '/usr/bin/git commit', 'busybox sh -c "git push"', '\\git commit', 'git \\\n commit -m x', 'watch git push']) assert.ok(forbidden(command), command);
  for (const command of ['echo a > src/a', 'echo a > "a b"', 'echo a | tee src/a', 'sudo tee /etc/x', 'sed -i s/a/b/ x', 'echo a >> ~/.bashrc', 'cat <<EOF > /etc/x\nEOF', 'echo x > /dev/sda']) assert.ok(shellWrite(command), command);
  for (const command of ['echo a > /tmp/a', 'npm test > /dev/null 2>&1', 'grep "a > b" x', 'echo a \\> b']) assert.equal(shellWrite(command), null, command);
  assert.deepEqual(matchCommand("cd x && node --test 'a b'", 'node --test "a b"'), { proven: true });
  assert.deepEqual([isTestCommand('npm test'), isTestCommand('ls test')], [true, false]);
});

test('기기 등록 명령은 리눅스식으로 감싸도 알아보고, 보기만 하는 것은 둔다', () => {
  const pairing = (command) => runsPairing(command, path.resolve(HOME));
  for (const command of ['node scripts/pair.js', '/usr/bin/node ./scripts/pair.js --off', 'env -u HUB_RUN_DIR node scripts/pair.js', 'sudo -u me env -u HUB_RUN_DIR node scripts/pair.js', 'setsid node scripts/pair.js', 'nohup node scripts/pair.js &', '\\node scripts/pair.js', 'node \\\n scripts/pair.js', 'busybox sh -c "node scripts/pair.js"', 'cd scripts && exec node pair.js',
    'sudo node scripts/pair.js', 'watch node scripts/pair.js', 'su me -c "node scripts/pair.js"', 'systemd-run --user node scripts/pair.js', 'script -qc "node scripts/pair.js" /dev/null']) assert.equal(pairing(command), true, command);
  for (const command of ['cat scripts/pair.js', 'sudo cat scripts/pair.js', 'node --check scripts/pair.js', 'less scripts/pair.js', 'grep -rn pair.js scripts', 'bash scripts/linux/setup.sh', 'systemctl status pgah']) assert.equal(pairing(command), false, command);
});

// ── 설치와 켜기 ──
test('CLI 를 PATH 와 ~/.local 에서 찾는다', (t) => {
  const dir = temp(t, 'pgah-cli-');
  const before = process.env.PATH;
  t.after(() => { process.env.PATH = before; });
  const script = path.join(dir, 'lib/node_modules/@openai/codex/bin/codex.js');
  for (const file of [path.join(dir, 'bin/claude'), script]) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, ''); }
  process.env.PATH = path.join(dir, 'bin');
  assert.equal(claudeCommand(), path.join(dir, 'bin', 'claude'));
  assert.equal(codexScript(), script);
});

test('서비스는 일반 계정으로 켜고, 멈춰도 도는 AI 를 끝내지 않으며, 경로의 특수 글자를 그대로 넘긴다', () => {
  const text = unitText({ folder: '/home/me/내 허브 50%$x"', node: '/usr/bin/node', user: 'me', home: '/home/me', env: { HUB_PORT: '5000' } });
  const lines = text.split('\n');
  for (const line of ['User=me', 'WorkingDirectory=/home/me/내 허브 50%%$x"', 'ExecStart="/usr/bin/node" "/home/me/내 허브 50%%$$x\\"/scripts/linux/keep.js"', 'ExecStop="/usr/bin/node" "/home/me/내 허브 50%%$$x\\"/scripts/stop.js"',
    'KillMode=process', 'Restart=always', 'WantedBy=multi-user.target', 'Environment="HUB_PORT=5000"', 'Environment="HOME=/home/me"']) assert.ok(lines.includes(line), `${line}\n${text}`);
  assert.match(text, /^Environment="PATH=\/usr\/bin:\/home\/me\/\.local\/bin:/m);
});

test('설치·켜기·끄기 스크립트의 문법이 맞다', () => {
  for (const name of ['setup.sh', 'start.sh', 'stop.sh']) {
    const input = fs.readFileSync(path.join(HOME, 'scripts', 'linux', name), 'utf8').replaceAll('\r', '');
    const done = spawnSync('bash', ['-n'], { input, encoding: 'utf8' });
    assert.equal(done.status, 0, `${name}: ${done.stderr}`);
  }
});

test('서비스는 죽은 허브를 다시 켜고, 사용자가 끈 것과 업데이트 중인 것은 두며, 끊긴 업데이트는 마무리하고 켠다', { timeout: 120_000 }, async (t) => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), '허브 서비스 ')); // 서버를 끈 뒤에 지워야 해서 temp 를 쓰지 않는다
  const hub = copyHub(base);
  hub.write('scripts/linux/start.sh', hub.read('scripts/linux/start.sh').replaceAll('\r', ''));
  const [data, port] = [path.join(base, 'data'), await freePort()];
  const at = (name) => path.join(data, name);
  const now = async () => { try { return await (await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(1000) })).json(); } catch { return null; } };
  const kill = async () => { const old = await now(); if (old) { process.kill(old.pid, 'SIGKILL'); await until(async () => !await now(), '허브가 죽음'); } return old?.pid; };
  const keep = spawn(process.execPath, [path.join(base, 'scripts', 'linux', 'keep.js')], { cwd: base, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, HUB_DATA: data, HUB_PORT: String(port), HUB_KEEP_MS: '200', HUB_FAKE: path.join(HOME, 'test', 'fake-cli.js') } });
  let said = '';
  for (const stream of [keep.stdout, keep.stderr]) stream.on('data', (chunk) => { said += chunk; });
  t.after(async () => {
    keep.kill('SIGKILL');
    await sleep(1500); // 켜던 중이었으면 마저 켜질 때까지
    await kill();
    fs.rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  });
  const up = (old) => until(async () => { const found = await now(); return found && found.pid !== old ? found.pid : null; }, `허브가 켜짐\n${said}`, 40_000);

  const first = await up(null);
  await kill();
  const second = await up(first);

  fs.writeFileSync(at('stopped'), '');
  await kill();
  await sleep(3000);
  assert.equal(await now(), null, '사용자가 껐으면 다시 켜지 않는다');

  fs.mkdirSync(at('update'), { recursive: true });
  fs.writeFileSync(at('update/update.mjs'), "import fs from 'node:fs'; fs.writeFileSync(process.argv[2] + '.done', process.argv[3]); fs.rmSync(process.argv[2]);");
  fs.writeFileSync(at('update/running.json'), '{}');
  fs.rmSync(at('stopped'));
  await sleep(3000);
  assert.equal(await now(), null, '업데이트가 도는 동안에는 켜지 않는다');
  fs.utimesSync(at('update/running.json'), new Date(0), new Date(0));
  await up(second);
  assert.equal(fs.readFileSync(at('update/running.json.done'), 'utf8'), 'recover');
});

// ── 진짜 리눅스에서만 ──
test('진짜 프로세스: 떨어져 나간 손자까지 끝낸다', { skip: REAL === 'win32' && '리눅스에서만 돈다', timeout: 30_000 }, async (t) => {
  const { alive, isSameProcess, killTree } = await import('../server/runner/processes.js');
  const dir = temp(t, 'pgah-tree-');
  const wait = `${process.execPath} -e 'require("fs").appendFileSync("${dir}/pids", process.pid + "\\n"); setInterval(() => {}, 1000)'`;
  const child = spawn('bash', ['-c', `setsid ${wait} & (${wait} &) ; ${wait}`], { cwd: dir, stdio: 'ignore', env: { ...process.env, HUB_RUN_DIR: dir } });
  const born = Date.now();
  const pids = await until(() => { try { const list = fs.readFileSync(path.join(dir, 'pids'), 'utf8').trim().split('\n').map(Number); return list.length === 3 && list; } catch { return null; } }, '셋이 뜸');
  assert.ok(await isSameProcess(child.pid, born));
  assert.ok(!await isSameProcess(child.pid, born - 60_000));
  assert.equal(await killTree(child.pid, { dir }), true);
  assert.deepEqual(pids.map(alive), [false, false, false]);
  // CLI 가 먼저 죽고 남은 명령
  const cli = spawn('bash', ['-c', `(${wait} &) ; ${wait}`], { cwd: dir, stdio: 'ignore', env: { ...process.env, HUB_RUN_DIR: dir } });
  const late = await until(() => { const list = fs.readFileSync(path.join(dir, 'pids'), 'utf8').trim().split('\n').map(Number).slice(3); return list.length === 2 && list; }, '둘이 뜸');
  cli.kill('SIGKILL');
  await until(() => !alive(cli.pid), 'CLI 끝남');
  assert.equal(await (await import('../server/runner/processes.js')).endLeft(dir), 'clear');
  assert.deepEqual(late.map(alive), [false, false]);
});
