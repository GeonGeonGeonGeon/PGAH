// 위험 칸이 빈 계획에서 위험해 보이는 일을 찾아 AI 에게 한 번만 되묻기. 토큰을 쓰지 않는다.
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeHub, job, risk } from './helpers.js';
import { foundRisks } from '../server/core/plan-risk.js';
import { decide, pendingOf } from '../server/core/approvals.js';
import { sendMessage } from '../server/core/control.js';
import { issueView } from '../server/core/view.js';

const ERASE = '오래된 기록을 지웁니다';
const REASON = '사용자가 이미 내려받은 사본이 있어 잃는 것이 없습니다';
const ASK = /아직 시작하지 않았습니다/;
const plan = (text, extra = {}, assignments = [job('화면', ['web'])]) => ({ level: 'L2', reason: '큼', text, assignments, ...extra });

function start() {
  const h = makeHub();
  for (const name of ['화면', '서버']) h.agent(name);
  const { id, root } = h.issue();
  h.card(root, 'L2');
  return { h, id, root };
}
const kinds = (text, extra = {}) => [...new Set(foundRisks({ text, assignments: [job('화면', ['web'], extra)] }).map((item) => item.kind))].join();
const lines = (text) => text.trim().split('\n').map((line) => line.trim());

test('자료 구조 바꾸기, 자료 지우기, 기능 없애기, 안 될 수 있다는 말을 찾는다', () => {
  const list = {
    structure: `DB 표에 칸을 더합니다
      users 테이블에 email 컬럼을 추가합니다
      runs 표에 멈춘 까닭 칸을 더한다
      DB 스키마 변경
      저장 형식을 JSON 에서 SQLite 로 바꿉니다
      DB 를 다른 폴더로 옮깁니다
      저장된 자료를 새 형식으로 옮깁니다
      기존 데이터를 새 구조로 변환하고 화면을 고칩니다
      마이그레이션을 추가합니다
      스키마를 바꾸고 화면은 바꾸지 않습니다
      1. 자료 구조를 바꿉니다. (서버)
      저장 구조가 바뀐다
      데이터베이스 이전
      주문 테이블을 둘로 나눕니다
      회원 테이블에서 전화번호 칸을 뺍니다
      seats 표의 lost_json 칸을 없앤다
      주문 내역의 저장 위치를 서버로 옮깁니다
      데이터베이스 스키마를 v5 로 올린다
      ALTER TABLE users
      drop the old column`,
    erase: `오래된 기록을 지웁니다
      30일 지난 기록을 저절로 지우는 기능을 더합니다
      기록을 30일이 지나면 지운다
      데이터 삭제
      사용자 계정을 모두 초기화합니다
      화면을 고치고 저장된 기록을 지웁니다
      임시 파일과 저장된 기록을 지웁니다
      **기록**을 모두 지우고 다시 만듭니다
      기존 설정을 지우고 새로 만듭니다
      delete all user data`,
    remove: `쓰던 통계 화면을 없앱니다
      통계 탭이 사라진다
      내보내기 기능 제거
      내보내기 단추를 메뉴에서 뺍니다
      옛 주소 지원을 끊습니다`,
    breaks: `저장이 잠깐 안 될 수 있습니다
      옛 파일은 쓸 수 없게 됩니다
      옛 형식의 파일은 더는 읽지 않습니다`,
  };
  for (const [kind, texts] of Object.entries(list)) for (const text of lines(texts)) {
    assert.equal(kinds(text), kind, text);
    assert.equal(kinds('고칩니다', { goal: text }), kind, `목표: ${text}`);
    assert.equal(kinds('고칩니다', { context: text }), kind, `설명: ${text}`);
  }
});

test('부정문, 임시·시험 자료, 삭제 단추, 도구 사용, 증상 설명은 찾지 않는다', () => {
  for (const text of lines(`DB 표를 바꾸지 않습니다
    자료 구조는 바꾸지 않고 화면만 고칩니다
    기록을 지우지 않는다
    저장된 자료는 지워지지 않습니다
    자료가 사라지지 않게 합니다
    기록을 안 지웁니다
    절대 데이터를 지우면 안 됩니다
    스키마 변경 없이 고칩니다
    스키마 변경, 자료 삭제 없이 고칩니다
    DB 변경은 없습니다
    하지 않는 것: DB 스키마 변경
    never drop the table
    임시 파일을 지웁니다
    시험 자료를 지우고 끝냅니다
    시험이 만든 기록을 지웁니다
    캐시를 비웁니다
    화면의 삭제 단추를 더합니다
    삭제 단추의 색을 바꿉니다
    기록을 지우는 단추를 고칩니다
    기록 삭제 버튼을 오른쪽으로 옮깁니다
    단추를 누르면 고른 기록을 지웁니다
    기록을 지우기 전에 한 번 더 묻습니다
    기록을 지울 수 있게 합니다
    데이터 삭제 기능을 고칩니다
    기록을 지우는 명령을 막습니다
    저장된 글이 사라지는 문제를 고칩니다
    새로 고치면 기록이 사라집니다
    지금은 기록이 사라집니다
    화면 깜빡임을 없앱니다
    버튼 오류를 없앱니다
    버튼을 눌러도 화면이 사라지지 않습니다
    저장 단추를 고칩니다
    표의 너비를 바꿉니다
    목록 테이블의 컬럼 너비를 바꿉니다
    화면의 표에 칸을 더합니다
    도구 입력 스키마에 칸을 더합니다
    README 표를 고칩니다
    DB 를 읽어 화면에 보입니다
    DB 에서 읽은 값을 화면에 보이게 바꿉니다
    스키마를 보고 화면을 바꿉니다
    쓰지 않는 함수를 지웁니다
    시험과 명령을 여러 번 돌리고 파일 40개를 고칩니다
    node 명령으로 확인합니다
    자료를 지워도 되는지 조사합니다
    설정을 빼고 나머지 화면을 고칩니다
    기능을 끄고 켜는 설정을 더합니다
    기록 화면을 고칩니다
    기록에 남은 시각을 고칩니다
    저장 형식은 그대로 두고 읽는 속도만 높입니다
    데이터를 불러오는 중복 호출을 없앱니다
    알림 창을 없애고 한 줄로 보입니다
    새 화면을 만들고 메뉴에 더합니다
    대화 기록을 위로 옮깁니다
    허브가 하루 한 번 DB 와 담당 파일을 저절로 백업하고, 명령 하나로 둘을 함께 복구할 수 있다
    자료 구조를 바꾸거나 지우는 계획인데 AI 가 위험을 적지 않았으면 한 번 되묻습니다
    고른 일의 변경만 빼고 남의 변경은 남기며, 떼어 낼 수 없으면 아무것도 바꾸지 않는다`)) assert.equal(kinds(text), '', text);
});

test('경로는 저장 구조를 정하는 파일일 때만 찾고, 파일이 많거나 읽기 전용이면 찾지 않는다', () => {
  for (const file of ['migrations', 'server/migrations/003.js', 'db/init.sql', 'prisma/schema.prisma', 'server/store/schema.js']) assert.equal(kinds('고칩니다', { paths: [file] }), 'structure', file);
  for (const file of ['server/mcp/schemas.js', 'server/store', 'test/migrations/a.js', 'src/schema.js']) assert.equal(kinds('고칩니다', { paths: [file] }), '', file);
  assert.equal(kinds('고칩니다', { paths: Array.from({ length: 60 }, (_, index) => `src/${index}.js`) }), '');
  const look = job('조사', [], { readOnly: true, goal: ERASE });
  assert.deepEqual(foundRisks({ text: ERASE, assignments: [look] }), []);
  assert.deepEqual(foundRisks({ text: '고칩니다', assignments: [look, job('화면', ['web'])] }), [], '읽기 전용 배정의 목표는 보지 않는다');
});

test('되물을 때는 아무것도 바뀌지 않고, 무엇 때문인지와 답하는 방법을 알려 준다', () => {
  const { h, id, root } = start();
  h.ok(root, 'propose_plan', plan('앞 계획', { risk }));
  const look = () => [h.store.all('SELECT * FROM approvals'), h.store.all('SELECT * FROM assignments'), h.store.all('SELECT * FROM messages'), h.store.get('issues', id)];
  const before = look();
  const said = h.refused(root, 'propose_plan', plan(ERASE), ASK);
  assert.match(said, /저장된 자료를 지우는 일: "오래된 기록을 지웁니다"[\s\S]*risk 에[\s\S]*noRisk 에/);
  assert.deepEqual(look(), before, '앞의 카드도 그대로 승인을 기다린다');
  assert.deepEqual(pendingOf(h.hub, root).map((card) => card.body.risk), [risk]);
});

test('까닭을 적어 다시 올리면 묻지 않고 시작하고, 까닭이 계획에 남는다', () => {
  const { h, id, root } = start();
  h.refused(root, 'propose_plan', plan(ERASE), ASK);
  assert.match(h.ok(root, 'propose_plan', plan(ERASE, { noRisk: REASON })), /바로 시작했습니다/);
  assert.equal(h.status(h.child(root, '화면')), 'running');
  assert.equal(pendingOf(h.hub, root).length, 0);
  const saved = h.store.one("SELECT * FROM approvals WHERE kind = 'plan'");
  assert.deepEqual([saved.status, saved.body.risk, saved.body.noRisk, saved.body.found], ['auto', null, REASON, [{ kind: 'erase', quote: ERASE }]]);
  assert.ok(issueView(h.hub, id).messages.some((message) => message.sender === 'system' && message.text.includes(`위험 없음: ${REASON}`)));
});

test('되묻기 전에 까닭을 미리 적었어도 찾은 것을 보이며 한 번 되묻고, 그 뒤의 까닭은 받는다', () => {
  const early = plan(ERASE, { noRisk: REASON });
  const { h, root } = start();
  assert.match(h.refused(root, 'propose_plan', early, ASK), /오래된 기록을 지웁니다"\nnoRisk 에 미리 적은 까닭은[\s\S]*찾은 것을 보고도 그럴 일이 없으면 noRisk 에/);
  assert.deepEqual([h.child(root, '화면'), h.store.all('SELECT * FROM approvals')], [undefined, []]);
  assert.match(h.ok(root, 'propose_plan', early), /바로 시작했습니다/, '같은 까닭이라도 찾은 것을 본 뒤면 받는다');
  assert.equal(h.status(h.child(root, '화면')), 'running');
  assert.equal(h.store.one('SELECT * FROM approvals').body.noRisk, REASON);
  h.refused(root, 'propose_plan', plan('DB 표에 칸을 더합니다', { noRisk: REASON }), ASK);
  h.refused(root, 'propose_plan', early, ASK);

  const silent = start();
  assert.doesNotMatch(silent.h.refused(silent.root, 'propose_plan', plan(ERASE), ASK), /미리 적은/);
  const empty = start();
  empty.h.refused(empty.root, 'propose_plan', early, ASK);
  assert.match(empty.h.ok(empty.root, 'propose_plan', plan(ERASE)), /사용자에게 물었습니다/, '되물은 뒤 둘 다 비우면 사용자에게 묻는다');

  const direct = start();
  assert.match(direct.h.ok(direct.root, 'propose_plan', plan(ERASE, { risk, noRisk: REASON })), /사용자에게 물었습니다/, '위험을 적었으면 되묻지 않는다');
  const safe = start();
  assert.match(safe.h.ok(safe.root, 'propose_plan', plan('화면을 고칩니다', { noRisk: REASON })), /바로 시작했습니다/, '위험이 보이지 않으면 되묻지 않는다');
});

test('위험을 적어 다시 올리면 지금처럼 승인을 받는다', () => {
  const { h, id, root } = start();
  h.refused(root, 'propose_plan', plan(ERASE), ASK);
  assert.match(h.ok(root, 'propose_plan', plan(ERASE, { risk, noRisk: REASON })), /사용자에게 물었습니다/, '둘 다 적었으면 위험을 따른다');
  h.end(root);
  assert.equal(h.child(root, '화면'), undefined);
  const [card] = issueView(h.hub, id).approvals;
  assert.equal(card.body.risk, risk);
  decide(h.hub, card.id, { approve: true });
  assert.equal(h.status(h.child(root, '화면')), 'running');
});

test('답 없이 같은 계획을 또 올리면 되묻지 않고 허브가 찾은 것을 사용자에게 보인다', () => {
  for (const extra of [{}, { risk: '없음' }, { noRisk: '위험 없음' }, { noRisk: '없습니다.' }]) {
    const { h, root } = start();
    h.refused(root, 'propose_plan', plan(ERASE, extra), ASK);
    assert.match(h.ok(root, 'propose_plan', plan(ERASE, extra)), /사용자에게 물었습니다/);
    assert.equal(h.child(root, '화면'), undefined);
    assert.match(pendingOf(h.hub, root)[0].body.risk, /답하지 않아[\s\S]*오래된 기록을 지웁니다/);
  }
});

test('글만 바꿔 다시 올리면 두 번째에 바로 찾은 위험을 보여 사용자에게 묻는다', () => {
  for (const [first, second] of [['첫째 기록을 지웁니다', '둘째 기록을 모두 삭제합니다'], ['기록을 지우고 DB 표에 칸을 더합니다', '둘째 기록을 모두 삭제합니다']]) {
    const { h, root } = start();
    h.refused(root, 'propose_plan', plan(first), ASK);
    assert.match(h.ok(root, 'propose_plan', plan(second)), /사용자에게 물었습니다/);
    assert.equal(h.child(root, '화면'), undefined);
    assert.match(pendingOf(h.hub, root)[0].body.risk, /둘째 기록을 모두 삭제합니다/);
  }
  const { h, root } = start();
  h.refused(root, 'propose_plan', plan('첫째 기록을 지웁니다'), ASK);
  assert.match(h.ok(root, 'propose_plan', plan('둘째 기록을 지웁니다', { noRisk: REASON })), /바로 시작했습니다/, '글을 바꿨어도 까닭을 적으면 시작한다');
  h.refused(root, 'propose_plan', plan('셋째 기록을 지웁니다'), ASK);
});

test('경로나 위험의 종류가 다른 계획은 따로 한 번 되묻고, 하나에 답해도 다른 되물음은 남는다', () => {
  const { h, root } = start();
  h.refused(root, 'propose_plan', plan(ERASE), ASK);
  h.refused(root, 'propose_plan', plan('DB 표에 칸을 더합니다'), ASK);
  h.refused(root, 'propose_plan', plan(ERASE, {}, [job('서버', ['server'])]), ASK);
  assert.match(h.ok(root, 'propose_plan', plan(ERASE)), /사용자에게 물었습니다/, '사이에 다른 계획이 있었어도 이미 되물은 것이다');
  assert.match(h.ok(root, 'propose_plan', plan('DB 표를 바꿉니다')), /사용자에게 물었습니다/);

  const more = start();
  more.h.refused(more.root, 'propose_plan', plan(ERASE), ASK);
  more.h.refused(more.root, 'propose_plan', plan('기록을 지우고 DB 표에 칸을 더합니다'), ASK);
});

test('답을 받은 뒤에 같은 말의 새 계획이 오면 다시 한 번 되묻고, 턴이 바뀌어도 되물은 것을 기억한다', () => {
  const { h, id, root } = start();
  h.refused(root, 'propose_plan', plan(ERASE), ASK);
  h.ok(root, 'propose_plan', plan(ERASE, { noRisk: REASON })); h.end(root);
  sendMessage(h.hub, id, { text: '한 번 더' });
  h.refused(root, 'propose_plan', plan(ERASE), ASK);
  h.end(root);
  sendMessage(h.hub, id, { text: '진행해 줘' });
  assert.match(h.ok(root, 'propose_plan', plan(ERASE)), /사용자에게 물었습니다/);
});

test('위험해 보이는 일이 없으면 전처럼 되묻지 않고 시작한다', () => {
  for (const [text, extra] of [['화면을 고칩니다', {}], ['기록은 지우지 않습니다', {}], ['시험과 명령을 돌리며 고칩니다', { paths: Array.from({ length: 60 }, (_, index) => `src/${index}.js`) }], ['자료를 지웁니다', { readOnly: true, paths: [] }]]) {
    const { h, id, root } = start();
    assert.match(h.ok(root, 'propose_plan', plan(text, {}, [job('화면', ['web'], extra)])), /바로 시작했습니다/, text);
    assert.equal(h.store.get('issues', id).plan.auto, true);
    assert.equal(h.store.one('SELECT * FROM approvals').body.text, text, '계획 글에 덧붙는 것이 없다');
  }
});
