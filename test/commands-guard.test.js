// 꼭 물어야 할 명령은 묻고 평소 명령은 묻지 않는지: gh 쓰기, 패키지 배포, node 한꺼번에 끄기, git clean -x. 판별만 하므로 여기 적힌 명령은 하나도 실행되지 않는다.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { hasEffect, risks } from '../server/shared/commands.js';

const root = process.platform === 'win32' ? 'C:\\일 폴더\\proj' : '/srv/proj'; // 없는 폴더
const verdict = (command, shell, at = root) => { const found = risks(command, at, at, shell); return found.find((item) => item.block)?.block ?? (found.length ? '물음' : '그냥 둠'); };
// 하나가 틀려도 나머지를 마저 보고, 틀린 것을 모두 보인다
const all = (want, list, shell = 'bash') => assert.deepEqual(list.filter((command) => verdict(command, shell) !== want).map((command) => `${command} → ${verdict(command, shell)}`), [], `${want} 이어야 함`);
const asks = (list, shell) => all('물음', list, shell);
const free = (list, shell) => all('그냥 둠', list, shell);
const kinds = (command) => risks(command, root).map((item) => item.kind);

test('gh 가 보기인지는 하위 명령 자리로만 본다', () => {
  asks(['gh label create status', 'gh issue create -t 제목 -b 내용 --label status', 'gh issue create --title view --body list', 'gh pr comment 3 -b list', 'gh pr edit 3 --add-label status', 'gh pr merge 3 --subject diff', 'gh release create v1 --notes search', 'gh -R a/b label create status', 'gh label -R a/b create list',
    'gh api repos/a/b/x -X DELETE status', 'gh api repos/a/b/issues -f title=list', 'gh repo deploy-key add list', 'gh repo create view', 'gh secret set status', 'gh workflow run status', 'gh alias set list x', 'gh browse status', 'bash -c "gh label create status"']);
  free(['gh pr view 3', 'gh auth status', 'gh status', 'gh pr list --state all', 'gh pr ls', 'gh pr diff 3', 'gh pr checks 3', 'gh pr status', 'gh pr -R a/b view 3', 'gh -R a/b pr view 3', 'gh --repo a/b issue list', 'gh pr --repo=a/b list', 'gh search issues x', 'gh search prs --author x create', 'gh run view 3 --log', 'gh run list --workflow create',
    'gh issue list --label create', 'gh repo view a/b', 'gh repo deploy-key list', 'gh repo autolink view 1', 'gh release view v1', 'gh api repos/a/b/pulls', 'gh extension list', 'gh project list --owner a', 'gh label list | head', 'gh pr list | xargs -n1 gh pr view']);
});

test('gh 의 계속 허용은 하위 명령까지 같아야 통한다', () => {
  assert.deepEqual(kinds('gh label create status -R a/b'), ['gh label create a/b']);
  // 저장소를 앞에 적어도 하는 일이 다르면 다른 종류다
  assert.deepEqual(kinds('gh pr --repo a/b comment 1 -b x'), ['gh pr comment a/b']);
  assert.deepEqual(kinds('gh pr --repo a/b merge 1'), ['gh pr merge a/b']);
  assert.deepEqual(kinds('gh issue --repo a/b delete 1'), [null]);
  assert.deepEqual(kinds('gh label create status'), [null], '저장소가 보이지 않으면 매번 묻는다');
});

test('패키지 프로그램의 배포는 하위 명령 자리로 보고, 외부로 올리는 것은 매번 묻는다', () => {
  const sends = ['npm publish', 'npm publish --access public', 'npm --tag x publish', 'npm --registry https://r.example.com publish', 'npm --foo bar publish', 'npm -f publish', 'npm -w a publish', 'npm unpublish x@1', 'npm deprecate x@1 a', 'npm exec -- npm publish',
    'pnpm publish', 'pnpm -r publish', 'pnpm --filter test publish', 'pnpm -r exec npm publish', 'yarn publish', 'yarn npm publish', 'yarn --cwd web publish', 'yarn workspace test npm publish', 'yarn workspaces foreach -A npm publish', 'cat a | xargs npm publish',
    'cargo publish', 'cargo +nightly publish', 'cargo --config a publish', 'cargo ws publish', 'cargo xtask publish', 'gem push a.gem', 'twine upload dist/*', 'python -m build && twine upload dist/*', 'nuget push a.nupkg',
    'dotnet nuget push a.nupkg -s https://n.example.com', 'dotnet publish && dotnet nuget push a.nupkg',
    // 내 프로그램이나 스크립트에 넘긴 하위 명령
    'npm run lerna -- publish', 'npm run release -- --yes publish', 'dotnet run --project tools -- publish', 'cargo run -- publish',
    // 이름으로 보는 것
    'npm run deploy', 'npm run deploy -- --force', 'npm run publish', 'npm --prefix web run deploy', 'npm run --silent deploy', 'npm run build:deploy', 'yarn deploy', 'yarn --cwd web deploy', 'pnpm run web:deploy',
    // 밖으로 내보낼 수 있는 dotnet publish
    'dotnet publish -p:PublishProfile=Prod', 'dotnet publish /p:PublishProfile=Prod /p:Password=x', 'dotnet publish --property:PublishProfile=Prod', 'dotnet publish "-p:Configuration=Release;PublishProfile=Prod"', 'dotnet publish -p:WebPublishMethod=MSDeploy', 'dotnet publish -p:PublishUrl=https://a.example.com', 'dotnet publish /t:PublishContainer -p:ContainerRegistry=r.example.com'];
  asks(sends);
  assert.deepEqual(sends.filter((command) => !kinds(command).includes(null)), [], '계속 허용을 주지 않는다');

  free(['dotnet publish', 'dotnet publish -c Release', 'dotnet publish src/App.csproj -c Release -r win-x64 --self-contained -o out', 'dotnet publish src/App.Deploy.csproj', 'dotnet publish -p:PublishSingleFile=true -p:PublishDir=out', 'dotnet publish -p:WebPublishMethod=FileSystem', 'dotnet publish /t:PublishContainer',
    'dotnet build src/Upload/App.csproj', 'dotnet restore src/App.Deploy.csproj', 'dotnet test --filter Publish', 'dotnet test src/Publish.Tests -- upload', 'dotnet add package Foo.Deploy', 'dotnet pack', 'dotnet nuget list source', 'dotnet tool restore',
    'npm test -- upload', 'npm test upload', 'npm t -- publish', 'npm run test -- upload', 'npm run test:unit -- publish', 'npm run e2e -- upload', 'npm run lint -- push', 'npm --silent test -- upload', 'npm install upload', 'npm i -D gh-deploy', 'npm uninstall publish', 'npm view publish', 'npm pack', 'npm ci && npm run build', 'npm run dev',
    'yarn add upload', 'yarn jest upload', 'yarn test push', 'pnpm vitest run upload', 'pnpm exec jest publish', 'pnpm -r exec vitest upload', 'pnpm install', 'cargo test publish', 'cargo build -p upload', 'cargo add push', 'cargo run -- list', 'gem install push', 'gem build a.gemspec', 'twine check dist/*', 'nuget restore', 'nuget install Upload']);
});

const TASKKILL = ['taskkill /F /IM node.exe', 'taskkill //F //IM node.exe //T', 'taskkill -f -im node.exe', 'taskkill /IM "node*" /F', 'taskkill /F /IM chrome.exe /IM node.exe', 'taskkill /F /FI "IMAGENAME eq node.exe"', 'taskkill /F /IM * /FI "IMAGENAME eq node.exe"', 'taskkill /F /IM node.exe /FI "PID ne 123"', 'cmd /c "taskkill /F /IM node.exe > nul 2>&1"', 'cmd //c taskkill /F /IM node.exe'];
test('node 를 이름으로 한꺼번에 끄는 것은 묻지 않고 돌려보낸다', () => {
  all('node', [...TASKKILL, 'npm test; taskkill /F /IM node.exe', 'wmic process where "name=\'node.exe\'" delete', 'powershell -Command "Stop-Process -Name node -Force"', 'powershell -NoProfile -Command "Get-Process node -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue"',
    'pkill node', 'pkill -9 node', 'pkill -f node', 'pkill -9 -x node', 'pkill -u me node', "pkill -SIGKILL 'node.*'", 'killall node', 'killall -9 -q node', 'killall -s KILL node', 'timeout 5 pkill node', 'bash -c "pkill node"', "node -e \"require('child_process').execSync('taskkill /F /IM node.exe')\"",
    'kill -9 $(pgrep node)', 'kill $(pidof node)', 'kill "$(pgrep -f node)"', 'kill `pgrep node`', 'pgrep node | xargs kill -9', "ps aux | grep node | grep -v grep | awk '{print $2}' | xargs kill -9", "kill -9 $(ps aux | grep '[n]ode' | awk '{print $2}')", "ps aux | awk '/node/ {print $2}' | xargs kill",
    'for p in $(pgrep node); do kill -9 $p; done', 'P=$(pgrep node); kill $P', 'pgrep node | while read pid; do kill $pid; done', "tasklist | grep node.exe | awk '{print $2}' | xargs -I{} taskkill //F //PID {}",
    // 뒤에 물을 것이 있어도 돌려보내는 것이 먼저다
    'npm publish; pkill node']);
  all('node', ['Stop-Process -Name node -Force', 'Stop-Process -ProcessName "node"', 'Stop-Process -Name chrome,node', 'spps -n node*', 'kill -Name node', 'taskkill /F /IM node.exe',
    'Get-Process node | Stop-Process', 'Get-Process -Name node -ea 0 | Stop-Process -Force', 'gps node* | kill', 'Get-Process node | ForEach-Object { Stop-Process -Id $_.Id -Force }', 'Get-Process node | % { $_.Kill() }', 'Get-Process node | % Kill', '(Get-Process node).Kill()',
    'Stop-Process -Id (Get-Process node).Id -Force', 'Stop-Process (Get-Process node)', "Get-Process | Where-Object { $_.ProcessName -eq 'node' } | Stop-Process -Force", "Get-Process | Where-Object Name -like 'node*' | Stop-Process", 'Get-Process node | Where-Object { $_.Id -ne $PID } | Stop-Process',
    'Get-Process node | Select-Object -ExpandProperty Id | ForEach-Object { taskkill /F /PID $_ }', '$p = Get-Process node; $p | Stop-Process', '$p = Get-Process -Name node; Stop-Process -Id $p.Id', 'foreach ($p in Get-Process node) { Stop-Process $p }', '$l = @(Get-Process node); foreach ($p in $l) { $p.Kill() }',
    "Get-CimInstance Win32_Process -Filter \"Name='node.exe'\" | Invoke-CimMethod -MethodName Terminate", "Get-CimInstance Win32_Process -Filter \"Name = 'node.exe'\" | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }"], 'powershell');
  assert.ok(hasEffect('taskkill /F /IM node.exe', root) && hasEffect('kill 3', root), '허브가 다시 돌리지 않는 것은 그대로다');
});

test('번호로 하나를 끄거나, 다른 프로그램이나 node 의 일부만 끄거나, 보기만 하는 것은 그대로 지나간다', () => {
  free(['taskkill /PID 3', 'taskkill //F //PID 1234 //T', 'taskkill /F /IM chrome.exe', 'taskkill /F /IM nodemon.exe', 'taskkill /F /FI "IMAGENAME eq chrome.exe"', 'taskkill /F /IM node.exe /FI "PID eq 3"', 'tasklist /FI "IMAGENAME eq node.exe"', 'tasklist | grep node',
    'kill -9 3', 'kill 123 456', 'kill -INT 3', 'kill %1', 'kill $!', 'kill "$SERVER_PID"', 'kill $(cat server.pid)', 'kill $(lsof -t -i:3000)', 'lsof -ti:3000 | xargs kill -9', 'node server.js & P=$!; sleep 1; kill $P', 'for p in 1 2; do kill $p; done',
    'pkill -f "node server.js"', 'pkill -f server.js', 'pkill -f node_modules/.bin/vite', 'pkill chrome', 'pkill -n node', 'pkill -P 123 node', 'pkill -0 node', 'killall chrome', 'killall nodemon',
    'pgrep -fl node', 'ps aux | grep node', 'ps aux | grep node; kill $PID', 'pgrep node; kill 3', "ps aux | grep node | grep server.js | awk '{print $2}' | xargs kill", 'pgrep node | head -1 | xargs kill',
    'grep -r "taskkill /F /IM node.exe" docs', 'echo "pkill node"', "cat <<'E'\npkill node\ntaskkill /IM node.exe\nE", 'npx kill-port 3000', 'node kill.js']);
  free(['Stop-Process -Id 3 -Force', 'Stop-Process 3', 'Stop-Process -Name chrome', 'Stop-Process -Name node -WhatIf', 'Get-Process node', 'Get-Process node | Select-Object Id, StartTime', 'Get-Process node | Where-Object { $_.Id -eq 3 } | Stop-Process', 'Get-Process node | Sort-Object StartTime | Select-Object -Last 1 | Stop-Process',
    'Get-Process chrome | Stop-Process', 'Get-Process -Id 3 | Stop-Process', 'Stop-Process -Id (Get-NetTCPConnection -LocalPort 3000).OwningProcess', 'Get-NetTCPConnection -LocalPort 3000 | ForEach-Object { Stop-Process -Id $_.OwningProcess }', '$p = Start-Process node a.js -PassThru; Get-Process node; $p.Kill()',
    "Get-CimInstance Win32_Process -Filter \"Name='node.exe'\" | Where-Object { $_.CommandLine -like '*server.js*' } | ForEach-Object { Stop-Process -Id $_.ProcessId }"], 'powershell');
});

test('git 이 무시하는 파일까지 지우는 git clean 은 묻고, 미리 보기와 -x 없는 것은 묻지 않는다', (t) => {
  const cleans = ['git clean -fdx', 'git clean -xdf', 'git clean -f -x', 'git clean -f -d -X', 'git clean -fX', 'git clean -x -f dist', 'git -C sub clean -fdx', 'git clean -fdx -e node_modules', 'git clean -fdx -enode', 'git clean -fdxe node', 'git clean -fdx --exclude n', 'npm ci; git clean -ffdx', 'bash -c "git clean -fdx"', 'git submodule foreach --recursive git clean -fdx', "git submodule foreach 'git clean -fdx'"];
  asks(cleans);
  assert.deepEqual(cleans.filter((command) => !kinds(command).includes(null)), [], '계속 허용을 주지 않는다');
  free(['git clean -fd', 'git clean -f', 'git clean -fd dist', 'git clean -n', 'git clean -ndx', 'git clean -xdn', 'git clean -fdx --dry-run', 'git clean -x -d -n', 'git clean -fd -e x', 'git clean -fd -ex', 'git clean -fde x', 'git clean -fd -e "*.x"', 'git clean -fd --exclude x', 'git clean -fd --exclude=-x', 'git clean -fd -- -x', 'git submodule foreach git status', 'git submodule update --init']);
  // 더 큰 저장소의 하위 폴더에서도 같다
  const big = fs.mkdtempSync(path.join(os.tmpdir(), 'pgah-clean-'));
  t.after(() => fs.rmSync(big, { recursive: true, force: true }));
  const app = path.join(big, 'app');
  for (const folder of [path.join(big, '.git'), app]) fs.mkdirSync(folder);
  assert.deepEqual(['git clean -fdx', 'git clean -fd', 'git clean -fd ..'].map((command) => verdict(command, 'bash', app)), ['물음', '그냥 둠', '물음']);
});
