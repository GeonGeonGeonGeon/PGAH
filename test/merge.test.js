// 세 내용 합치기와 변경 하나만 빼기(server/shared/merge.js). 진짜 git merge-file 을 부른다.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';
import { MergeError, mergeFiles, removeChange } from '../server/shared/merge.js';

// 이 시험의 임시 파일만 보이게 따로 둔다
const home = fs.mkdtempSync(path.join(os.tmpdir(), '합치기 시험 '));
for (const name of ['TEMP', 'TMP', 'TMPDIR']) process.env[name] = home;
after(() => fs.rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

const [LF, CRLF, BOM] = ['\n', '\r\n', '\uFEFF'];
const lines = (eol, change = {}) => Buffer.from(Array.from({ length: 12 }, (_, i) => change[i + 1] ?? `줄 ${i + 1} · 원래 글`).join(eol) + eol);
const text = (value) => Buffer.from(value);
const bom = (change) => Buffer.concat([text(BOM), lines(CRLF, change)]);
const wide = (change) => Buffer.from(`${BOM}${lines(CRLF, change)}`, 'utf16le');
const picture = (n) => Buffer.from([0x89, 0x50, 0, 1, 2, 3, n, 0, 9]);
const plus = (data, more) => Buffer.concat([data, text(more)]);
const one = async (base, ours, theirs) => (await mergeFiles([{ name: 'a', base, ours, theirs }])).files[0];
const take = async (before, after_, now) => (await removeChange([{ name: 'a', before, after: after_, now }])).files[0];
const show = (data) => (data === null ? null : data.toString());

// [이름, 시작점, 원본의 지금, 사본, 결과, 바라는 내용 또는 겹친 까닭]
const CASES = [
  ['다른 줄 (한글, LF)', lines(LF), lines(LF, { 2: '첫째' }), lines(LF, { 10: '둘째' }), 'merged', lines(LF, { 2: '첫째', 10: '둘째' })],
  ['다른 줄 (한글, CRLF)', lines(CRLF), lines(CRLF, { 2: '첫째' }), lines(CRLF, { 10: '둘째' }), 'merged', lines(CRLF, { 2: '첫째', 10: '둘째' })],
  ['다른 줄 (BOM 붙은 UTF-8)', bom(), bom({ 3: '가' }), bom({ 9: '나' }), 'merged', bom({ 3: '가', 9: '나' })],
  ['끝에 줄바꿈이 없는 파일', text('가\n나\n다\n라\n마'), text('가!\n나\n다\n라\n마'), text('가\n나\n다\n라\n마!'), 'merged', text('가!\n나\n다\n라\n마!')],
  ['줄바꿈이 섞인 파일', text('가\r\n나\n다\r\n라\n마\n'), text('가!\r\n나\n다\r\n라\n마\n'), text('가\r\n나\n다\r\n라\n마!\n'), 'merged', text('가!\r\n나\n다\r\n라\n마!\n')],
  ['UTF-8 이 아닌 글(CP949)', Buffer.from([0xb0, 0xa1, 10, 49, 10, 50, 10, 0xb3, 0xaa, 10]), Buffer.from([0xb0, 0xa2, 10, 49, 10, 50, 10, 0xb3, 0xaa, 10]), Buffer.from([0xb0, 0xa1, 10, 49, 10, 50, 10, 0xb3, 0xab, 10]), 'merged', Buffer.from([0xb0, 0xa2, 10, 49, 10, 50, 10, 0xb3, 0xab, 10])],
  ['한 줄 건너', lines(LF), lines(LF, { 5: '첫째' }), lines(LF, { 7: '둘째' }), 'merged', lines(LF, { 5: '첫째', 7: '둘째' })],
  ['사본만 고침', lines(LF), lines(LF), lines(LF, { 5: '둘째' }), 'merged', lines(LF, { 5: '둘째' })],
  ['사본만 지움', lines(LF), lines(LF), null, 'merged', null],
  ['사본만 새로 만듦', null, null, text('새것\n'), 'merged', text('새것\n')],
  ['사본만 그림을 고침', picture(1), picture(1), picture(2), 'merged', picture(2)],
  ['사본이 빈 파일로 만듦', lines(LF), lines(LF), text(''), 'merged', text('')],
  ['원본만 고침', lines(LF), lines(LF, { 5: '첫째' }), lines(LF), 'same', lines(LF, { 5: '첫째' })],
  ['원본만 지움', lines(LF), null, lines(LF), 'same', null],
  ['둘이 똑같이 고침', lines(LF), lines(LF, { 5: '같은 글' }), lines(LF, { 5: '같은 글' }), 'same', lines(LF, { 5: '같은 글' })],
  ['같은 줄은 똑같이, 다른 줄은 사본만 고침', lines(LF), lines(LF, { 3: '같은 글' }), lines(LF, { 3: '같은 글', 10: '둘째' }), 'merged', lines(LF, { 3: '같은 글', 10: '둘째' })],
  ['사본의 것이 원본에 이미 다 있음', lines(LF), lines(LF, { 3: '같은 글', 10: '첫째' }), lines(LF, { 3: '같은 글' }), 'same', lines(LF, { 3: '같은 글', 10: '첫째' })],
  ['둘이 똑같이 새로 만듦', null, text('새것\n'), text('새것\n'), 'same', text('새것\n')],
  ['둘 다 지움', lines(LF), null, null, 'same', null],
  ['같은 줄 (LF)', lines(LF), lines(LF, { 5: '첫째' }), lines(LF, { 5: '둘째' }), 'clash', 'lines'],
  ['같은 줄 (CRLF)', lines(CRLF), lines(CRLF, { 5: '첫째' }), lines(CRLF, { 5: '둘째' }), 'clash', 'lines'],
  ['바로 옆 줄', lines(LF), lines(LF, { 5: '첫째' }), lines(LF, { 6: '둘째' }), 'clash', 'lines'],
  ['다른 줄도 있지만 한 줄이 겹침', lines(LF), lines(LF, { 2: '첫째', 8: '첫째' }), lines(LF, { 8: '둘째', 12: '둘째' }), 'clash', 'lines'],
  ['파일 끝에 둘 다 덧붙임', lines(LF), plus(lines(LF), '첫째 시험\n'), plus(lines(LF), '둘째 시험\n'), 'clash', 'lines'],
  ['빈 파일에 둘 다 씀', text(''), text('첫째\n'), text('둘째\n'), 'clash', 'lines'],
  ['원본은 지우고 사본은 고침', lines(LF), null, lines(LF, { 5: '고침' }), 'clash', 'deleted'],
  ['원본은 고치고 사본은 지움', lines(LF), lines(LF, { 5: '고침' }), null, 'clash', 'deleted'],
  ['둘 다 같은 이름으로 새로 만듦', null, text('첫째\n'), text('둘째\n'), 'clash', 'created'],
  ['원본이 줄바꿈을 통째로 바꿈', lines(CRLF), lines(LF), lines(CRLF, { 5: '고침' }), 'clash', 'eol'],
  ['사본이 줄바꿈을 통째로 바꿈', lines(LF), lines(LF, { 5: '고침' }), lines(CRLF), 'clash', 'eol'],
  ['그림 같은 파일', picture(1), picture(2), picture(3), 'clash', 'binary'],
  ['UTF-16 글 (다른 줄)', wide(), wide({ 2: '첫째' }), wide({ 10: '둘째' }), 'clash', 'binary'],
  ['한참 뒤에만 0 이 있는 파일', ...[{}, { 2: '첫째' }, { 10: '둘째' }].map((change) => Buffer.concat([lines(LF, change), Buffer.alloc(9000, 'a\n'), Buffer.from([0, 10])])), 'clash', 'binary'],
  ['0 이 없지만 글이 아닌 파일', ...[{}, { 2: '첫째' }, { 10: '둘째' }].map((change) => Buffer.concat([lines(LF, change), Buffer.from([0xff, 0xfe, 1, 2, 10])])), 'clash', 'binary'],
];

test('파일 하나를 합친다', async (t) => {
  for (const [name, base, ours, theirs, state, want] of CASES) {
    await t.test(name, async () => {
      const kept = [base, ours, theirs].map((data) => data && Buffer.from(data));
      const got = await one(base, ours, theirs);
      assert.equal(got.state, state, JSON.stringify(got.why));
      if (state === 'clash') {
        assert.equal(got.kind, want);
        assert.ok(got.why);
        assert.ok(!('data' in got), '겹치면 쓸 내용을 주지 않는다');
      } else assert.ok(want === null ? got.data === null : want.equals(got.data), show(got.data));
      assert.deepEqual([base, ours, theirs], kept, '받은 내용은 그대로다');
    });
  }
});

test('겹친 곳을 표시한 글은 파일의 줄바꿈을 따른다', async () => {
  const { text: marked } = await one(lines(CRLF), lines(CRLF, { 5: '첫째' }), lines(CRLF, { 5: '둘째' }));
  assert.match(marked.toString(), /<<<<<<< 원본\r\n첫째\r\n=======\r\n둘째\r\n>>>>>>> 사본\r\n/);
  assert.doesNotMatch(marked.toString(), /[^\r]\n/);
});

test('여러 파일은 받은 차례로 답하고, 하나라도 겹치면 ok 가 아니다', async () => {
  const many = Array.from({ length: 20 }, (_, i) => ({ name: `폴더/${i}.js`, base: lines(LF), ours: lines(LF, { 2: `첫째 ${i}` }), theirs: lines(LF, { 10: `둘째 ${i}` }) }));
  const good = await mergeFiles(many);
  assert.equal(good.ok, true);
  good.files.forEach((item, i) => { assert.equal(item.name, `폴더/${i}.js`); assert.ok(item.data.equals(lines(LF, { 2: `첫째 ${i}`, 10: `둘째 ${i}` }))); });
  const bad = await mergeFiles([...many, { name: '겹침.js', base: lines(LF), ours: null, theirs: lines(LF, { 1: '고침' }) }]);
  assert.equal(bad.ok, false);
  assert.deepEqual(bad.files.filter((item) => item.state === 'clash').map((item) => item.name), ['겹침.js']);
  assert.deepEqual(await mergeFiles([]), { ok: true, files: [] });
});

test('함께 쓸 수 없는 이름은 겹침이다', async () => {
  const made = (name) => ({ name, base: null, ours: null, theirs: text('사본\n') });
  const crossed = await mergeFiles([{ name: 'a', base: text('x\n'), ours: text('y\n'), theirs: text('x\n') }, made('a/b/c.js'), made('ab.js')]);
  assert.deepEqual(crossed.files.map((item) => item.kind ?? item.state), ['path', 'path', 'merged']);
  // 파일을 지우고 같은 이름의 폴더를 만든 것은 괜찮다
  assert.equal((await mergeFiles([{ name: 'a', base: text('x\n'), ours: text('x\n'), theirs: null }, made('a/b.js')])).ok, true);
  const cased = await mergeFiles([{ name: 'A.js', base: text('x\n'), ours: text('x\n'), theirs: null }, { name: 'a.js', base: null, ours: text('x\n'), theirs: text('x\n') }]);
  assert.equal(cased.ok, process.platform !== 'win32');
});

test('git 이 없거나 실패하면 합쳐진 것도 겹침도 아닌 오류다', async () => {
  const file = { name: 'a', base: lines(LF), ours: lines(LF, { 2: '첫째' }), theirs: lines(LF, { 10: '둘째' }) };
  await assert.rejects(mergeFiles([file], { git: path.join(home, '없는 git') }), MergeError);
  // node 를 git 대신 부르면 겹침의 수와 같은 종료 코드 1 로 끝난다
  await assert.rejects(mergeFiles([file], { git: process.execPath }), MergeError);
  await assert.rejects(removeChange([{ name: 'a', before: file.base, after: file.ours, now: lines(LF, { 2: '첫째', 10: '둘째' }) }], { git: process.execPath }), MergeError);
  assert.deepEqual(fs.readdirSync(home), [], '실패해도 임시 파일이 남지 않는다');
});

test('내용을 알 수 없는 파일을 지운 것으로 보지 않는다', async () => {
  await assert.rejects(mergeFiles([{ name: 'a', base: lines(LF), ours: lines(LF), theirs: undefined }]), TypeError);
  await assert.rejects(removeChange([{ name: 'a', before: null, after: lines(LF) }]), TypeError);
  await assert.rejects(mergeFiles([{ name: 'a\\b', base: null, ours: null, theirs: null }]), TypeError);
  await assert.rejects(mergeFiles([1, 2].map(() => ({ name: 'a', base: null, ours: null, theirs: null }))), TypeError);
});

test('물려받은 GIT_ 설정과 사용자의 표시 모양에 흔들리지 않는다', async () => {
  const config = path.join(home, 'gitconfig');
  fs.writeFileSync(config, '[merge]\n\tconflictStyle = diff3\n');
  process.env.GIT_CONFIG_GLOBAL = config;
  try {
    const { MergeError: _, mergeFiles: again } = await import('../server/shared/merge.js?다시');
    const { files: [got] } = await again([{ name: 'a', base: lines(LF), ours: lines(LF, { 5: '첫째' }), theirs: lines(LF, { 5: '둘째' }) }]);
    assert.doesNotMatch(got.text.toString(), /\|{7}/);
  } finally { delete process.env.GIT_CONFIG_GLOBAL; fs.rmSync(config); }
});

// ── 변경 하나만 빼기 ──
test('두 작업이 같은 파일을 고친 뒤 하나만 빼면 다른 것이 남는다', async (t) => {
  for (const [name, eol] of [['LF', LF], ['CRLF', CRLF]]) await t.test(name, async () => {
    const start = lines(eol, { 6: '커밋 안 한 변경' });
    const first = await one(start, start, lines(eol, { 2: '첫째', 6: '커밋 안 한 변경' }));
    const second = await one(start, first.data, lines(eol, { 6: '커밋 안 한 변경', 10: '둘째' }));
    const user = lines(eol, { 2: '첫째', 6: '커밋 안 한 변경', 10: '둘째', 12: '사용자' });
    const noFirst = await take(start, first.data, user);
    assert.equal(noFirst.state, 'merged');
    assert.equal(show(noFirst.data), show(lines(eol, { 6: '커밋 안 한 변경', 10: '둘째', 12: '사용자' })));
    const noSecond = await take(first.data, second.data, user);
    assert.equal(show(noSecond.data), show(lines(eol, { 2: '첫째', 6: '커밋 안 한 변경', 12: '사용자' })));
    // 하나를 뺀 뒤 나머지도 뺄 수 있다
    assert.equal(show((await take(first.data, second.data, noFirst.data)).data), show(lines(eol, { 6: '커밋 안 한 변경', 12: '사용자' })));
  });
});

test('줄을 더하고 지운 변경도 그것만 뺀다', async () => {
  const before = text('1\n2\n3\n4\n5\n6\n7\n8\n');
  const changed = text('1\n2\n새 줄\n또 새 줄\n3\n4\n6\n7\n8\n');
  const got = await take(before, changed, text('맨 앞\n1\n2\n새 줄\n또 새 줄\n3\n4\n6\n7\n8\n끝\n'));
  assert.equal(show(got.data), '맨 앞\n1\n2\n3\n4\n5\n6\n7\n8\n끝\n');
});

test('뺄 변경 위에 남이 고쳤으면 내용을 주지 않고 겹침으로 알린다', async () => {
  const [before, changed] = [lines(LF), lines(LF, { 5: '첫째' })];
  const now = lines(LF, { 5: '첫째를 둘째가 고침' });
  const got = await take(before, changed, now);
  assert.equal(got.kind, 'lines');
  assert.ok(!('data' in got));
  assert.ok(now.equals(lines(LF, { 5: '첫째를 둘째가 고침' })));
  assert.match(got.text.toString(), /<<<<<<< 지금\n첫째를 둘째가 고침\n/);
  // 여러 파일 가운데 하나만 겹쳐도 ok 가 아니다
  const both = await removeChange([{ name: 'a', before, after: changed, now: changed }, { name: 'b', before, after: changed, now }]);
  assert.deepEqual([both.ok, ...both.files.map((item) => item.state)], [false, 'merged', 'clash']);
});

test('만들거나 지운 변경, 이미 없는 변경을 뺀다', async () => {
  const [file, other] = [lines(LF), lines(LF, { 5: '남이 고침' })];
  assert.deepEqual(await take(null, file, file), { name: 'a', state: 'merged', data: null }, '만든 파일을 지운다');
  assert.equal((await take(null, file, other)).kind, 'deleted', '만든 뒤 남이 고쳤으면 지우지 않는다');
  assert.ok((await take(file, null, null)).data.equals(file), '지운 파일을 살린다');
  assert.equal((await take(file, null, other)).kind, 'created', '지운 뒤 남이 다시 만들었으면 덮지 않는다');
  assert.equal((await take(file, other, null)).kind, 'deleted', '고친 뒤 남이 지웠으면 되살리지 않는다');
  assert.equal((await take(file, other, file)).state, 'same', '이미 빠져 있다');
  assert.equal((await take(picture(1), picture(2), picture(2))).state, 'merged', '그 뒤로 안 바뀐 그림은 되돌린다');
  assert.equal((await take(picture(1), picture(2), picture(3))).kind, 'binary');
});

test('아무렇게나 고친 곳들도 떨어져 있으면 정확히 합치고 정확히 뺀다', async () => {
  let seed = 213;
  const random = (n) => { seed = (seed * 48271) % 2147483647; return seed % n; };
  const files = Array.from({ length: 60 }, (_, index) => {
    const eol = index % 2 ? CRLF : LF;
    const sides = { base: [], ours: [], theirs: [], both: [] };
    const push = (...made) => Object.values(sides).forEach((side, i) => side.push(...made[i]));
    for (let part = 0; part < 8; part += 1) {
      // 흔한 줄(빈 줄, 괄호)이 되풀이되어도 자리를 헷갈리지 않아야 한다
      const calm = [`조용한 줄 ${part}`, ...[['', '}'], ['}', ''], ['return;']][random(3)], `조용한 끝 ${part}`];
      push(calm, calm, calm, calm);
      const old = Array.from({ length: random(3) }, (__, i) => `옛 글 ${part}-${i}`);
      const fresh = Array.from({ length: random(4) }, (__, i) => `새 글 ${part}-${i} ${random(99)}`);
      if (random(2)) push(old, fresh, old, fresh); else push(old, old, fresh, fresh);
    }
    const tail = index % 3 ? eol : '';
    return Object.fromEntries([['name', `${index}.js`], ...Object.entries(sides).map(([side, list]) => [side, text([...list, '끝'].join(eol) + tail)])]);
  });
  const merged = await mergeFiles(files.map(({ name, base, ours, theirs }) => ({ name, base, ours, theirs })));
  merged.files.forEach((item, i) => assert.equal(show(item.data), show(files[i].both), item.name));
  // 먼저 들어간 ours 의 변경(base → ours)만 빼면 theirs 만 남는다
  const removed = await removeChange(files.map(({ name, base, ours, both }) => ({ name, before: base, after: ours, now: both })));
  removed.files.forEach((item, i) => assert.equal(show(item.data), show(files[i].theirs), item.name));
  assert.deepEqual(fs.readdirSync(home), [], '임시 파일이 남지 않는다');
});
