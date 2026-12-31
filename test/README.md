# 시험 안내

어떤 시험이 무엇을 보는지, 손으로 돌리는 시험은 언제 어떻게 돌리는지, 무엇이 윈도우 전용인지 적는다.

이름의 끝으로 가른다.

- `*.test.js`: `npm test` 가 저절로 돌린다. AI 의 토큰을 쓰지 않는다. `stop-check.test.js` 처럼 이름에 `check` 가 있어도 끝이 `.test.js` 면 여기에 든다.
- `*-check.js`: 손으로 돌린다. `npm test` 에 들지 않는다.
- 나머지: 시험을 돕는 파일이다.

시험을 더하거나 바꾸면 이 안내도 맞춘다. 손으로 돌리는 시험, 이름만으로 알기 어려운 시험, 운영체제에 따라 건너뛰는 시험이 그렇다.

## 돌리는 명령

| 명령 | 보는 것 |
| --- | --- |
| `npm test` | 전부 |
| `npm run test:flow` | 문제·배정·계획·검증·보고·기억·담당·현황의 규칙 |
| `npm run test:files` | 파일 자리, 바뀐 파일의 기록, 되돌리기, 작업 사본과 합치기 |
| `npm run test:ai` | AI 실행, 훅, 명령 판별, 한도, 금액, 멈춤, 헛돌기, 모델, 웹 연동 |
| `npm run test:screen` | 화면이 쓰는 값과 표시 |
| `npm run test:setup` | 설치, 업데이트, 포트, 트레이, 원격 접속, 리눅스, 저장소 깨끗함 |
| `npm run test:process` | 진짜 서버를 띄우는 `process-*` |
| `node --test test/이름.test.js` | 파일 하나 |

어느 파일이 어느 영역에 드는지는 `test/areas.js` 가 정한다.

- 진짜 서버를 띄우는 시험은 PC 가 바쁘면 서너 배 느려져 시간 제한에 걸릴 수 있다. 무더기로 실패하면 실패한 파일만 `node --test --test-concurrency=1 …` 로 다시 돌려 본다.
- `todo` 가 붙은 시험은 알고 있지만 아직 고치지 않은 문제다. 실패해도 전체는 통과한다. 고치면 `todo` 를 뗀다.
- `SEATS_SHOW=1` 을 주면 `process-keep`, `process-keep-trouble`, `process-seats-trouble` 이 자세한 기록을 찍는다.

## 손으로 돌리는 시험

모두 저장소의 맨 위 폴더에서 돌린다. `[ ]` 는 안 적어도 되는 인자다. '화면을 남길 폴더' 를 적으면 본 화면을 그림으로 남긴다.

### 진짜 AI 의 토큰을 쓰는 것

그 AI 의 CLI 가 깔려 있고 로그인되어 있어야 한다.

| 파일 | 무엇을 보나 | 언제 | 명령 |
| --- | --- | --- | --- |
| `cli-check.js` | 진짜 오너가 겹치지 않는 일 둘을 한 담당에게 함께 맡기고, 묻지 않고, 짧게 보고하는지. 길면 6분 기다린다 | 지시문이나 맡기기·보고의 규칙을 바꿨을 때 | `node test/cli-check.js [모델]`. 모델은 `claude-haiku`(기본)나 `gpt-6-luna` 등 |
| `copies-check.js` | 진짜 CLI 가 사본의 훅을 불러 커밋을 막는지. 가벼운 모델로 한 턴씩 | 훅을 부르는 방법이나 코드 사본을 고쳤을 때 | `node test/copies-check.js [claude \| codex]`. 안 적으면 둘 다 |
| `copies-check.js work` | Claude 와 Codex 가 저마다 제 작업 사본에서 고쳐 합치고, 겹친 줄도 푸는지. 둘 다 있어야 한다 | 작업 사본이나 합치기를 고쳤을 때 | `node test/copies-check.js work` |

### 토큰을 쓰지 않는 것

브라우저가 필요한 것은 윈도우의 기본 자리에 깔린 Edge(없으면 Chrome)를 창 없이 띄운다. AI 는 모두 흉내다. 아래 것은 모두 윈도우에서만 돈다.

| 파일 | 무엇을 보나 | 언제 | 명령 | 필요한 것 |
| --- | --- | --- | --- | --- |
| `screen-check.js` | 짧은 보고와 '자세히', 묻지 않는 계획과 새 담당의 알림, 위험한 계획 카드, AI 가 도는 중의 서버 재시작 | 작업 화면, 계획 카드, 재시작 단추를 고쳤을 때 | `node test/screen-check.js [화면을 남길 폴더]` | 브라우저, `npm run build`. 재시작 단추가 이 폴더의 `web/dist` 를 다시 빌드한다 |
| `spent-check.js` | 총 진행시간이 홈·목록·작업 화면·조직도에서 서버의 값과 같고, 도는 동안 늘다가 끝나면 멈추는지. 1분 반쯤 | 진행시간의 셈이나 표시를 고쳤을 때 | `node test/spent-check.js [화면을 남길 폴더]` | 브라우저, `npm run build` |
| `outage-screen-check.js` | 인터넷·AI 서비스·로그인·사용 한도로 멈췄을 때 까닭과 할 일이 화면에 맞게 보이는지 | 기다리는 까닭이나 한도 카드를 고쳤을 때 | `node test/outage-screen-check.js [화면을 남길 폴더]` | 브라우저, `npm run build` |
| `list-check.js` | 끝나는 중에 완료한 문제도 최근 작업 목록의 'AI가 일한 시간' 이 멈추는지. 1분 반쯤 | 왼쪽 목록이나 문제를 지켜보는 코드를 고쳤을 때 | `node test/list-check.js` | 브라우저. 화면은 임시 폴더에 빌드한다 |
| `progress-check.js` | 작업 단계(계획·작업·검증), 응답대기, 완료대기가 모든 화면에서 맞는지 | 단계 표시나 문제의 상태를 고쳤을 때 | `node test/progress-check.js [화면을 남길 폴더] [부분]`. 부분은 `흐름`, `기다림`, `바깥`, `상황` 이고 쉼표로 잇는다 | 브라우저. 화면은 임시 폴더에 빌드한다 |
| `restart-bar-check.js` | '재시작이 필요하다' 막대가 떠야 할 때만 뜨고, 누르면 빌드와 재시작이 되는지. 2분쯤 | 재시작 알림이나 '빌드 후 재시작' 을 고쳤을 때 | `node test/restart-bar-check.js [화면을 남길 폴더] [부분]`. 부분은 `재시작`, `닫기`, `실패`, `'켜진 직후'`, `'새 버전'` 가운데 하나 | 브라우저. 화면은 임시 폴더에 빌드한다 |
| `tray-check.js` | 진짜 트레이 아이콘을 띄워 켜기·끄기·재시작·닫기를 눌러 본다. 아이콘과 메뉴가 잠깐 보인다 | `scripts/tray.*` 를 고쳤을 때 | `node test/tray-check.js` | 윈도우 바탕 화면 |
| `stop-check.js` | AI 가 명령을 막 시작하는 순간에 멈춰도 그 명령이 남지 않는지 300번 재서 센다. 1분쯤 | 멈추기(`server/runner/processes.js`, `kill-tree.ps1`)를 고쳤을 때 | `node test/stop-check.js` | PowerShell, Git Bash. PC 가 한가할 때 돌린다 |
| `md-reader-check.js` | MD 리더의 제목 링크, 원본을 고친 뒤의 새로고침, 그림, 좁은 창과 휴대폰의 목차. 1분쯤 | MD 리더나 그림을 내주는 주소를 고쳤을 때 | `node test/md-reader-check.js [화면을 남길 폴더]` | 브라우저. 화면은 임시 폴더에 빌드한다 |
| `card-follow-check.js` | 답할 카드가 새로 생겼을 때 대화가 따라가거나 알리고, 읽던 자리와 쓰던 글의 초점은 그대로인지. 1분 반에서 3분 | 대화의 스크롤, 답할 카드, '답할 것이 있습니다' 알림을 고쳤을 때 | `node test/card-follow-check.js [화면을 남길 폴더]` | 브라우저. 화면은 임시 폴더에 빌드한다 |
| `card-answers-check.js` | 질문 카드의 '추천대로' 단추, 위험한 명령 카드의 쉬운 설명·원문·허용·거부. 임시 폴더 안의 것만 지우고, 보내는 곳은 없는 주소다 | 질문 카드나 명령 확인 카드를 고쳤을 때 | `node test/card-answers-check.js [화면을 남길 폴더]` | 브라우저. 화면은 임시 폴더에 빌드한다 |
| `changes-check.js` | 변경 보기의 묶기와 찾기, 차례대로 옮기기, 바뀐 까닭, 의견, 읽지 못했을 때를 넓은 화면과 휴대폰 너비에서. 1분 반쯤 | 변경 보기나 오른쪽 패널의 변경 파일을 고쳤을 때 | `node test/changes-check.js [화면을 남길 폴더]` | 브라우저, Git Bash. 화면은 임시 폴더에 빌드한다 |
| `model-picker-check.js` | 내 계정에서 못 쓸 수 있는 모델을 고르기 전에 알리고, 그래도 고를 수 있는지. 15초쯤 | 모델 목록이나 모델을 고르는 칸을 고쳤을 때 | `node test/model-picker-check.js [화면을 남길 폴더]` | 브라우저, `npm run build` |
| `wait-card-check.js` | 한도 카드와 실패 카드의 '지금 다시 해 보기' 와 '다른 모델로 이어 가기' 를 PC 와 휴대폰에서 함께. 1분에서 3분 | 한도·실패 카드, 다시 해 보기, 모델 바꾸기를 고쳤을 때 | `node test/wait-card-check.js [화면을 남길 폴더]` | 브라우저. 화면은 임시 폴더에 빌드한다 |

- 한 번에 하나씩 돌린다. 화면 빌드는 둘이 겹치면 `Found another Vite build process` 로 실패하고, PC 가 붐비면 시간을 재는 확인이 어긋난다.
- 끝에 '정리하지 못함' 이나 '남은 폴더' 가 나오면 브라우저가 늦게 꺼진 것이다. 결과와는 상관없고, 적힌 임시 폴더는 나중에 지워도 된다.
- 2026-12-31 에 고치지 않은 채 어긋난 것: 아래의 `usage-screen` 의 '좁은 창 최근: 넘침'. 고치면 이 줄을 지운다.

이름은 `*.test.js` 지만 폴더를 적으면 화면도 눌러 보는 것이 있다. `undo-lab.js` 도 바로 돌릴 수 있다. 모두 브라우저가 필요하고, 화면은 임시 폴더에 빌드하며, 토큰을 쓰지 않는다. `npm test` 에서는 브라우저 없이 글과 요청만 본다. 그 화면을 고쳤을 때 돌린다.

- `node test/undo-lab.js [화면을 남길 폴더]`: 되돌리기 확인 창. 막힌 까닭이 여럿일 때와 좁은 화면, '지워집니다' 표시가 맞는지 본다.
- `node test/copies-screen.test.js <화면을 남길 폴더>`: 설정의 작업 사본 칸을 넓은 창과 휴대폰 크기로 눌러 본다. `npm test` 에서는 글만 본다.
- `node test/backup-screen.test.js <화면을 남길 폴더>`: 설정의 백업 상자를 같은 방법으로 본다. 진짜 백업은 만들지 않는다.
- `node test/composer-fix.test.js <화면을 남길 폴더>`: 요청칸의 올리기 취소, 지운 의견 되돌리기, 새 문제로 잘못 보낸 것 옮기기.
- `node test/first-run.test.js <화면을 남길 폴더> ['넓은 창' | '좁은 창']`: 처음 켰을 때의 두 단계와 첫 요청 예시.
- `node test/guard-screen.test.js <화면을 남길 폴더>`: 화면의 한 부분이 오류를 내도 그 부분만 막히는지.
- `node test/list-home-screen.test.js <화면을 남길 폴더>`: 왼쪽 검색, 프로젝트 제거 전에 묻기, 홈의 보류와 접기.
- `node --test-force-exit test/memory-cards.test.js <화면을 남길 폴더>`: 기억 제안과 정리안 카드.
- `node --test-force-exit test/memory-agents-check.test.js <화면을 남길 폴더>`: 기억 카드와 '담당과 기억' 에서 누른 것이 진짜 서버의 담당 파일에 남는지. 2분에서 3분.
- `node --test-force-exit --test-name-pattern="넓은 창과 좁은 창" test/profiles-screen.test.js <화면을 남길 폴더>`: 설정의 '담당과 기억'.
- `node --test-force-exit test/rerun-screen.test.js <화면을 남길 폴더>`: 멈췄다는 알림 줄의 '다시 실행'.
- `node test/right-panel-screen.test.js <화면을 남길 폴더>`: 오른쪽 패널과 배정 창의 '다시 읽기' 와 '다시 시도'.
- `node test/settings-screen.test.js <화면을 남길 폴더>`: 설정의 기본·고급, 목차, 찾기, 단축키 바꾸기.
- `node test/talk-screen.test.js <화면을 남길 폴더>`: 대화의 날짜와 시각, 답변 복사, '직접 확인함'.
- `node test/undo-screen.test.js <화면을 남길 폴더>`: 되돌리기 전에 묻는 창. 진짜 파일은 되돌리지 않는다.
- `node test/usage-screen.test.js <화면을 남길 폴더>`: 사용량의 나누어 보기, 앞선 기간, 한도, 추정 금액.

## 이름만으로 알기 어려운 시험

뒤에 붙은 말의 뜻은 이렇다. `trouble` 은 일부러 어렵게 만든 상황, `recheck`·`again` 은 찾은 문제를 고친 뒤의 재확인, `check` 는 만든 쪽과 따로 한 확인, `cut` 은 도중에 끊긴 뒤, `late` 는 늦게 적힌 때, `lab` 은 실험 도구와 그것으로 하는 시험이다.

| 시험 | 무엇을 보나 | 짝 |
| --- | --- | --- |
| `orders-trouble` | 오너의 멈추기·고치기·다시 실행을 아무 순서로나 섞고 이상한 값을 줘도 버티는지 | `orders` |
| `orders-recheck` | 위에서 찾은 문제를 고친 뒤의 재확인. 통째로 멈춘 문제, 전해진 말, 앞 계획, 위험 명령 | `orders` |
| `process-orders-trouble`, `process-orders-recheck` | 위의 둘을 진짜 서버로 | `process-orders` |
| `process-orphans` | 다른 문제에서 시켜 멈춘 소식이 그 문제의 오너에게 한 번만 가는지 | `foreign-orders` |
| `foreign`, `foreign-orders` | 다른 문제의 배정을 찾고, 사용자가 시켰을 때만 멈추고 고치고 다시 실행하는지 | `orders` |
| `outage-trouble` | 인터넷·한도 등으로 기다리는 중에 서버를 끄거나 멈추거나 말을 걸어도 영영 서거나 두 번 돌지 않는지 | `outage` |
| `outage-again` | 이어 하기를 고친 뒤의 재확인. 혼자 거듭 멈춤, 시험 차례, 충전 시각 읽기 | `outage` |
| `process-outage-trouble` | 여러 문제가 함께 기다릴 때를 진짜 서버로 | `process-outage` |
| `keep`, `process-keep` | 옆 배정이 쥔 파일을 스크립트가 바꿨을 때 되돌려 놓는지. 앞은 판단, 뒤는 진짜 서버 | |
| `keep-trouble`, `process-keep-trouble` | 되돌려 놓기가 거꾸로 해를 끼치는 때. 엉뚱한 배정을 탓하거나 최신 수정을 옛것으로 바꾸는 경우 | `keep`, `process-keep` |
| `doc-keep`, `doc-seats` | 모두가 고치는 맨 위의 설명 문서(README, ARCHITECTURE)에서 남의 글이 사라지지 않고, 번갈아 고칠 수 있는지 | `keep`, `seats` |
| `seats-trouble`, `process-seats-trouble` | 파일 자리를 어지럽혔을 때. 아무 때나 멈춤, 서로 물림, 꺼진 허브, 바뀐 파일의 주인 | `seats`, `process-seats` |
| `seats-hook` | 파일 자리의 훅 쪽. 어떤 도구와 명령이 어느 파일의 자리를 묻는지 | `seats` |
| `copies-trouble` | 작업 사본을 원본에 합치다 꺼짐, 잠긴 파일, 사용자의 수정이 겹쳐도 내용이 사라지지 않는지 | `copies` |
| `split-trouble` | 새 말을 떼어 내고 덧붙이기를 이상한 글, 되풀이, 멈춤과 섞어 본다 | `split` |
| `split-snapshot` | 함께 돈 실행 셋이 한꺼번에 끝나도 바뀐 파일을 빠짐없이 적는지 | `split`, `snapshot` |
| `danger-trouble` | '이 문제에서는 계속 허용' 뒤에 다른 위험을 숨겨 지나가려는 명령을 잡는지. 명령은 실행하지 않는다 | `commands` |
| `hidden` | 내용을 숨기거나 다른 도구를 거친 위험한 명령을 묻는지 | `commands` |
| `hook-judge` | 훅이 명령마다 막는지, 묻는지, 그냥 두는지 | `hook` |
| `snapshot-again` | 꺼지며 남은 git 잠금과 깨진 색인이 있어도 바뀐 파일의 기록이 빠지지 않는지 | `snapshot` |
| `snapshot-cut` | 바뀐 파일을 모으는 도중에 끊긴 뒤 다시 견줘도 온전한지 | `snapshot` |
| `late-end` | 멈춘 직후 꺼져 끝난 시각이 실제보다 앞으로 적혔을 때, 그 틈의 파일이 남의 배정에 적히지 않는지 | `snapshot`, `spent` |
| `undo-lab.test` | 멈춘 뒤의 되돌리기. 부모 없이 남은 스크립트, 맡은 경로 밖의 파일, 되돌린 파일을 다시 고친 것 | `process-undo` |
| `undo-cut-check` | 되돌리기 거부와, 끊긴 뒤 다시 모으기를 따로 확인 | `process-undo`, `snapshot-cut` |
| `undo-busy` | 그 파일을 고칠 수 있는 프로세스가 모두 끝난 뒤에만 되돌리고, 끝나면 반드시 풀리는지 | `process-undo` |
| `sweeps` | 도는 턴 없이 멈춘 배정의 남은 스크립트를 끝내는 동안 허브가 꺼졌다 켜질 때 | `undo-lab.test` |
| `process-recheck` | 멈추기와 되돌리기를 고친 뒤의 재확인. 중계만 죽음, 막힌 PowerShell, 멈춘 직후 꺼짐 | `process-stop`, `process-undo` |
| `stop-check.test` | 여러 모양의 명령을 멈추거나 허브가 갑자기 꺼져도 남는 명령이 없는지 | `process-stop`, `process-tree` |
| `lost-run` | 중계가 멎고 PowerShell 도 못 쓸 때, 살아 있는 AI 를 '사라짐' 으로 보지 않고 끝내는지 | `process-stop` |
| `left-notice` | 멈추거나 끝난 뒤에도 남은 명령을 그 문제의 대화에 한 번만 알리는지 | `process-stop` |
| `stall-check` | '헛도는 것 같음' 이 정상 작업에는 안 뜨고 진짜 헛돌기에만 뜨는지 따로 확인 | `stall` |
| `usage-cost-check` | 사용 금액의 경계. 자정과 해 바뀜, 금액을 모르는 실행, 끝나지 않은 실행 | `usage` |
| `paid`, `spent` | 앞은 문제와 배정이 쓴 금액, 뒤는 AI 가 일한 시간 | `usage`, `process-spent` |
| `project-separation-check` | 여러 프로젝트의 담당·기억·배정이 섞이지 않고 저장소가 그대로인지 까다롭게 확인 | `project-agents`, `repo-clean` |
| `parallel-verify` | 다른 문제의 검증 여럿이 한 시험 파일에서 만날 때 | `parallel` |
| `rework` | 구현, 다른 담당의 검증, 재작업, 재확인을 차례로 맡길 때 허브가 막지 않는지 | `flow` |
| `after-report` | 보고한 턴에서 할 일이 더 생겼을 때 | `flow` |
| `after-restart`, `process-after-restart` | 허브를 재시작해야 이어 할 수 있는 일이 재시작 뒤 한 번만 시작하는지 | |
| `upgrade-records` | 앞 버전이 남긴 기록을 지금 코드로 읽는지 | `process-upgrade` |
| `busy-files`, `update-busy` | 다른 프로그램이 파일을 쥐고 있을 때. 앞은 평소의 저장과 되돌리기, 뒤는 업데이트 | `snapshot`, `process-update` |
| `update-lab-stuck` | 업데이트 시험 도구(`update-lab.js`)가 멈춘 명령을 그 이름과 그때까지의 출력을 대며 실패시키는지 | `process-update` |
| `process-pull` | `git pull` 로 새 코드를 받은 PC 가 `start.bat` 만으로 준비하고 켜지는지 | `process-update` |
| `first-version`, `model-version` | 화면의 Claude 모델 이름에 실제로 도는 버전이 붙는지. 앞은 처음 설치 화면이다 | `claude-version` |
| `consent` | 무엇을 사용자에게 묻고 무엇을 묻지 않는지 | `flow` |
| `trains` | 홈의 순환선에 보낼 배정 자료 | `overview` |
| `stay-after-answer` | 답하거나 완료한 뒤 보던 문제에 머무는지 | `screen` |
| `memory-agents-check.test` | 기억 카드와 설정의 '담당과 기억' 에서 한 일이 진짜 서버의 담당 파일에 글자 그대로 남는지 처음부터 끝까지 | `memory-cards`, `profiles-screen` |
| `memory-choose` | 제안받은 기억을 고르거나 고쳐서 기억하기, 정리안을 묶음마다 고르기 | `memory` |
| `card-follow`, `card-answers` | 카드의 판단만. 앞은 새 카드로 따라갈지, 뒤는 추천 단추가 채우는 답과 위험한 명령의 쉬운 설명 | 같은 이름의 `-check.js` |
| `cause-codes` | 멈춘 까닭을 글보다 CLI 의 오류 종류와 번호로 먼저 가리는지 | `outage` |
| `change-reason` | 바뀐 파일마다 그것을 고친 배정의 보고 요약이 붙는지 | `changes-screen` |
| `codex-stdin` | Codex 가 이미 연 셸에 글을 넣어 명령 검사를 피하지 못하는지. 진짜 Codex 를 가짜 모델에 붙여 토큰을 쓰지 않는다 | `hook` |
| `unknown-tool` | Claude 가 허브가 모르는 도구를 쓰면 막히는지 | `hook` |
| `precheck` | 설치된 Claude·Codex 의 버전이 바뀌면 한 번 점검하고, 문제가 있으면 그 AI 의 일만 세우는지 | `adapters` |
| `commands-guard` | 꼭 물어야 할 명령(gh 쓰기, 패키지 배포, node 한꺼번에 끄기, git clean)은 묻고 평소 명령은 묻지 않는지 | `commands` |
| `draft-windows` | 창 둘에서 쓰던 글이 서로 지워지거나 두 번 가지 않는지 | `composer-fix` |
| `composer-fix` | 요청칸에서 잘못한 것 바로잡기. 올리기 취소, 지운 의견 되돌리기, 잘못 보낸 것 옮기기 | |
| `evidence-fresh` | 통과한 뒤에 파일을 또 고친 확인을 인정하지 않는지 | `verify` |
| `confirm-unverified` | 결과의 미확인을 사용자가 '직접 확인함' 으로 닫는 것 | `talk-screen` |
| `foreign-rerun`, `foreign-rerun-text`, `rerun-screen` | 다른 문제에서 멈춘 배정을 사용자가 알림 줄에서 다시 실행하기. 차례로 규칙, 오너가 받는 글, 화면 | `foreign-orders` |
| `guard-screen` | 화면의 한 부분이 오류를 내도 그 부분만 막히는지 | `screen` |
| `overview-speed` | 문제가 많아도 오너가 읽는 짧은 현황이 허브를 멈칫하게 하지 않는지 잰다 | `overview` |
| `partial-reason` | '일부만 끝냄'·'막힘' 보고에 까닭의 갈래를 꼭 고르는지 | `after-restart` |
| `plan-risk` | 위험 칸이 빈 계획에서 위험해 보이는 일을 한 번만 되묻는지 | `flow` |
| `read-only-leads` | 읽기만 하는 조사는 계획 없이 여러 담당에게 맡길 수 있는지 | `flow` |
| `rules-retract` | 규칙 거두기, 사용자의 답, 그대로 둔 지적이 카드와 검증에 맞게 남는지 | `flow` |
| `small-fix`, `small-fix-view` | 작은 수정만 자동 검증을 건너뛰는지, 그것이 화면에 다르게 보이는지 | `process-verify` |
| `stall-wide` | 글자만 바꿔 되풀이하는 것과 멈춘 명령은 알리고, 나아가는 일은 알리지 않는지 | `stall` |
| `steer`, `steer-screen` | 헛도는 배정에 사용자가 방향을 적어 보내기. 뒤는 그 카드 | `stall` |
| `switch-model` | 기다리거나 실패한 배정을 다른 모델로 이어 가기 | `wait-card-check.js` |
| `wait-now` | 한도가 차서 기다리는 일을 '지금 다시 해 보기' | `wait-card-check.js` |
| `trains-motion` | 홈 순환선의 묶기, 자리, 움직임을 계산만 | `trains` |
| `undo-keep` | 고른 일만 되돌리고 남이 고친 것은 남기는지, 떼어 낼 수 없으면 아무것도 바꾸지 않는지 | `process-undo`, `undo-screen` |

## 시험을 돕는 파일

| 파일 | 무엇인가 |
| --- | --- |
| `areas.js` | 시험 파일을 영역으로 나눈다. `npm run test:…` 이 쓴다 |
| `helpers.js` | 메모리 안에서 도는 허브. AI 의 턴을 흉내 내 규칙만 빠르게 본다 |
| `lab.js` | 진짜 서버를 임시 폴더와 빈 포트로 띄우고, 끝나면 띄운 것을 모두 끈다. `until`(될 때까지 기다리기)도 여기 있다 |
| `fake-cli.js` | AI CLI 흉내. 대본의 함수를 턴마다 부른다. 훅과 도구 다리는 진짜다 |
| `scripts.js` | 여러 대본이 함께 쓰는 오너의 대본 |
| `copy.js` | 허브를 임시 폴더에 베낀다. 코드를 일부러 깨뜨리는 시험이 쓴다. 화면 빌드는 대역이다 |
| `port.js` | 빈 포트 고르기와, 그 포트에서 답하는 것이 제 서버인지 가리기 |
| `browser.js` | 브라우저를 창 없이 띄워 누르고 읽는다 |
| `undo-lab.js` | `undo-lab.test.js` 가 쓰는 되돌리기 실험 도구. 바로 돌리면 확인 창을 본다 |
| `update-lab.js` | 임시 저장소를 만들고 `setup.bat`·`start.bat` 으로 설치하고 켜는 도구. 리눅스에서는 같은 일을 `sh` 로 한다. `npm` 만 대역이다 |

## 운영체제에 따라 건너뛰는 시험

**진짜 리눅스에서 모두 돌려 본 적은 아직 없다.** 아래는 코드에 적힌 것과, 코드를 읽거나 윈도우에서 리눅스인 척 돌려 본 결과다.

### 윈도우 전용: 리눅스에서는 건너뛴다

| 시험 | 건너뛰는 것 | 까닭 |
| --- | --- | --- |
| `adapters` | PC 를 끌 때의 종료 코드. `Codex` 는 운영체제와 상관없이 Codex 가 npm 으로 깔려 있지 않으면 건너뛴다 | 윈도우의 종료 코드다. 리눅스의 것은 `linux` 가 본다 |
| `claude-version` | winget 으로 설치했을 때의 올리는 명령 | winget 은 윈도우에만 있다 |
| `commands`, `hidden`, `danger-trouble` | `\` 나 드라이브 문자로 적은 경로, `cmd`·PowerShell·레지스트리 명령. 공통 명령은 리눅스에서도 본다 | 리눅스에서 `\` 는 경로가 아니라 다음 글자를 그대로 쓰라는 표시다 |
| `files` | 드라이브 고르기, `\` 로 적은 md 경로 | 드라이브와 `\` 경로는 윈도우에만 있다 |
| `hook` | Codex 의 PowerShell 명령 감싸기, `\` 로 적은 기기 등록 명령 | 리눅스의 Codex 는 bash 를 쓴다. 그것은 `linux` 가 본다 |
| `hook-judge` | 이름 끝의 점과 빈칸, `:` 뒤, 대소문자를 다르게 읽는 이름 | 윈도우만 그렇게 읽는다 |
| `left-notice` | 살필 길이 없을 때의 알림 | 리눅스에는 살필 길이 막히는 일이 없다 |
| `lost-run` | 느리게 실패하는 PowerShell | PowerShell 이야기다 |
| `process-pull` | 설치하는 도중에 꺼짐 | 윈도우에서는 `start.bat` 이 꺼지면 `npm` 도 함께 끝나지만, 리눅스에서는 자식이 따로 산다 |
| `process-recheck` | 중계만 죽은 뒤 남은 명령 | 리눅스에서는 CLI 가 중계와 함께 끝나지 않아 이렇게 남지 않는다 |
| `process-recheck` | PowerShell 을 못 쓰거나 답하지 않을 때의 멈추기 둘 | 멈출 때 PowerShell 을 쓰는 것은 윈도우뿐이다 |
| `project-separation-check` | 다른 프로그램이 담당 파일을 진짜로 잠근 때 | 윈도우의 파일 잠금이다 |
| `projects` | 이 PC 를 가리키는 네트워크 경로 | 윈도우에만 있는 경로 꼴이다. 윈도우에서도 관리 공유를 열 수 없는 PC 에서는 건너뛴다 |
| `snapshot-again` | 끊긴 git 이 아직 쥔 잠금 | 리눅스에서는 쥐고 있어도 지워진다 |
| `stall-check` | 재는 도구가 없거나 답하지 않을 때 | PowerShell 로 재는 것은 윈도우뿐이다 |
| `stop-check.test` | 명령의 모양마다 멈추기, 진짜 서버로 멈추기 | 윈도우에서 남는 명령을 본다 |
| `tray` | 스크립트를 PowerShell 5.1 이 읽는지 | 트레이는 윈도우에만 있다 |
| `undo-lab.test` | 둘을 뺀 나머지 전부 | 윈도우의 Git Bash 가 남기는 스크립트를 본다 |
| `update-busy` | 전부 | 읽히고 있는 파일을 바꿀 수 없는 것은 윈도우뿐이다 |
| `workcopy` | 다른 프로그램이 잠근 파일 | 윈도우에서만 생기는 일이다 |

`seats-hook` 은 시험을 건너뛰지 않고, 그 안의 PowerShell 부분만 리눅스에서 보지 않는다.

`setup.bat`·`start.bat`·`stop.bat` 으로 도는 `process-update`, `process-update-stop`, `process-pull`, `repo-clean`, `project-separation-check` 는 리눅스에서도 건너뛰지 않는다. bat 이 하는 일을 `update-lab.js` 가 `sh` 로 대신한다. bat 파일 자체와 `scripts/linux/*.sh` 는 보지 않는다.

### 리눅스 전용: 윈도우에서는 건너뛴다

| 시험 | 건너뛰는 것 | 까닭 |
| --- | --- | --- |
| `linux` | 진짜 프로세스로 떨어져 나간 손자까지 끝내기 | 리눅스의 프로세스 표(`/proc`)를 본다 |

`linux.test.js` 의 나머지는 윈도우에서도 리눅스인 척하고 돈다. 진짜 리눅스에서는 이것부터 돌린다: `node --test test/linux.test.js test/process-tree.test.js test/process-stop.test.js`

### 깔린 것과 권한에 따라 건너뛴다

- `codex-stdin`: Codex 가 없거나 옛 버전이면 셋을 건너뛴다. GitHub 의 시험 PC 에는 Codex 가 없다.
- `md-image`: 파일 링크를 만들 권한이 없는 윈도우에서는 '이름만 그림인 링크' 하나를 건너뛴다. 리눅스에서는 돈다.

### 옛 커밋이 없으면 건너뛴다

앞 버전의 코드를 git 기록에서 꺼내 쓴다. 최근 기록만 받은 저장소(`git clone --depth 1`, GitHub 의 기본 체크아웃)에는 그 커밋이 없다. 모든 기록을 받으면(`git fetch --unshallow`) 돈다.

- `process-upgrade`: 전부
- `project-separation-check`: 앞 버전이 쓰다 만 기록 파일, 앞 버전을 쓰던 PC 가 새 코드를 받는 것

### 리눅스에서 실패할 것으로 보이는데 아직 건너뛰지 않는 시험

앞서 찾은 것은 모두 고치거나 위의 표로 옮겼다. 새로 찾으면 시험 이름, 어느 것, 까닭을 여기에 적고, 고치거나 건너뛰게 하면 뺀다.

`busy-files` 와 `copies-trouble` 은 읽기 전용 파일로 막힌 때를 만든다. root 는 읽기 전용 파일도 고칠 수 있으므로 리눅스에서는 일반 계정으로 돌린다.
