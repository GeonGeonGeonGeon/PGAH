// 기억이 진짜 파일로 남아 다음 문제의 담당에게 가는지, 정리안을 만드는 보조 호출이 서버 재시작을 견디는지 본다.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { makeLab, sleep, until } from './lab.js';
import { OWNER } from './scripts.js';

test('제안 → 승인 → 다음 문제에 쓰임 → 정리안(도중에 서버를 껐다 켬) → 승인', { timeout: 90_000 }, async (t) => {
  const lab = await makeLab(t, { port: 4521, files: { 'src/cart.js': 'export const cartTotal = () => 0;\n' }, script: `${OWNER}
import fs from 'node:fs';
const log = (name, text) => fs.appendFileSync(process.env.HUB_FAKE_SCRIPT + '.' + name, text + '\\n=====\\n');
const note = (text, where = ['src/cart.js: cartTotal']) => ({ kind: 'fact', text, where });
export async function lead(api) {
  log('lead', api.prompt);
  const n = fs.readFileSync(process.env.HUB_FAKE_SCRIPT + '.lead', 'utf8').split('=====').length - 1;
  const bad = await api.tool('suggest_memory', { items: [note('합계는 src/cart.js:1 에 있다')] });
  log('refused', String(bad.isError) + ' ' + bad.text);
  await api.tool('suggest_memory', { items: [note(['합계는 cartTotal 이 계산한다', '장바구니 합계는 cartTotal 이 맡는다', '빈 장바구니의 합계는 0 이다'][n - 1])] });
  await api.tool('report', done('끝'));
}
export async function once(prompt) {
  log('once', prompt);
  while (!fs.existsSync(process.env.HUB_FAKE_SCRIPT + '.go')) await new Promise((r) => setTimeout(r, 100));
  return '정리했습니다. ' + JSON.stringify({ rule: [], fact: [note('합계는 cartTotal 이 계산한다'), note('빈 장바구니의 합계는 0 이다')] });
}` });
  const out = (name) => { try { return fs.readFileSync(path.join(lab.base, `script.mjs.${name}`), 'utf8').split('\n=====\n').slice(0, -1); } catch { return []; } };
  await lab.setup();
  const file = path.join(lab.data, 'agents', '예제', '화면.md');
  let id;
  for (let n = 1; n <= 3; n += 1) {
    id = await lab.ask('합계를 봐 줘');
    await lab.waitFor(id, '오너', 'reported');
    const { memories } = await lab.view(id);
    assert.equal(memories.length, 1);
    assert.ok(!fs.readFileSync(file, 'utf8').includes(memories[0].text), '승인하기 전에는 저장하지 않는다');
    await lab.api(`/api/issues/${id}/memories`, { save: [memories[0].id], drop: [] });
    assert.ok(fs.readFileSync(file, 'utf8').includes(`- ${memories[0].text}\n  (src/cart.js: cartTotal)`));
    await lab.api(`/api/issues/${id}/complete`, {});
  }
  assert.ok(out('refused').every((text) => /^true .*줄 번호는 기억에 저장할 수 없습니다/.test(text)));
  assert.deepEqual(out('lead').map((prompt) => prompt.includes('합계는 cartTotal 이 계산한다')), [false, true, true]);

  await until(() => out('once').length === 1, '보조 호출 시작');
  await lab.down();
  fs.writeFileSync(path.join(lab.base, 'script.mjs.go'), '');
  await sleep(500);
  await lab.up();
  const todo = await until(async () => (await lab.api('/api/state')).todos.find((item) => item.kind === 'tidy'), '정리안');
  assert.equal(todo.issueId, id);
  assert.equal(out('once').length, 1, '다시 켜도 두 번 부르지 않는다');
  const [tidy] = (await lab.view(id)).tidies;
  assert.deepEqual([tidy.before, tidy.after, tidy.removed.map((item) => item.text), tidy.added], [3, 2, ['장바구니 합계는 cartTotal 이 맡는다'], []]);
  await lab.api(`/api/tidies/${tidy.id}`, { approve: true });
  assert.equal((await lab.api('/api/profiles'))[0].sections[1].items.length, 2);
  assert.ok(!fs.readFileSync(file, 'utf8').includes('이 맡는다'));
});
