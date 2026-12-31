// 설정의 '담당과 기억'. npm test 에서는 브라우저 없이 그리고 단추를 불러, 고치기·지우기·되돌리기와 막히는 경우를 본다.
// 화면만 눌러 보려면(1분쯤): node --test-force-exit --test-name-pattern="넓은 창과 좁은 창" test/profiles-screen.test.js <화면을 남길 폴더>
// 화면을 임시 폴더에 빌드하고(web/dist 는 그대로다) 가짜 응답을 주는 서버에 이어 넓은 창과 휴대폰 크기로 눌러 본다. 브라우저(Edge)가 필요하다. 진짜 담당 파일은 건드리지 않는다.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { promisify } from 'node:util';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';
import { pageServer } from '../server/api/page.js';
import { openBrowser } from './browser.js';
import { sleep, until } from './lab.js';

const ROOT = path.join(import.meta.dirname, '..');
const LATER = '다음에 일을 맡길 때부터';
const SHARED = '금액은 원 단위로만 적는다';
const RULE = '할인은 장바구니에서만 계산한다';
const FACT = '배송비는 주문을 저장할 때 정해진다';
const OLD = '쿠폰 목록은 하루에 한 번 새로 읽는다';
const LOCKED = "EBUSY: resource busy or locked, open 'C:\\PGAH\\data\\agents\\가게\\배송.md'";
const PENDING = '승인을 기다리는 계획이 있어 지울 수 없습니다. 계획에 먼저 답해 주세요';
const PROJECTS = [{ id: 1, name: '가게', path: 'C:\\work\\shop' }, { id: 2, name: '블로그', path: 'C:\\work\\blog' }];

// ── 가짜 허브의 담당과 기억 ── 약속한 주소와 값만 흉내 낸다. 기억 번호는 진짜처럼 내용에서 나온다
const idOf = (kind, text) => createHash('sha256').update(kind + text).digest('hex').slice(0, 8);
const named = (name) => `${name} 담당`;
function fakeProfiles() {
  const memory = (kind, text, where = [], stale = null) => ({ kind, text, where, stale });
  const hub = {
    posts: [], isOld: false,
    agents: [
      { id: 1, projectId: 1, name: '주문', area: '장바구니와 주문', paths: ['src/cart.js', 'src/order'], busy: 0, items: [memory('rule', RULE, ['src/cart.js: cartTotal']), memory('rule', SHARED), memory('fact', FACT, ['src/order/save.js: saveOrder']), memory('fact', OLD, ['src/coupon.js: loadCoupons'], 'src/coupon.js 이 없음')] },
      { id: 2, projectId: 1, name: '결제', area: '카드 결제와 환불', paths: ['src/pay'], busy: 2, items: [memory('rule', SHARED), memory('fact', '환불은 사흘 안에만 된다')] },
      { id: 3, projectId: 1, name: '배송', area: '배송 추적', paths: [], busy: 0, unreadable: LOCKED, items: [] },
      { id: 4, projectId: 2, name: '글', area: '글쓰기 화면', paths: [], busy: 0, isPending: true, items: Array.from({ length: 25 }, (_, index) => memory('fact', `글쓰기에서 알아낸 ${index + 1}번째 사실`)) },
    ],
    gone: { agents: [], memories: [] },
  };
  const holders = (agent, id) => hub.agents.filter((other) => other !== agent && other.projectId === agent.projectId && other.items.some((item) => idOf(item.kind, item.text) === id));
  hub.list = () => hub.agents.map((agent) => {
    const show = (kind) => agent.items.filter((item) => item.kind === kind).map((item) => ({ text: item.text, where: item.where, stale: item.stale, ...(!hub.isOld && { id: idOf(kind, item.text), shared: holders(agent, idOf(kind, item.text)).map((other) => named(other.name)) }) }));
    return {
      id: agent.id, projectId: agent.projectId, name: named(agent.name), paths: agent.paths, file: `C:\\PGAH\\data\\agents\\${agent.name}.md`, area: agent.unreadable ? `[담당 파일을 읽지 못해 규칙과 기억을 볼 수 없음: ${agent.unreadable}] ${agent.area}` : agent.area,
      ...(agent.unreadable && { unreadable: agent.unreadable }), ...(!hub.isOld && { plainName: agent.name, busy: agent.busy }),
      sections: [{ title: '지켜야 할 규칙', items: show('rule') }, { title: '알아낸 사실', items: show('fact') }],
    };
  });
  let last = 100;
  const at = new Date().setHours(12, 0, 0, 0);
  const refuse = (error) => { throw new Error(error); };
  hub.get = (route) => (hub.isOld && route !== '/profiles' ? null : { '/profiles': hub.list, '/profiles/removed': () => hub.gone }[route]?.() ?? null);
  hub.post = (route, body) => {
    hub.posts.push([route, body]);
    const [, agentId, id, removing] = /^\/profiles\/(\d+)\/memories\/(\w+)(\/remove)?$/.exec(route) ?? [];
    if (agentId) {
      const agent = hub.agents.find((item) => item.id === Number(agentId));
      const mine = agent.items.find((item) => idOf(item.kind, item.text) === id) ?? refuse('그 기억을 찾지 못했습니다. 다시 읽어 주세요');
      const all = [agent, ...(body.all ? holders(agent, id) : [])];
      if (!removing) {
        if (body.text.includes('거부')) refuse('이미 있는 기억과 같습니다');
        for (const one of all) one.items = one.items.map((item) => (idOf(item.kind, item.text) === id ? { ...item, text: body.text } : item));
        return { ok: true };
      }
      for (const one of all) one.items = one.items.filter((item) => idOf(item.kind, item.text) !== id);
      const removed = last += 1;
      hub.gone.memories.push({ id: removed, text: mine.text, kind: mine.kind, where: mine.where, names: all.map((one) => named(one.name)), projectId: agent.projectId, at: at + removed, mine, all });
      return { removed };
    }
    const [, number] = /^\/profiles\/removed\/(\d+)\/restore$/.exec(route) ?? [];
    if (number) {
      const found = hub.gone.memories.find((item) => item.id === Number(number));
      for (const one of found.all) one.items.push(found.mine);
      hub.gone.memories = hub.gone.memories.filter((item) => item !== found);
      return { ok: true };
    }
    const [, target, action] = /^\/agents\/(\d+)(?:\/(remove|restore))?$/.exec(route);
    if (action === 'restore') {
      const found = hub.gone.agents.find((item) => item.id === Number(target));
      hub.agents.push(found.own); hub.gone.agents = hub.gone.agents.filter((item) => item !== found);
      return { ok: true };
    }
    const agent = hub.agents.find((item) => item.id === Number(target));
    if (action === 'remove') {
      if (agent.isPending) refuse(PENDING);
      if (agent.busy) refuse('일하는 중입니다');
      hub.agents = hub.agents.filter((item) => item !== agent);
      const count = (kind) => agent.items.filter((item) => item.kind === kind).length;
      hub.gone.agents.push({ id: agent.id, name: agent.name, projectId: agent.projectId, at: at + (last += 1), rules: count('rule'), facts: count('fact'), own: agent });
      return { ok: true };
    }
    if (hub.agents.some((item) => item !== agent && item.name === body.name)) refuse(`'${body.name}' 담당은 이미 있습니다`);
    agent.name = body.name;
    return { ok: true };
  };
  return hub;
}
const textsOf = (hub, id) => hub.agents.find((agent) => agent.id === id).items.map((item) => item.text);

// ── 브라우저 없이 그리기 ── 단추와 글칸은 가짜로 바꿔 받은 값을 모으고, 단추를 부른 뒤 다시 그려 바뀐 것을 본다
const own = { controls: [], stored: new Map(), call: null };
const CACHE = path.join(os.tmpdir(), `pgah-vite-test-${process.pid}`); // 함께 도는 다른 시험과 같은 폴더를 쓰면 서로 지운다
let vite;
let page;
let toasts;
let ready = null;
// 화면만 눌러 볼 때는 쓰지 않으므로 처음 쓸 때 준비한다
const prepare = () => { ready ??= load(); return ready; };
async function load() {
  globalThis.profileTest = own;
  const control = (name) => `import { createElement } from 'react'; export const ${name} = (props) => { globalThis.profileTest.controls.push({ is: '${name}', ...props }); return createElement('div', null, props.label ?? props.title + ' ' + props.description, props.value ? ' {' + props.value + '}' : ''); };`;
  const fakes = {
    ...Object.fromEntries(['AlertDialog', 'Button', 'TextArea', 'TextInput'].map((name) => [`@astryxdesign/core/${name}`, control(name)])),
    './api.js': 'export const call = async (route, body) => globalThis.profileTest.call(route, body);',
    './store.js': "import { problem } from './toasts.js'; export const useHub = () => ({}); export const refreshed = async () => {}; export const act = async (work) => { try { return (await work()) ?? true; } catch (error) { problem(error.message); return false; } };",
    './stored.js': 'const { stored } = globalThis.profileTest; export const readStored = (key, fallback) => stored.get(key) ?? fallback; export const writeStored = (key, value) => stored.set(key, value); export const useStored = (key, fallback) => [readStored(key, fallback), (value) => writeStored(key, value)];',
    './route.js': 'export const go = () => {}; export const issuePath = () => ""; export const useRoute = () => ({});',
  };
  const fake = { name: 'fake', enforce: 'pre', resolveId: (id) => (id in fakes ? `\0fake:${id}` : null), async load(id) { return id.startsWith('\0fake:') ? fakes[id.slice(6)].replace("'./toasts.js'", "'/src/toasts.js'") : null; } };
  const root = path.join(ROOT, 'web');
  vite = await createServer({ root, configFile: path.join(root, 'vite.config.js'), cacheDir: CACHE, logLevel: 'error', appType: 'custom', server: { middlewareMode: true, ws: false, watch: null }, optimizeDeps: { noDiscovery: true, include: [] }, ssr: { noExternal: [/^@astryxdesign/] }, plugins: [fake] });
  page = await vite.ssrLoadModule('/src/Profiles.jsx');
  ({ toasts } = await vite.ssrLoadModule('/src/toasts.js'));
}
after(async () => { delete globalThis.profileTest; await vite?.close(); fs.rmSync(CACHE, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); });

// open: 펼쳐 둘 담당
function start({ open = [] } = {}) {
  const hub = fakeProfiles();
  own.stored.clear();
  own.stored.set('~profile-open', Object.fromEntries(open.map((id) => [id, true])));
  own.call = hub.post;
  let seen = null; // 허브처럼, 다시 읽기 전에는 앞에 읽은 것이 그대로 보인다
  const read = async () => { seen = structuredClone({ list: hub.list(), removed: { agents: hub.gone.agents, memories: hub.gone.memories.map(({ mine, all, ...memory }) => memory) } }); };
  const paint = (element, props) => {
    own.controls = [];
    const html = renderToStaticMarkup(createElement(element, { onReload: read, ...props }));
    return html.replace(/<[^>]+>/g, ' ').replace(/&#x27;/g, "'").replace(/\s+/g, ' ');
  };
  const draw = (more = {}) => paint(page.ProfileBox, { ...seen, projects: PROJECTS, ...more });
  const drawGone = () => paint(page.RemovedList, { removed: seen.removed, projectName: (id) => PROJECTS.find((item) => item.id === id).name });
  const find = (label, nth = 0) => own.controls.filter((item) => (item['aria-label'] ?? item.label) === label)[nth];
  const press = async (label, nth = 0) => {
    const button = find(label, nth);
    assert.ok(button, `단추가 없음: ${label} · 있는 것: ${own.controls.map((item) => item['aria-label'] ?? item.label).join(', ')}`);
    assert.ok(!button.isDisabled, `누를 수 없는 단추: ${label}`);
    await button.onClick();
    return draw();
  };
  const type = (label, text) => { find(label).onChange(text); return draw(); };
  return { hub, read, draw, drawGone, find, press, type, confirm: async () => { await own.controls.find((item) => item.is === 'AlertDialog').onAction(); return draw(); }, toast: () => toasts.get().at(-1) };
}
const opened = async (...open) => { await prepare(); const it = start({ open }); await it.read(); it.draw(); return it; };

test('접어 두면 담당과 기억의 수만, 펼치면 문장이 먼저 보이고 근거와 경로는 접혀 있다', async () => {
  const folded = (await opened()).draw();
  assert.match(folded, /가게 ▸ 주문 담당 · 규칙 2 · 사실 2 · 낡음 1 장바구니와 주문/);
  assert.match(folded, /블로그 ▸ 글 담당/);
  assert.doesNotMatch(folded, /할인은|지운 담당과 기억|src\//);
  const text = (await opened(1)).draw();
  assert.match(text, new RegExp(`${RULE} ▸ 근거 1개 고치기 지우기`));
  assert.match(text, new RegExp(`낡음 · ${OLD}`));
  assert.match(text, new RegExp(`${SHARED} 함께 갖는 담당: 결제 담당`));
  assert.match(text, /맡은 파일과 폴더 2곳/);
  assert.doesNotMatch(text, /src\//);
});

test('고치기: 새 글을 보내고 목록을 다시 읽어 보인다. 줄바꿈은 한 줄로 잇는다', async () => {
  const it = await opened(1);
  await it.press(`고치기: ${RULE}`);
  assert.equal(it.find('기억 고치기').value, RULE);
  assert.ok(it.find('저장').isDisabled, '바꾼 것이 없으면 저장하지 않는다');
  it.type('기억 고치기', '  ');
  assert.ok(it.find('저장').isDisabled, '비면 저장하지 않는다');
  it.type('기억 고치기', '할인은\n주문에서 계산한다 ');
  const text = await it.press('저장');
  assert.deepEqual(it.hub.posts, [[`/profiles/1/memories/${idOf('rule', RULE)}`, { text: '할인은 주문에서 계산한다', all: false }]]);
  assert.match(text, /할인은 주문에서 계산한다 ▸ 근거 1개/);
  assert.equal(it.find('기억 고치기'), undefined);
  assert.equal(it.toast().title, '기억을 고쳤습니다');
  assert.equal(it.toast().text, undefined, '일하는 담당이 없으면 덧붙이지 않는다');
});

test('거부되면 서버의 글을 그대로 보이고 쓰던 글은 남는다. 고친 뒤 다시 저장할 수 있다', async () => {
  const it = await opened(1);
  await it.press(`고치기: ${FACT}`);
  it.type('기억 고치기', '거부될 글');
  const text = await it.press('저장');
  assert.match(text, /이미 있는 기억과 같습니다/);
  assert.equal(it.find('기억 고치기').value, '거부될 글');
  assert.ok(textsOf(it.hub, 1).includes(FACT));
  it.type('기억 고치기', '괜찮은 글');
  assert.doesNotMatch(await it.press('저장'), /이미 있는 기억/);
  assert.ok(textsOf(it.hub, 1).includes('괜찮은 글'));
});

test('고치는 사이 그 기억이 바뀌어도 쓰던 글은 남는다', async () => {
  const it = await opened(1);
  await it.press(`고치기: ${FACT}`);
  it.type('기억 고치기', '길게 쓰던 글');
  it.hub.agents[0].items = it.hub.agents[0].items.filter((item) => item.text !== FACT);
  await it.read();
  assert.match(it.draw(), /그사이 바뀌었거나 지워졌습니다/);
  assert.equal(it.find('쓰던 글').value, '길게 쓰던 글');
  assert.doesNotMatch(await it.press('쓰던 글 버리기'), /그사이 바뀌었거나|길게 쓰던 글/);
});

test('지우기: 바로 지우고 알림에서 되돌린다. 다시 읽은 뒤에도 지운 목록에서 되돌릴 수 있다', async () => {
  const it = await opened(1);
  const text = await it.press(`지우기: ${FACT}`);
  assert.deepEqual(it.hub.posts, [[`/profiles/1/memories/${idOf('fact', FACT)}/remove`, { all: false }]]);
  assert.doesNotMatch(text, new RegExp(FACT));
  assert.match(text, /▸ 지운 담당과 기억 1개/);
  assert.equal(it.toast().title, '기억을 지웠습니다');
  await it.toast().actions[0].run();
  assert.match(it.draw(), new RegExp(FACT));
  assert.doesNotMatch(it.draw(), /지운 담당과 기억/, '지운 것이 없으면 보이지 않는다');

  await it.press(`지우기: ${FACT}`);
  assert.match(it.drawGone(), new RegExp(`${FACT} 사실 · 가게 · 주문 담당 · 오늘 12:00에 지움 되돌리기`));
  await it.find(`되돌리기: ${FACT}`).onClick();
  assert.ok(textsOf(it.hub, 1).includes(FACT));
});

test('함께 갖는 기억: 고칠 때 이 담당만과 모두를 고르게 하고, 고른 대로 보낸다', async () => {
  for (const [label, all] of [['이 담당만', false], ['함께 갖는 담당 모두', true]]) {
    const it = await opened(1);
    await it.press(`고치기: ${SHARED}`);
    const text = it.type('기억 고치기', '금액은 센트로 적는다');
    assert.match(text, /함께 갖는 담당: 결제 담당[^]*누구의 기억을 고칠까요\? 이 담당만 함께 갖는 담당 모두/);
    assert.equal(it.find('저장'), undefined, '고르지 않고는 저장할 수 없다');
    await it.press(label);
    assert.equal(it.hub.posts[0][1].all, all);
    assert.ok(textsOf(it.hub, 1).includes('금액은 센트로 적는다'));
    assert.equal(textsOf(it.hub, 2).includes(SHARED), !all);
    assert.equal(Boolean(it.toast().text?.includes(LATER)), all, '일하는 중인 결제 담당이 바뀔 때만 알린다');
  }
});

test('함께 갖는 기억: 지울 때도 고르기 전에는 지우지 않고, 고른 대로 지운다', async () => {
  for (const [label, all] of [['이 담당만', false], ['함께 갖는 담당 모두', true]]) {
    const it = await opened(1);
    assert.match(await it.press(`지우기: ${SHARED}`), /누구에게서 지울까요\?/);
    assert.deepEqual(it.hub.posts, []);
    await it.press(label);
    assert.deepEqual(it.hub.posts.map(([, body]) => body), [{ all }]);
    assert.ok(!textsOf(it.hub, 1).includes(SHARED));
    assert.equal(textsOf(it.hub, 2).includes(SHARED), !all);
    await it.toast().actions[0].run();
    assert.ok([1, 2].every((id) => textsOf(it.hub, id).includes(SHARED)));
  }
});

test('일하는 중인 담당의 기억을 고치거나 지우면 다음에 맡길 때부터 쓰인다고 알린다', async () => {
  const it = await opened(2);
  assert.match(await it.press('고치기: 환불은 사흘 안에만 된다'), new RegExp(LATER));
  it.type('기억 고치기', '환불은 이레 안에만 된다');
  await it.press('저장');
  assert.match(it.toast().text, new RegExp(LATER));
  await it.press('지우기: 환불은 이레 안에만 된다');
  assert.match(it.toast().text, new RegExp(LATER));
});

test('이름 바꾸기: 담당을 뗀 이름을 고치고, 겹쳐서 거부되면 쓰던 이름이 남는다', async () => {
  const it = await opened(1);
  await it.press('이름 바꾸기');
  assert.equal(it.find('담당 이름').value, '주문');
  assert.ok(it.find('이름 저장').isDisabled);
  it.type('담당 이름', '결제');
  assert.match(await it.press('이름 저장'), /'결제' 담당은 이미 있습니다/);
  assert.equal(it.find('담당 이름').value, '결제');
  it.type('담당 이름', '장바구니');
  assert.match(await it.press('이름 저장'), /장바구니 담당 · 규칙 2/);
  assert.deepEqual(it.hub.posts.at(-1), ['/agents/1', { name: '장바구니' }]);
});

test('담당 지우기: 무엇이 없어지는지 알리고 한 번 더 확인한 뒤 지우며, 되돌리면 기억이 모두 돌아온다', async () => {
  const it = await opened(1);
  const kept = textsOf(it.hub, 1);
  assert.match(await it.press('담당 지우기'), /주문 담당을 지울까요\?[^]*기억 4개\(규칙 2 · 사실 2\)[^]*되돌릴 수 있습니다/);
  assert.deepEqual(it.hub.posts, [], '확인하기 전에는 지우지 않는다');
  assert.doesNotMatch(await it.confirm(), /주문 담당/);
  assert.deepEqual(it.hub.posts, [['/agents/1/remove', {}]]);
  assert.match(it.toast().text, /기억 4개도 함께 돌아옵니다/);
  await it.toast().actions[0].run();
  assert.deepEqual(textsOf(it.hub, 1), kept);
  assert.match(it.draw(), /주문 담당 · 규칙 2 · 사실 2/);
  await it.press('담당 지우기'); await it.confirm();
  assert.match(it.drawGone(), /주문 담당 담당 · 가게 · 규칙 2 · 사실 2/);
  await it.find('되돌리기: 주문 담당').onClick();
  assert.deepEqual(textsOf(it.hub, 1), kept);
});

test('끝나지 않은 일이 있는 담당은 지울 수 없고 까닭을 단추 옆에 보인다', async () => {
  const it = await opened(2);
  assert.match(it.draw(), /담당 지우기 맡은 일 2개가 끝나지 않아 지금은 지울 수 없습니다/);
  assert.ok(it.find('담당 지우기').isDisabled);
  assert.ok(!it.find('이름 바꾸기').isDisabled);
});

test('승인을 기다리는 계획 때문에 거부되면 담당은 남고 서버의 글을 그대로 보인다', async () => {
  const it = await opened(4);
  await it.press('담당 지우기');
  const text = await it.confirm();
  assert.ok(text.includes(PENDING));
  assert.match(text, /글 담당 · 규칙 0 · 사실 25/);
  assert.equal(own.controls.some((item) => item.is === 'AlertDialog'), false);
});

test('파일을 읽지 못한 담당은 고치기와 지우기를 막고 까닭을 보인다. 경로 복사는 된다', async () => {
  const it = await opened(3);
  const text = it.draw();
  assert.match(text, /배송 담당 배송 추적 파일 경로 복사 담당 파일을 읽지 못해[^]*고치거나 지울 수도 없습니다/);
  assert.equal(text.split(LOCKED).length, 2, '까닭은 한 번만 보인다');
  assert.ok(it.find('이름 바꾸기').isDisabled && it.find('담당 지우기').isDisabled);
  assert.ok(!it.find('파일 경로 복사', 2).isDisabled);
  assert.doesNotMatch(text, /배송 담당 · 규칙 0|아직 기억이 없습니다/);
});

test('찾기: 맞는 기억만 펼쳐 보이고, 지우면 전대로 접힌다. 긴 목록은 나누어 보인다', async () => {
  const it = await opened();
  const text = it.type('담당이나 기억 찾기', '배송비 저장');
  assert.match(text, new RegExp(`▾ 주문 담당[^]*찾은 기억 1[^]*${FACT}`));
  assert.doesNotMatch(text, /할인은|결제 담당|글 담당/);
  assert.match(it.type('담당이나 기억 찾기', '블로그'), /▸ 글 담당/);
  assert.match(it.type('담당이나 기억 찾기', '없는 낱말'), /찾는 담당이나 기억이 없습니다/);
  assert.match(it.type('담당이나 기억 찾기', ''), /▸ 주문 담당[^]*▸ 글 담당/);
  const long = (await opened(4)).draw();
  assert.match(long, /20번째 사실[^]*5개 더 보기/);
  assert.doesNotMatch(long, /21번째/);
});

test('옛 허브: 전처럼 읽을 수 있고, 고치는 단추 대신 재시작하라고 알린다', async () => {
  await prepare();
  const it = start({ open: [1] });
  it.hub.isOld = true;
  await it.read();
  const text = it.draw();
  assert.match(text, /허브를 재시작하면 여기서 고치고 지울 수 있습니다/);
  assert.ok(text.includes(RULE));
  assert.deepEqual([...new Set(own.controls.filter((item) => item.is === 'Button').map((item) => item.label))], ['파일 경로 복사']);
  assert.match(it.draw({ list: null }), /읽는 중/);
  assert.match(it.draw({ list: null, error: '서버 오류' }), /읽지 못했습니다: 서버 오류 다시 읽기/);
});

test('지운 목록의 주소가 없으면 빈 것으로 보고, 다른 오류는 까닭을 알린다', async (t) => {
  await prepare();
  const { fetch } = globalThis;
  t.after(() => { globalThis.fetch = fetch; });
  const answer = (make) => { globalThis.fetch = async () => make(); return page.readRemoved(); };
  assert.deepEqual(await answer(() => Response.json({ error: '없는 주소입니다' }, { status: 404 })), { memories: [], agents: [] });
  assert.deepEqual(await answer(() => Response.json([])), { memories: [], agents: [] }, '모양이 달라도 설정 화면이 깨지지 않는다');
  await assert.rejects(answer(() => Response.json({ error: '서버 오류가 났습니다' }, { status: 500 })), /^Error: 서버 오류가 났습니다$/);
});

const [,, pictures] = process.argv;
if (pictures) test('넓은 창과 좁은 창에서 가짜 응답으로 눌러 본다', () => look(path.resolve(pictures)));

// ── 가짜 서버 ──
async function serve(dist) {
  const hub = fakeProfiles();
  const state = () => ({
    projects: PROJECTS.map((project) => ({ ...project, isHub: false, moving: 0, missing: false, codegraph: false })), removed: [], agents: hub.agents.map(({ id, projectId, name, area }) => ({ id, projectId, name, area, paths: [], model: null })), tools: [], issues: [], todos: [], models: [], usage: [], limits: [], guard: null,
    roles: { owner: null, lead: null, worker: null, verifier: 'off' }, settings: { notify: { card: true, browser: false, sound: false }, shortcuts: {} },
    logins: {}, version: '0.1.0', update: { state: 'latest', at: null, last: null, notes: null }, restartNeeded: null,
  });
  const files = pageServer({ dir: dist });
  const server = http.createServer(async (request, response) => {
    const { pathname } = new URL(request.url, 'http://127.0.0.1');
    const route = pathname.replace(/^\/api/, '');
    const send = (status, value) => { response.writeHead(status, { 'content-type': 'application/json' }); response.end(JSON.stringify(value)); };
    if (route === '/events') { response.writeHead(200, { 'content-type': 'text/event-stream' }); response.write('event: hello\ndata: {"build":"1"}\n\n'); return; }
    if (route === '/state') { send(200, state()); return; }
    if (route === '/cleanup') { send(200, { issues: [], days: 30, bytes: 0, busy: false }); return; }
    if (/^\/(profiles|agents)/.test(route)) {
      if (request.method === 'GET') { const value = hub.get(route); send(value ? 200 : 404, value ?? { error: '없는 주소입니다' }); return; }
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      try { send(200, hub.post(route, JSON.parse(Buffer.concat(chunks)))); } catch (error) { send(400, { error: error.message }); }
      return;
    }
    if (route === '/backups' || route.endsWith('/copies')) { send(404, { error: '없는 주소입니다' }); return; }
    if (pathname.startsWith('/api/')) { send(200, []); return; }
    files(pathname, response, null);
  });
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  return Object.assign(hub, { url: `http://127.0.0.1:${server.address().port}/#/settings`, close: () => { server.closeAllConnections(); server.close(); } });
}

// ── 눌러 보기 ── 넓은 창과 좁은 창은 서버와 브라우저를 따로 두고 함께 돈다
const SCREENS = [['넓은 창', 1400, 1100, false], ['좁은 창', 390, 844, true]];
const WALK_MS = 45_000; // 보통 20초면 끝난다. 브라우저가 답하지 않을 때 어디서 멈췄는지 바로 알린다
async function look(folder) {
  fs.mkdirSync(folder, { recursive: true });
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'pgah-profiles-screen-'));
  try {
    const dist = path.join(base, 'dist');
    await promisify(execFile)(process.execPath, [path.join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js'), 'build', 'web', '--outDir', dist, '--emptyOutDir', '--logLevel', 'warn'], { cwd: ROOT, windowsHide: true, timeout: 120_000 });
    const ends = await Promise.allSettled(SCREENS.map(async (screen, index) => {
      const hub = await serve(dist);
      let browser = null;
      let timer = null;
      try {
        browser = await openBrowser(path.join(base, `edge-${index}`));
        const limit = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`${screen[0]}: ${WALK_MS / 1000}초 안에 끝나지 않음. 마지막 화면: ${hub.last}`)), WALK_MS); });
        await Promise.race([walk(hub, browser, folder, ...screen), limit]);
      } finally { clearTimeout(timer); await shut(browser, path.join(base, `edge-${index}`)); hub.close(); }
    }));
    const failed = ends.filter((end) => end.reason).map((end) => end.reason);
    if (failed.length) throw new AggregateError(failed, failed.map((error) => error.stack).join('\n\n'));
  } finally {
    await until(() => SCREENS.every((_, index) => !fs.existsSync(path.join(base, `edge-${index}`, 'lockfile'))), '브라우저가 꺼짐', 8000).catch(() => {});
    clear(base);
    if (fs.existsSync(base)) console.error(`브라우저가 잡고 있어 지우지 못한 임시 폴더: ${base}`);
  }
}
// PC 가 붐비면 브라우저가 끄라는 말에 1분 넘게 답하지 않는다. 잠깐 기다려 보고, 이 시험의 폴더에 적힌 포트를 연 브라우저만 직접 끈다
async function shut(browser, folder) {
  if (!browser) return;
  const [port] = fs.readFileSync(path.join(folder, 'DevToolsActivePort'), 'utf8').split('\n');
  const closing = browser.close();
  if (await Promise.race([closing.then(() => true), sleep(3000)]) === true) return;
  const { stdout } = await promisify(execFile)('netstat', ['-ano', '-p', 'tcp'], { windowsHide: true, timeout: 10_000 }).catch(() => ({ stdout: '' }));
  const [, pid] = new RegExp(`127\\.0\\.0\\.1:${port}\\s+0\\.0\\.0\\.0:0\\s+\\S+\\s+(\\d+)`).exec(stdout) ?? [];
  if (pid) try { process.kill(Number(pid)); } catch { /* 그사이 스스로 꺼졌다 */ }
  await closing;
}
// 브라우저가 늦게 놓는 파일이 하나라도 있으면 통째로 지우기는 오래 기다리다 오류로 끝나 눌러 본 결과를 가린다. 지울 수 있는 것만 지운다
function clear(folder) {
  const quietly = (work) => { try { return work(); } catch { return []; } };
  for (const item of quietly(() => fs.readdirSync(folder, { withFileTypes: true }))) { const full = path.join(folder, item.name); if (item.isDirectory()) clear(full); else quietly(() => fs.unlinkSync(full)); }
  quietly(() => fs.rmdirSync(folder));
}

async function walk(hub, browser, folder, label, width, height, mobile) {
  const text = () => browser.run("document.querySelector('.profiles')?.innerText ?? ''");
  const sees = (isRight, what) => until(async () => isRight(await text()), what, 8000).catch(async (error) => { throw new Error(`${label}: ${error.message}\n--- 상자 ---\n${await text()}\n--- 화면 오류 ---\n${browser.errors.join('\n')}`); });
  const has = (words) => sees((all) => all.includes(words), `있음: ${words}`);
  const hasNot = (words) => sees((all) => !all.includes(words), `없음: ${words}`);
  // 칸을 넘는 것이 없는지 함께 본다. at 이 있으면 그 글이 든 줄을 가운데에 둔다
  const shot = async (name, at = null) => {
    hub.last = name;
    const spills = await browser.run("(() => { const own = document.querySelector('.profiles'); const edge = own.getBoundingClientRect(); return [...own.querySelectorAll('*')].filter((item) => { if (item.closest('dialog')) return false; const box = item.getBoundingClientRect(); return box.width > 1 && (box.right > edge.right + 1 || box.left < edge.left - 1); }).map((item) => item.className + ' ' + item.innerText?.slice(0, 40)); })()");
    assert.deepEqual(spills, [], `${label}: 칸을 넘음`);
    await browser.run(`(() => { const box = document.querySelector('.profiles'); const at = ${JSON.stringify(at)}; ([...box.querySelectorAll('li, .form')].find((item) => at && item.textContent.includes(at)) ?? box).scrollIntoView({ block: at ? 'center' : 'start' }); })()`);
    await sleep(300); await browser.shot(path.join(folder, `${label}-${name}.png`));
  };
  // 이름이 같은 단추가 줄마다 있어 aria-label 로 찾아 진짜로 누른다. 휴대폰에서는 위에 뜬 알림이 가릴 수 있어 먼저 닫는다
  const pressNamed = async (name) => {
    const at = await until(() => browser.run(`(() => { const button = document.querySelector('.profiles button[aria-label=' + ${JSON.stringify(JSON.stringify(name))} + ']:not(:disabled)'); if (!button) return null; button.scrollIntoView({ block: 'center' }); const box = button.getBoundingClientRect(); const at = { x: box.x + box.width / 2, y: box.y + box.height / 2 }; return button.contains(document.elementFromPoint(at.x, at.y)) ? at : null; })()`), `누를 수 있는 단추: ${name}`, 8000);
    for (const type of ['mousePressed', 'mouseReleased']) await browser.send('Input.dispatchMouseEvent', { type, ...at, button: 'left', clickCount: 1 });
  };
  const type = async (words) => {
    await until(() => browser.run("document.activeElement?.matches('.profiles textarea, .profiles .form input')"), '초점이 글칸으로 감', 8000);
    await browser.run('document.activeElement.select()'); await browser.send('Input.insertText', { text: words });
  };
  const key = async (name, code) => { for (const kind of ['rawKeyDown', 'keyUp']) await browser.send('Input.dispatchKeyEvent', { type: kind, key: name, code: name, windowsVirtualKeyCode: code }); };
  const focused = () => browser.run("document.activeElement?.getAttribute('aria-label') ?? document.activeElement?.innerText ?? ''");
  await browser.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile });
  await browser.send('Emulation.setTouchEmulationEnabled', { enabled: mobile });
  // 알림은 몇 초 뒤 사라져 PC 가 붐비면 놓칠 수 있다. 뜬 것을 화면 안에서 모두 적어 두고 본다
  await browser.send('Page.addScriptToEvaluateOnNewDocument', { source: "window.told = []; new MutationObserver(() => { for (const { innerText } of document.querySelectorAll('.toasts .box')) if (!window.told.includes(innerText)) window.told.push(innerText); }).observe(document, { childList: true, subtree: true, characterData: true });" });
  const told = (words) => until(() => browser.run(`window.told.some((item) => item.includes(${JSON.stringify(words)}))`), `알림: ${words}`, 10_000).catch(async (error) => { throw new Error(`${label}: ${error.message}\n--- 뜬 알림 ---\n${await browser.run('window.told.join("\\n")')}\n--- 상자 ---\n${await text()}`); });
  await browser.open(hub.url);

  await has('주문 담당'); await shot('1-접힌 목록');
  const unfold = (name) => browser.run(`[...document.querySelectorAll('.profiles .fold')].find((item) => item.innerText.includes(${JSON.stringify(name)})).click()`);
  await unfold('주문 담당'); await has(RULE); await shot('2-펼친 담당');

  await pressNamed(`고치기: ${RULE}`);
  await type('거부될 글'); await browser.press('저장');
  await has('이미 있는 기억과 같습니다');
  assert.equal(await browser.run("document.querySelector('.profiles textarea').value"), '거부될 글');
  await shot('3-거부됨', '이미 있는 기억');
  // 다른 화면에 다녀와도 쓰던 글이 남는다
  await browser.run("location.hash = '#/usage'"); await until(() => browser.run("!document.querySelector('.profiles')"), '다른 화면', 8000);
  await browser.run("location.hash = '#/settings'");
  await until(() => browser.run("document.querySelector('.profiles textarea')?.value === '거부될 글'"), '돌아오면 쓰던 글이 있음', 8000);
  await key('Escape', 27); await hasNot('이미 있는 기억');
  assert.equal(await focused(), `고치기: ${RULE}`, '그만두면 누르던 단추로 초점이 돌아간다');
  await pressNamed(`고치기: ${RULE}`); await type('할인은 주문에서 계산한다'); await browser.press('저장');
  await has('할인은 주문에서 계산한다'); await hasNot(RULE);
  await told('기억을 고쳤습니다');
  await until(async () => (await focused()).includes('주문 담당'), '저장하면 초점이 담당 이름으로 감', 8000);

  await pressNamed(`고치기: ${SHARED}`); await type('금액은 센트로 적는다');
  await has('누구의 기억을 고칠까요?'); await shot('4-함께 갖는 기억 고치기', '누구의 기억을');
  await browser.press('함께 갖는 담당 모두'); await told(LATER);
  assert.ok([1, 2].every((id) => textsOf(hub, id).includes('금액은 센트로 적는다')));
  await pressNamed('지우기: 금액은 센트로 적는다'); await has('누구에게서 지울까요?');
  await until(async () => (await focused()) === '이 담당만', '초점이 고르는 단추로 감', 8000);
  await shot('5-함께 갖는 기억 지우기', '누구에게서');
  await key('Tab', 9); await key('Tab', 9); assert.equal(await focused(), '그만두기'); // 자판만으로 고를 수 있다
  await browser.press('이 담당만'); await hasNot('함께 갖는 담당: 결제 담당');
  assert.ok(textsOf(hub, 2).includes('금액은 센트로 적는다'));

  await pressNamed(`지우기: ${FACT}`); await hasNot(FACT);
  await told('기억을 지웠습니다'); await shot('6-지운 뒤 알림');
  await browser.press('되돌리기'); await has(FACT);
  await told('기억을 되돌렸습니다');

  await browser.press('이름 바꾸기'); await type('장바구니'); await shot('7-이름 바꾸기', '저절로 붙습니다'); await key('Enter', 13);
  await has('장바구니 담당');
  await browser.press('담당 지우기'); await browser.shows('장바구니 담당을 지울까요?'); await sleep(400);
  await browser.shot(path.join(folder, `${label}-8-담당 지우기 확인.png`));
  await browser.run("[...document.querySelectorAll('dialog[open] button')].find((item) => item.innerText.trim() === '담당 지우기').click()");
  await told('담당을 지웠습니다'); await hasNot('장바구니와 주문');
  await browser.open('about:blank'); await browser.open(hub.url); // 알림이 사라진 나중에도 되돌린다
  await has('지운 담당과 기억 2개'); await browser.press('지운 담당과 기억 2개'); await has('규칙 1 · 사실 2'); await shot('9-지운 것', '지움');
  await browser.run("document.querySelector('.gone-list').scrollIntoView({ block: 'center' })"); await sleep(200); await browser.shot(path.join(folder, `${label}-9-지운 것.png`));
  await pressNamed('되돌리기: 장바구니 담당'); await has('장바구니와 주문');
  assert.deepEqual(textsOf(hub, 1).length, 3);

  await unfold('결제 담당'); await has('맡은 일 2개가 끝나지 않아'); await unfold('배송 담당'); await shot('10-막힌 담당');
  await browser.run("document.querySelector('.profiles input').focus()"); await browser.send('Input.insertText', { text: '글쓰기 21번째' });
  await has('찾은 기억 1'); await hasNot('결제 담당'); await shot('11-찾기');
  assert.deepEqual(browser.errors, []);
}
