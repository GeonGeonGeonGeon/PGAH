import test from 'node:test';
import assert from 'node:assert/strict';
import { forbidden, danger, shellWrite, matchCommand } from '../server/shared/commands.js';

const root = 'C:\\일 폴더\\proj';
const yes = (fn, list) => { for (const command of list) assert.ok(fn(command), `걸려야 함: ${command}`); };
const no = (fn, list) => { for (const command of list) assert.equal(fn(command), null, `걸리면 안 됨: ${command}`); };

test('커밋·태그·push·브랜치 만들기는 막는다', () => {
  yes(forbidden, ['git commit -m "x"', 'git add -A && git commit -qm x', 'git -C sub push origin main', 'git tag v1.0', 'bash -c "git commit -m x"', 'cmd /c git push',
    'powershell -Command "git tag v1"', 'git branch new-one', 'git switch -c a', 'git -c core.hooksPath=x status', 'FOO=1 git merge dev', 'echo "$(git push)"',
    'git add -A', 'git add src/a.js && npm test', 'git rm --cached a.txt', 'git rm -r dist', 'git mv a b', 'git reset', 'git reset HEAD a.js', 'git restore --staged a.js', 'git update-index --chmod=+x a']);
  no(forbidden, ['git status', 'git diff --stat', 'git log --oneline -5', 'git tag -l', 'git tag', 'git branch', 'git branch --list "v*"', 'echo "git commit"',
    'grep -r "git push" docs', "cat <<'EOF'\ngit push\nEOF", 'git add -n .', 'git reset --hard', 'git ls-files -s', 'mv a b']);
});

test('되돌리기 어려운 명령은 확인을 받는다', () => {
  yes((command) => danger(command, root), ['rm -rf dist', 'rm -r dist', 'Remove-Item -Recurse -Force dist', 'Remove-Item dist -Rec', 'rd /s /q dist', 'git reset --hard',
    'git clean -fd', 'git stash', 'git restore src/a.js', 'git checkout -- a.js', 'rm ../밖.txt', 'cd .. && rm a.txt', 'rm $HOME/a', 'del C:\\Windows\\a.txt',
    'curl -X POST https://example.com', 'curl -d a=1 https://example.com', 'curl --json "{}" https://example.com', 'Invoke-RestMethod -Method Post -Uri https://example.com',
    'npm publish', 'gh pr create', 'scp a.txt host:/tmp', 'reg add HKCU\\X', 'setx A 1', 'npm install -g x', 'taskkill /F /IM node.exe', 'git config --global user.name x',
    'find . -name "*.log" -delete', 'Get-ChildItem | ForEach-Object { Remove-Item $_ }', 'bash -lc "rm -rf /c/x"']);
  no((command) => danger(command, root), ['rm src/old.js', 'Remove-Item src/old.js -Force', 'npm test', 'npm install', 'curl https://example.com', 'Invoke-WebRequest https://example.com',
    'git diff', 'git stash list', 'gh pr view 3', 'node build.js --force', 'ls -R', 'reg query HKCU\\X', 'echo "rm -rf dist"',
    "cat <<'EOF'\nrm -rf x\nEOF", 'docker ps', 'git clean -nd']);
});

test('셸로 파일 내용을 쓰는 명령을 찾는다', () => {
  yes(shellWrite, ['echo a > src/a.js', 'cat x >> b.txt', 'Set-Content a.js "x"', "'x' | Out-File a.js", 'sed -i s/a/b/ a.js', 'node -e "fs.writeFileSync(\'a\',\'b\')"',
    "cat > a.js <<'EOF'\nx\nEOF", '[IO.File]::WriteAllText("a","b")', 'echo a | tee a.txt', 'git apply fix.patch', 'patch -p1 < fix.patch']);
  no(shellWrite, ['npm test 2>&1', 'npm test > /dev/null', 'npm test 2>$null', 'node -e "if (1 > 0) console.log(1)"', 'npm test > /tmp/out.txt', 'cp a b', 'mkdir -p src/x',
    'git diff', 'npm test *> $null', 'grep "a => b" src', 'git apply --check fix.patch']);
});

test('증거 대조: 같은 명령만, 종료 코드가 그 명령의 것일 때만 인정한다', () => {
  const proven = { proven: true };
  assert.deepEqual(matchCommand('npm test', 'npm test'), proven);
  assert.deepEqual(matchCommand('cd app && npm  test', 'npm test'), proven);
  assert.deepEqual(matchCommand('"C:\\WINDOWS\\powershell.exe" -Command \'npm test\'', 'npm test'), proven);
  assert.deepEqual(matchCommand('cd app && npm test', 'cd app && npm test'), proven);
  assert.deepEqual(matchCommand('npm test 2>&1', 'npm test'), proven);
  assert.deepEqual(matchCommand('npm test && npm run lint', 'npm test'), proven);
  assert.deepEqual(matchCommand('npm test | tail -5', 'npm test'), { proven: false });
  assert.deepEqual(matchCommand('npm test || true', 'npm test'), { proven: false });
  assert.deepEqual(matchCommand('npm test; echo ok', 'npm test'), { proven: false });
  // 보고한 명령 스스로 앞의 실패를 가리면 인정하지 않는다
  for (const command of ['npm test; echo exit=$?', 'npm test | tail -3', 'npm test || true', 'if npm test; then echo ok; fi', 'echo "$(npm test)"', 'git diff --quiet; echo ok', "$a = 1; if ($a) { throw 'x' }; ls"]) assert.deepEqual(matchCommand(command, command), { proven: false }, command);
  for (const command of ['cd app; npm test', 'cat a.txt | grep x', 'git diff | grep x', 'npm run build && npm test', 'node -e "a(); b()"']) assert.deepEqual(matchCommand(command, command), proven, command);
  assert.equal(matchCommand('echo "$(npm test)"', 'npm test'), null);
  assert.equal(matchCommand('echo "npm test"', 'npm test'), null);
  assert.equal(matchCommand('npm test -- a', 'npm test'), null);
  assert.equal(matchCommand('ls', 'npm test'), null);
});
