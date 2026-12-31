// 화면과 서버 사이: 첫 화면의 열쇠, 실시간 알림, 첨부가 AI 에게 닿기까지. 진짜 서버를 띄운다.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { makeLab, until } from './lab.js';
import { OWNER } from './scripts.js';

const SLOW = 120_000; // 다른 시험이 함께 돌아 PC 가 붐비면 단계 하나에 30초를 넘기기도 한다

test('첫 화면이 열쇠를 쿠키로 주고, 바뀐 것을 바로 알린다', { timeout: 400_000 }, async (t) => {
  const lab = await makeLab(t, { script: `${OWNER}
export async function lead(api) { await api.tool('report', done('끝')); }` });
  const page = await fetch(lab.url);
  assert.match(page.headers.get('content-security-policy'), /script-src 'self'/);
  const cookie = page.headers.get('set-cookie');
  assert.match(cookie, /HttpOnly; SameSite=Strict/);
  assert.equal((await fetch(`${lab.url}/api/state`)).status, 401);
  assert.equal((await fetch(`${lab.url}/api/state`, { headers: { cookie: cookie.split(';')[0] } })).status, 200);
  for (const name of ['/..%2f..%2fpackage.json', '/%2e%2e/data/ui-key', '/assets/없음.js']) {
    const text = await (await fetch(lab.url + name)).text();
    assert.ok(!text.includes('"pgah"') && !text.includes(lab.key), name);
  }

  const stop = new AbortController();
  t.after(() => stop.abort());
  let seen = '';
  const events = await fetch(`${lab.url}/api/events`, { headers: { 'x-hub-key': lab.key }, signal: stop.signal });
  (async () => { try { for await (const chunk of events.body) seen += Buffer.from(chunk).toString('utf8'); } catch { /* 시험이 끝나 닫음 */ } })();
  await until(() => /event: hello/.test(seen), '인사', SLOW);
  await lab.setup();
  const id = await lab.ask('해 줘');
  await until(() => new RegExp(`event: change\\ndata: .*\\b${id}\\b`).test(seen), '바뀜 알림', SLOW);
  await lab.waitFor(id, '오너', 'reported', SLOW);
  assert.equal((await lab.api('/api/state')).todos[0].kind, 'done');
  await assert.rejects(lab.api('/api/issues/999'), { status: 404 });
});

test('붙인 파일은 AI 가 셸로 읽을 수 있고, 허브의 다른 폴더는 여전히 막힌다', { timeout: 400_000 }, async (t) => {
  const lab = await makeLab(t, { files: { 'src/a.txt': '' }, script: `${OWNER}
import fs from 'node:fs';
export async function lead(api) {
  const file = /메모\\.txt: (\\S.*)$/m.exec(api.prompt)[1];
  const root = file.replace(/\\/attachments\\/.*$/, '');
  const out = [await api.shell('cat "' + file + '"'), await api.shell('cat "' + root + '/ui-key"'), await api.shell('cat "' + root + '/attachments/../ui-key"'),
    await api.shell('cat "' + root.replace(/^([A-Za-z]):/, (_, d) => '/' + d.toLowerCase()) + '/ui-key"')];
  fs.writeFileSync(process.env.HUB_FAKE_SCRIPT + '.log', JSON.stringify(out.map((item) => item.text)));
  await api.tool('report', done('끝'));
}` });
  await lab.setup();
  const up = await fetch(`${lab.url}/api/uploads?name=${encodeURIComponent('메모.txt')}`, { method: 'POST', headers: { 'x-hub-key': lab.key }, body: '붙인 내용' });
  const file = await up.json();
  assert.deepEqual([file.size, file.texts, 'path' in file], [13, 0, false]);
  const { id } = await lab.api('/api/issues', { projectId: lab.projectId, text: '봐 줘', files: [{ hash: file.hash, name: '메모.txt' }] });
  await lab.waitFor(id, '오너', 'reported', SLOW);
  const [mine, ...others] = JSON.parse(fs.readFileSync(path.join(lab.base, 'script.mjs.log'), 'utf8'));
  assert.equal(mine, '붙인 내용');
  for (const text of others) assert.match(text, /허브의 내부 주소와 폴더에는 접근할 수 없습니다/);
  const [sent] = (await lab.view(id)).messages[0].files;
  const back = await fetch(`${lab.url}/api/attachments/${sent.id}`, { headers: { 'x-hub-key': lab.key } });
  assert.match(back.headers.get('content-disposition'), /^attachment/, '그림이 아니면 화면으로 열지 않는다');
  assert.equal(await back.text(), '붙인 내용');
});
