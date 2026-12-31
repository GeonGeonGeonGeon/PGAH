// 카드의 판단: 추천 단추가 채우는 답과, 위험한 명령의 쉬운 풀이. 명령은 판별만 하고 하나도 실행하지 않는다.
import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { LEAVE } from '../server/shared/answers.js';
import { risks } from '../server/shared/commands.js';
import { asRoot, changesLinux } from '../server/shared/linux.js';
import { answerOf, dangerWords, fillAnswers } from '../web/src/cardWords.js';

const questions = [{ id: 1, options: ['가', '나'] }, { id: 2, options: ['다', '라'] }, { id: 3, options: ['마', '바'] }, { id: 4, options: [] }];
const fill = (picks) => fillAnswers(questions, picks).map((item) => item.answer);

test('추천 단추: 고른 답과 직접 쓴 답은 지키고 빈 질문만 추천으로 채운다', () => {
  assert.deepEqual(fillAnswers(questions, {}), [{ id: 1, answer: '가' }, { id: 2, answer: '다' }, { id: 3, answer: '마' }, { id: 4, answer: LEAVE }], '아무것도 고르지 않았으면 모두 추천대로');
  assert.deepEqual(fill({ 1: ['pick', '나'] }), ['나', '다', '마', LEAVE]);
  assert.deepEqual(fill({ 1: ['pick', '나'], 2: ['write', '  내 생각은 이것  '], 4: ['write', '선택지 없이 씀'] }), ['나', '내 생각은 이것', '마', '선택지 없이 씀']);
  assert.deepEqual(fill({ 1: ['pick', LEAVE] })[0], LEAVE, "'알아서 판단' 도 고른 답이다");
});

test('직접 쓰기를 눌렀지만 글이 비었으면 아직 답이 아니라 추천으로 채운다', () => {
  for (const empty of [['write', ''], ['write', '  \n '], undefined]) {
    assert.equal(answerOf(empty), '');
    assert.deepEqual(fill({ 1: empty, 4: empty }), ['가', '다', '마', LEAVE]);
  }
});

const only = (reason) => { const { known, unknown } = dangerWords(reason); assert.deepEqual(unknown, [], reason); assert.equal(known.length, 1, reason); return known[0]; };

test('위험 종류마다 무슨 일이 생기는지와 되돌릴 수 있는지를 말한다', () => {
  for (const [reason, what, undo] of [
    ['rm (프로젝트 밖을 지움)', /프로젝트 폴더 밖.*지웁니다/, /살릴 수 없습니다/],
    ['rm (git 기록까지 지움)', /작업 기록.*지웁니다/, /살릴 수 없습니다/],
    ['rm (지울 위치를 미리 알 수 없음)', /미리 알 수 없습니다/, /살릴 수 없습니다/],
    ['레지스트리·인증서 지우기', /지웁니다/, /되살릴 수 없습니다/],
    ['git stash drop (치워 둔 변경을 아주 지움)', /아주 지웁니다/, /되살리지 못할/],
    ['git gc (기록을 정리함)', /작업 기록/, /되살리지 못할/],
    ['git 전역 설정 바꾸기', /모든 프로젝트/, /직접 되돌릴/],
    ['외부로 보내는 요청', /인터넷 주소로 자료를 보냅니다/, /거두어들일 수 없습니다/],
    ['ssh (외부로 연결)', /다른 컴퓨터에 연결/, /거두어들일 수 없습니다/],
    ['send-mailmessage (외부로 연결)', /메일을 보냅니다/, /거두어들일 수 없습니다/],
    ['rsync (외부로 보냄)', /밖으로 나갈 수/, /거두어들일 수 없습니다/],
    ['npm 배포 (외부로 올림)', /누구나 받을 수 있는/, /거둘 수 없고/],
    ['gh-pages (외부로 올림)', /인터넷에 올려/, /거둘 수 없습니다/],
    ['tools/deploy.sh (이름으로 보아 외부로 올림)', /같습니다.*확실하지 않습니다/, /거두어들일 수 없습니다/],
    ['gh (GitHub 에 쓰기)', /GitHub/, /되돌릴 수 없습니다/],
    ['aws (외부 서비스 조작)', /서비스.*지울 수 있습니다/, /되돌릴 수 없습니다/],
    ['kubectl (외부 서비스를 바꿈)', /서비스.*지울 수 있습니다/, /되돌릴 수 없습니다/],
    ['npm 전역 설치', /컴퓨터 전체/, /직접 지우거나/],
    ['taskkill (다른 프로그램 끝내기)', /프로그램을 끝냅니다/, /저장하지 않은/],
    ['sudo rm (관리자 권한으로 실행)', /관리자/, /알 수 없습니다/],
    ['chmod (프로젝트 밖의 권한을 바꿈)', /누가 보고 고칠/, /직접 되돌릴/],
    ['레지스트리 변경', /레지스트리/, /직접 되돌릴/],
    ['사용자 환경변수 바꾸기', /환경변수/, /직접 되돌릴/],
    ['sc (서비스 변경)', /서비스/, /직접 되돌릴/],
    ['디스크 포맷', /모두 잃습니다/, /되돌릴 수 없습니다/],
    ['디스크 덮어쓰기', /모두 잃습니다/, /되돌릴 수 없습니다/],
  ]) { const said = only(reason); assert.match(said.what, what, reason); assert.match(said.undo, undo, reason); }
});

test('컴퓨터 설정을 바꾸는 명령은 프로그램마다 나눠 말하고, 처음 보는 프로그램이면 넓게 말한다', () => {
  const system = (name, linux) => only(`${name} (${linux ? '서버' : '시스템'} 설정·프로그램 변경)`).what;
  assert.match(system('winget'), /설치하거나 지우거나/);
  assert.match(system('apt-get', true), /설치하거나 지우거나/);
  assert.match(system('shutdown'), /끄거나 다시 시작/);
  assert.match(system('diskpart'), /디스크.*모두 잃을/);
  assert.match(system('lvremove', true), /디스크.*모두 잃을/);
  assert.match(system('vssadmin'), /백업/);
  assert.match(system('clear-recyclebin'), /휴지통/);
  assert.match(system('wsl'), /모두 지웁니다/);
  assert.match(system('netsh'), /방화벽/);
  assert.match(system('new-netfirewallrule'), /방화벽/);
  assert.match(system('schtasks'), /저절로 도는/);
  assert.match(system('systemctl', true), /서비스/);
  assert.match(system('userdel', true), /계정/);
  assert.match(system('처음-보는-것'), /컴퓨터 자체의 설정이나 프로그램/);
});

test('까닭이 여럿이면 모두 말하고, 같은 말은 한 번만 한다', () => {
  const { known, unknown } = dangerWords('rm (프로젝트 밖을 지움) · 외부로 보내는 요청 · del (프로젝트 밖을 지움) · 새로 생긴 까닭');
  assert.equal(known.length, 2);
  assert.match(known[0].what, /밖에 있는 파일/); assert.match(known[1].what, /자료를 보냅니다/);
  assert.deepEqual(unknown, ['새로 생긴 까닭'], '아는 것과 섞여도 모르는 것이 묻히지 않는다');
  const bigger = dangerWords('git reset --hard (작업 중인 변경을 버림) · 프로젝트 밖까지 바뀜');
  assert.equal(bigger.known.length, 2); assert.match(bigger.known[1].what, /프로젝트 폴더 밖/);
});

test('모르는 까닭은 짐작하지 않고 서버의 글을 그대로 돌려준다. 까닭이 없는 카드도 열린다', () => {
  for (const reason of ['설치합니다.', 'rm (전에 없던 말)', 'constructor', 'x (constructor)', '(프로젝트 밖을 지움', '전역 설치']) assert.deepEqual(dangerWords(reason), { known: [], unknown: [reason] });
  for (const none of [undefined, null, '', ' · ']) assert.deepEqual(dangerWords(none), { known: [], unknown: [] });
});

test('앞 버전이 묻던 까닭도 풀이한다', () => {
  for (const reason of ['docker push (외부로 올림)', 'rm (폴더를 통째로 지움)', 'find -delete (찾은 파일을 모두 지움)', 'git clean (추적하지 않는 파일을 지움)', 'git stash (작업 중인 변경을 치움)', 'git restore (파일 변경을 버림)',
    'git checkout (파일 변경을 버리거나 브랜치를 옮김)', 'git switch (브랜치를 옮김)', 'git worktree remove (작업 폴더를 지움)', '내용을 볼 수 없게 부호화한 명령', '내용을 미리 볼 수 없는 명령을 실행']) only(reason);
});

// 서버의 까닭 글이 바뀌어 화면이 못 알아보게 되면 여기서 드러난다
test('서버가 지금 만드는 까닭을 화면이 알아본다', () => {
  const root = path.resolve('/pgah-none/proj');
  for (const command of ['rm -rf ../out', 'rm -rf .git', 'curl -d a=1 https://example.invalid', 'ssh a@example.invalid ls', 'scp a.txt a@example.invalid:/x', 'npm publish', 'npm install -g x', 'terraform destroy', 'npx gh-pages -d dist',
    'aws s3 rm s3://x', 'npm run deploy', 'git config --global user.name x', 'git gc', 'git stash drop', 'setx A b', 'winget install x', 'shutdown /s', 'sc delete x', 'reg add HKCU\\x', 'clear-recyclebin', 'format-volume -DriveLetter D', 'net stop x']) {
    const reason = [...new Set(risks(command, root).map((item) => item.reason))].join(' · ');
    assert.ok(reason, `${command} 는 묻는 명령이다`);
    const { known, unknown } = dangerWords(reason);
    assert.ok(known.length && !unknown.length, `${command}: ${reason}`);
  }
  for (const reason of [changesLinux('apt', ['install', 'x']), changesLinux('reboot', []), asRoot('rm', ['x'], ['sudo', 'rm', 'x']), asRoot('', [], ['sudo'])]) only(reason);
});
