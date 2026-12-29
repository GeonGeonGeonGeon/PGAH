// 밖에서 들어오기: 일회용 코드로 등록한 기기만 들어온다. 진짜 서버에 Tailscale 이 전달하는 모양 그대로 보낸다.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { describe, test } from 'node:test';
import { Devices, parseAddress } from '../server/api/devices.js';
import { Store } from '../server/store/db.js';
import { makeLab, sleep, until } from './lab.js';
import { OWNER } from './scripts.js';

const HOST = 'pgah.tail1234.ts.net';
const ADDRESS = `https://${HOST}`;
// Tailscale 이 전달할 때 늘 새로 적는 머리말
const passed = (host = HOST) => ({ host, 'x-forwarded-host': host, 'x-forwarded-proto': 'https', 'x-forwarded-for': '100.64.0.9' });
const DENIED = { status: 401, body: { error: '등록하지 않은 기기입니다', pair: true } };

// fetch 는 Host 를 바꿀 수 없어 직접 보낸다. 흘려 받는 것(실시간 알림)은 seen 에 쌓이고 끊기면 closed 가 참이 된다
function send(port, route, { method = 'GET', headers = {}, body, stream = false } = {}) {
  return new Promise((resolve, reject) => {
    const request = http.request({ host: '127.0.0.1', port, path: route, method, agent: false, headers: { ...(body && { 'content-type': 'application/json' }), ...headers } }, (response) => {
      const answer = { status: response.statusCode, headers: response.headers, seen: '', closed: false, close: () => request.destroy() };
      const finish = () => { answer.closed = true; try { answer.body = JSON.parse(answer.seen); } catch { answer.body = answer.seen; } resolve(answer); };
      response.setEncoding('utf8');
      response.on('data', (chunk) => { answer.seen += chunk; });
      response.on('error', () => {});
      response.on('close', finish);
      if (stream) resolve(answer);
    });
    request.on('error', reject);
    request.end(body && JSON.stringify(body));
  });
}
function phone(lab) {
  const device = { cookie: null };
  device.go = (route, body, options = {}) => send(lab.port, route, { method: body ? 'POST' : 'GET', body, ...options, headers: { ...passed(), ...(body && { origin: ADDRESS }), ...(device.cookie && { cookie: device.cookie }), ...options.headers } });
  device.pair = async (code, name = '내 휴대폰') => {
    const answer = await device.go('/api/pair', { code, name });
    if (answer.status === 200) device.cookie = answer.headers['set-cookie'][0].split(';')[0];
    return answer;
  };
  return device;
}
const brief = ({ status, body }) => ({ status, body });
const makeCode = async (lab) => (await lab.api('/api/devices/code', {})).code;
const script = (lab, args, env = {}) => {
  const { HUB_RUN_DIR, NODE_TEST_CONTEXT, ...rest } = process.env; // 허브가 띄운 AI 가 이 시험을 돌려도 사용자가 부른 것처럼 한다
  const { status, stdout, stderr } = spawnSync(process.execPath, [path.join(import.meta.dirname, '..', 'scripts', 'pair.js'), ...args], { encoding: 'utf8', env: { ...rest, HUB_DATA: lab.data, HUB_PORT: String(lab.port), ...env } });
  return { status, text: stdout + stderr };
};

test('켜지 않으면 바깥 주소로는 아무것도 열리지 않고 이 PC 에서는 그대로 쓴다', { timeout: 60_000 }, async (t) => {
  const lab = await makeLab(t);
  for (const route of ['/', '/api/state', '/health', '/assets/a.js']) assert.equal((await send(lab.port, route, { headers: passed() })).status, 403, route);
  assert.equal((await send(lab.port, '/api/pair', { method: 'POST', headers: passed(), body: { code: 'A' } })).status, 403);
  // 전달된 요청이 이 PC 의 주소라고 속여도 열쇠를 주지 않는다
  const fake = await send(lab.port, '/', { headers: passed(`127.0.0.1:${lab.port}`) });
  assert.deepEqual([fake.status, fake.headers['set-cookie']], [403, undefined]);
  assert.match((await fetch(lab.url)).headers.get('set-cookie'), new RegExp(`^hub-key=${lab.key};`));
  assert.deepEqual(await lab.api('/api/devices'), []);
  await assert.rejects(lab.api('/api/devices/code', {}), /외부 접속이 꺼져 있습니다/);
});

test('등록 안 된 기기는 화면의 껍데기 말고는 아무것도 못 받는다', { timeout: 60_000 }, async (t) => {
  const lab = await makeLab(t, { config: { remote: ADDRESS } });
  const page = await send(lab.port, '/', { headers: passed() });
  assert.deepEqual([page.status, page.headers['set-cookie']], [200, undefined], '열쇠를 심지 않는다');
  assert.ok(!page.seen.includes(lab.key));

  const own = { cookie: `hub-key=${lab.key}`, 'x-hub-key': lab.key };
  const wrong = { cookie: '__Host-hub-device=abc' };
  for (const headers of [{}, own, wrong]) {
    for (const route of ['/api/state', '/api/events', '/api/devices', '/api/issues', '/api/system/code', '/api/remote', '/api/없음']) {
      assert.deepEqual(brief(await send(lab.port, encodeURI(route), { headers: { ...passed(), ...headers } })), DENIED, route);
    }
    for (const route of ['/api/devices/code', '/api/issues', '/api/approvals/1', '/api/system/stop', '/api/uploads?name=a', '/api/remote']) {
      assert.deepEqual(brief(await send(lab.port, route, { method: 'POST', body: {}, headers: { ...passed(), ...headers } })), DENIED, route);
    }
    assert.deepEqual(brief(await send(lab.port, '/api/devices/1', { method: 'DELETE', headers: { ...passed(), ...headers } })), DENIED);
  }
  assert.equal((await send(lab.port, '/health', { headers: passed() })).status, 404);
  for (const route of ['/agent/tool', '/agent/confirm', '/agent/detach']) assert.equal((await send(lab.port, route, { method: 'POST', body: {}, headers: passed() })).status, 404, route);

  // 전달 표시가 없어도 바깥 주소면 바깥이다
  assert.deepEqual(brief(await send(lab.port, '/api/state', { headers: { host: HOST, ...own } })), DENIED);
  // 다른 주소, 이 PC 라고 속인 주소, 다른 출처, 공개 인터넷(funnel)
  const refused = [
    passed('evil.example'), passed(`other.tail1234.ts.net`), passed(`${HOST}:8443`), passed(`127.0.0.1:${lab.port}`), passed(`localhost:${lab.port}`),
    { host: `127.0.0.1:${lab.port}`, 'x-forwarded-for': '100.64.0.9' }, { host: `127.0.0.1:${lab.port}`, forwarded: 'for=100.64.0.9' }, { host: `127.0.0.1:${lab.port}`, 'tailscale-user-login': 'a' },
    { ...passed(), origin: 'https://evil.example' }, { ...passed(), origin: `http://${HOST}` }, { ...passed(), origin: `http://127.0.0.1:${lab.port}` },
    { ...passed(), 'tailscale-funnel-request': '?1' }, { host: `127.0.0.1:${lab.port}`, origin: ADDRESS },
  ];
  for (const headers of refused) for (const route of ['/', '/api/state']) {
    const answer = await send(lab.port, route, { headers: { ...own, ...headers } });
    assert.deepEqual([answer.status, answer.headers['set-cookie']], [403, undefined], JSON.stringify(headers));
  }
  // 이 PC 에서 쓰던 방식은 그대로다
  assert.equal((await fetch(`${lab.url}/api/state`, { headers: { cookie: `hub-key=${lab.key}` } })).status, 200);
  assert.equal((await fetch(`${lab.url}/health`)).status, 200);
});

test('코드는 한 번만, 맞게 넣었을 때만 쓸 수 있고 여러 번 틀리면 막힌다', { timeout: 60_000 }, async (t) => {
  const lab = await makeLab(t, { config: { remote: ADDRESS } });
  const mine = phone(lab);
  assert.equal((await mine.pair('AAAA-AAAA')).status, 400, '만든 코드가 없다');
  const code = await makeCode(lab);
  assert.equal((await mine.go('/api/pair', { code: 'x'.repeat(5000) })).status, 413);
  assert.equal((await mine.go('/api/pair', { code }, { headers: { origin: 'https://evil.example' } })).status, 403);
  const paired = await mine.pair(code.toLowerCase().replace('-', ' '));
  assert.deepEqual(brief(paired), { status: 200, body: { ok: true } });
  assert.match(paired.headers['set-cookie'][0], /^__Host-hub-device=[\w-]{43}; Path=\/; HttpOnly; Secure; SameSite=Strict; Max-Age=\d+$/);
  const other = phone(lab);
  assert.equal((await other.pair(code)).status, 400, '쓴 코드');
  assert.deepEqual(brief(await other.go('/api/state')), DENIED);

  const next = await makeCode(lab);
  for (let n = 0; n < 5; n += 1) assert.equal((await other.pair('AAAA-AAAA')).status, 400);
  assert.equal((await other.pair(next)).status, 429, '여러 번 틀리면 맞는 코드도 막힌다');
  const old = await makeCode(lab);
  const fresh = await makeCode(lab);
  assert.equal((await other.pair(old)).status, 400, '새로 만들면 앞의 코드는 끝난다');
  assert.equal((await other.pair(fresh)).status, 200);

  // 열쇠 원문은 어디에도 남지 않는다
  const rows = JSON.stringify(lab.db('SELECT * FROM devices'));
  for (const device of [mine, other]) assert.ok(!rows.includes(device.cookie.split('=')[1]));
  await assert.rejects(lab.api('/api/pair', { code: 'A' }), /등록하지 않아도 됩니다/);
});

test('시간이 지난 코드는 쓸 수 없고, 주소는 Tailscale 의 HTTPS 주소만 받는다', (t) => {
  const store = new Store(':memory:');
  t.after(() => store.close());
  let clock = 1_000_000;
  const devices = new Devices({ store, address: ADDRESS, now: () => clock });
  const { code, expiresAt } = devices.makeCode();
  assert.equal(expiresAt, clock + 600_000);
  clock = expiresAt;
  assert.throws(() => devices.pair({ code }), { status: 400 });
  assert.deepEqual(devices.list(null), []);
  const late = devices.makeCode();
  clock = late.expiresAt - 1;
  assert.match(devices.pair({ code: late.code }), /^__Host-hub-device=/);
  assert.equal(devices.list(null)[0].name, '새 기기');

  assert.deepEqual([parseAddress(''), parseAddress(undefined), parseAddress(`${ADDRESS}/`).origin, parseAddress(`${ADDRESS}:8443`).host], [null, null, ADDRESS, `${HOST}:8443`]);
  for (const bad of [`http://${HOST}`, HOST, 'https://example.com', 'https://127.0.0.1', 'https://localhost:4327', `${ADDRESS}/a`, `https://a@${HOST}`, 'https://evil.example/.ts.net', 'https://ts.net']) assert.throws(() => parseAddress(bad), /꼴이어야/, bad);
  const said = [];
  assert.equal(new Devices({ store, address: 'http://bad', log: (error) => said.push(error) }).address, null);
  assert.equal(said.length, 1, '틀린 설정이면 알리고 닫아 둔 채로 켠다');
});

test('등록한 기기는 읽고, 말하고, 승인하고, 실시간 알림을 받다가 해제하면 바로 끊긴다', { timeout: 90_000 }, async (t) => {
  const lab = await makeLab(t, { config: { remote: ADDRESS }, script: `${OWNER.replace('export async function owner', 'async function finish')}
export async function owner(api) {
  if (/\\[보고 #|\\[취소 #/.test(api.prompt)) return void await finish(api);
  if (!/이대로 진행/.test(api.prompt)) {
    await api.tool('save_issue', { title: '시험', level: 'L2', levelReason: '위험', rules: [{ kind: 'must', text: '고친다' }] });
    await api.tool('propose_plan', { level: 'L2', reason: '위험', text: '계획', risk: '잠깐 안 될 수 있습니다', assignments: [job('화면', ['src'])] });
  }
}
export async function lead(api) { await api.tool('report', done('끝')); }` });
  await lab.setup();
  const mine = phone(lab);
  const other = phone(lab);
  assert.equal((await mine.pair(await makeCode(lab))).status, 200);
  assert.equal((await other.pair((await mine.go('/api/devices/code', {})).body.code, '태블릿')).status, 200, '등록한 기기에서 만든 코드로도 들어온다');

  const page = await mine.go('/');
  assert.equal(page.headers['set-cookie'][0].split(';')[0], mine.cookie, '화면을 열면 제 열쇠의 기한만 늘어난다');
  assert.equal((await mine.go('/api/state')).status, 200);
  assert.equal((await mine.go('/health')).status, 404, '등록해도 안쪽 주소는 밖으로 열리지 않는다');
  assert.equal((await mine.go('/agent/tool', {})).status, 404);
  assert.equal((await mine.go('/api/remote', { address: '' })).status, 404);
  assert.equal((await mine.go('/api/state', null, { headers: { origin: 'https://evil.example' } })).status, 403);
  // 기기의 열쇠는 안쪽 주소에서는 쓸모가 없다
  assert.equal((await fetch(`${lab.url}/api/state`, { headers: { cookie: mine.cookie } })).status, 401);

  const events = await mine.go('/api/events', null, { stream: true });
  const others = await other.go('/api/events', null, { stream: true });
  t.after(() => { events.close(); others.close(); });
  await until(() => /event: hello/.test(events.seen) && /event: hello/.test(others.seen), '인사');

  const { body: { id } } = await mine.go('/api/issues', { projectId: lab.projectId, text: '해 줘' });
  await until(() => new RegExp(`event: change\\ndata: .*\\b${id}\\b`).test(events.seen), '바뀜 알림');
  const plan = await until(async () => (await mine.go(`/api/issues/${id}`)).body.approvals.find((item) => item.kind === 'plan'), '승인할 계획', 10_000);
  assert.equal((await mine.go(`/api/approvals/${plan.id}`, { approve: true })).status, 200);
  await lab.waitFor(id, '오너', 'reported');
  assert.equal((await mine.go(`/api/issues/${id}/messages`, { text: '하나 더' })).status, 200);
  assert.ok((await mine.go(`/api/issues/${id}`)).body.messages.some((message) => message.sender === 'user' && message.text === '하나 더'));

  const { body: list } = await mine.go('/api/devices');
  assert.deepEqual(list.map((item) => [Object.keys(item).join(), item.name, item.current]), [['id,name,createdAt,lastSeenAt,current', '내 휴대폰', true], ['id,name,createdAt,lastSeenAt,current', '태블릿', false]]);
  assert.ok(list.every((item) => item.createdAt > 0 && item.lastSeenAt >= item.createdAt));

  // 다른 기기를 해제하면 그 기기의 알림만 끊긴다
  assert.deepEqual(brief(await mine.go(`/api/devices/${list[1].id}`, null, { method: 'DELETE', headers: { origin: ADDRESS } })), { status: 200, body: { ok: true } });
  await until(() => others.closed, '해제한 기기의 알림이 끊김', 2000);
  assert.deepEqual(brief(await other.go('/api/state')), DENIED);
  assert.deepEqual(brief(await other.go('/api/events')), DENIED);
  assert.equal((await other.go('/')).headers['set-cookie'], undefined);
  await sleep(100);
  assert.equal(events.closed, false);
  assert.equal((await mine.go(`/api/devices/${list[1].id}`, null, { method: 'DELETE' })).status, 404);
  // 자기를 해제하면 답은 받고 끊긴다
  assert.equal((await mine.go(`/api/devices/${list[0].id}`, null, { method: 'DELETE' })).status, 200);
  await until(() => events.closed, '자기 알림이 끊김', 2000);
  assert.deepEqual(brief(await mine.go('/api/state')), DENIED);
  assert.deepEqual(await lab.api('/api/devices'), []);
  assert.ok(!/Error/.test(lab.stderr), lab.stderr);
});

test('서버에서 명령으로 켜고, 코드를 만들고, 끈다', { timeout: 90_000 }, async (t) => {
  const lab = await makeLab(t);
  assert.match(script(lab, []).text, /외부 접속이 꺼져 있습니다/);
  assert.deepEqual([script(lab, ['https://example.com']).status, (await send(lab.port, '/', { headers: passed() })).status], [1, 403]);
  assert.match(script(lab, [ADDRESS], { HUB_RUN_DIR: lab.data }).text, /사용자가 직접 합니다/, '허브가 띄운 AI 는 못 쓴다');
  const on = script(lab, [ADDRESS]);
  assert.equal(on.status, 0, on.text);
  assert.ok(on.text.includes(ADDRESS) && on.text.includes(`tailscale serve --bg ${lab.port}`));
  const codeIn = (text) => /^ {4}(\S+)$/m.exec(text)[1];
  const mine = phone(lab);
  assert.equal((await mine.pair(codeIn(on.text))).status, 200, '다시 켜지 않아도 바로 된다');

  // 껐다 켜도 설정과 등록이 남고, 다른 설정은 그대로다
  await lab.down();
  assert.match(script(lab, []).text, /꺼져 있습니다/);
  await lab.up();
  assert.equal((await mine.go('/api/state')).status, 200);
  assert.deepEqual(lab.db("SELECT value_json FROM settings WHERE key = 'config'").map(({ value }) => [value.remote, value.tickMs]), [[ADDRESS, 200]]);
  assert.match(script(lab, ['--list']).text, /^1 · 내 휴대폰/);

  const second = phone(lab);
  assert.equal((await second.pair(codeIn(script(lab, []).text), '둘째')).status, 200);
  assert.equal(script(lab, ['--remove', '1']).status, 0);
  assert.deepEqual(brief(await mine.go('/api/state')), DENIED);

  const events = await second.go('/api/events', null, { stream: true });
  t.after(() => events.close());
  assert.equal(script(lab, ['--off']).status, 0);
  await until(() => events.closed, '끄면 이어진 것도 끊김', 2000);
  assert.equal((await second.go('/')).status, 403);
  assert.equal((await fetch(`${lab.url}/health`)).status, 200);
});

// ── 일부러 어긋나게 해 보기 ── 서로 다른 서버와 폴더를 쓰므로 함께 돌린다
// 적은 글 그대로 보낸다. http 모듈은 이상한 요청을 만들어 주지 않는다. rest 는 more 를 부를 때 보낸다
function raw(port, text, rest = null) {
  const socket = net.connect(port, '127.0.0.1');
  let seen = '';
  socket.setEncoding('utf8');
  socket.on('data', (chunk) => { seen += chunk; });
  socket.on('error', () => {});
  const done = new Promise((resolve) => { socket.on('close', () => resolve({ status: Number(/^HTTP\/1\.1 (\d+)/.exec(seen)?.[1] ?? 0), seen })); });
  socket.write(text);
  return { done, more: () => { if (!socket.destroyed) socket.write(rest); }, seen: () => seen };
}
const HEAD = `X-Forwarded-Host: ${HOST}\r\nX-Forwarded-Proto: https\r\nX-Forwarded-For: 100.64.0.9\r\nConnection: close\r\n`;

describe('일부러 어긋나게 해 보기', { concurrency: true }, () => {
test('주소와 머리말을 비틀어 보내도 등록 안 한 기기에는 자료와 열쇠가 나가지 않는다', { timeout: 120_000 }, async (t) => {
  const lab = await makeLab(t, { config: { remote: ADDRESS } });
  const inside = `127.0.0.1:${lab.port}`;
  const get = (target, hosts, more = '') => `GET ${target} HTTP/1.1\r\n${hosts.map((host) => `Host: ${host}\r\n`).join('')}Cookie: hub-key=${lab.key}\r\nX-Hub-Key: ${lab.key}\r\n${more}${HEAD}\r\n`;
  const targets = ['/api/state', '//api/state', '/%61pi/state', '/API/state', '/assets/../api/state', '/assets/%2e%2e/api/state', '/\\api\\state', '/api/state/', '/api/state;a', '/api/state?a=/assets/a.js', `http://${inside}/api/state`, `http://${HOST}/api/state`,
    '/%2e%2e%2f%2e%2e%2fconfig/defaults.json', '/..%5c..%5cconfig%5cdefaults.json', '/%2e%2e/%2e%2e/package.json', '/assets/..%2f..%2f..%2fpackage.json', '/C:%5cWindows%5cwin.ini', '/%00', '/%', '/agent%2ftool', '/health?a', '/%68ealth'];
  const cases = [
    ...targets.map((target) => get(target, [HOST])),
    ...[[inside, HOST], [HOST, inside], [`${HOST}, ${inside}`], [`${HOST}.`], [`${inside}@${HOST}`], [`${HOST}#${inside}`], [''], ['127.1'], [`[::1]:${lab.port}`]].map((hosts) => get('/api/state', hosts)),
    // 전달 표시의 이름을 비틀거나 값을 비운 것
    ...['x-forwarded-for:', 'X-FORWARDED-PROTO: http', 'Forwarded: ', 'Tailscale-Headers-Info: a', 'TAILSCALE-USER-LOGIN: '].map((line) => `GET / HTTP/1.1\r\nHost: ${inside}\r\n${line}\r\nConnection: close\r\n\r\n`),
    get('/api/state', [HOST], 'Upgrade: websocket\r\n'), get('/api/state', [HOST], 'X-Http-Method-Override: POST\r\n'),
    get('/api/state', [HOST]).replace('HTTP/1.1', 'HTTP/1.0'), get('/api/state', [HOST]).replace('GET', 'HEAD'), get('/api/state', [HOST]).replace('GET', 'OPTIONS'),
  ];
  const answers = await Promise.all(cases.map((text) => raw(lab.port, text).done));
  for (const [index, { status, seen }] of answers.entries()) {
    const what = `${cases[index].split('\r\n').slice(0, 2).join(' | ')} → ${seen.slice(0, 200)}`;
    assert.ok(status > 0 && status < 500, what);
    assert.ok(!seen.includes(lab.key) && !/set-cookie/i.test(seen), what);
    // 200 은 자료가 없는 화면의 껍데기뿐이다
    if (status === 200) assert.match(seen, /content-type: text\/html/i, what);
  }
  assert.equal(lab.stderr, '');
});

test('같은 코드를 한꺼번에 넣어도 하나만 되고, 틀린 코드를 한꺼번에 넣으면 막힌다', { timeout: 120_000 }, async (t) => {
  const lab = await makeLab(t, { config: { remote: ADDRESS } });
  const count = () => lab.db('SELECT count(*) AS n FROM devices')[0].n;
  for (let round = 1; round <= 5; round += 1) {
    const code = await makeCode(lab);
    const phones = Array.from({ length: 20 }, () => phone(lab));
    const answers = await Promise.all(phones.map((item, at) => item.pair(code, `기기 ${at}`)));
    assert.deepEqual(answers.map(({ status }) => status).sort(), [200, ...Array(19).fill(400)]);
    assert.equal(count(), round);
    const states = await Promise.all(phones.map((item) => item.go('/api/state')));
    assert.deepEqual(states.map(({ status }) => status).sort(), [200, ...Array(19).fill(401)]);
  }
  const code = await makeCode(lab);
  const other = phone(lab);
  const misses = await Promise.all(Array.from({ length: 40 }, () => other.pair('AAAA-AAAA')));
  assert.deepEqual([400, 429].map((status) => misses.filter((item) => item.status === status).length), [5, 35]);
  assert.equal((await other.pair(code)).status, 429);
  // 이상한 본문도 틀린 것으로만 센다
  await makeCode(lab);
  for (const body of ['null', '[]', '1', '"a"', '{"code":null}', '{"code":{"a":1}}', '{"code":[]}', '{"code":true}', '{"__proto__":{"code":"A"}}', '{', '\u0000']) {
    const { status } = await raw(lab.port, `POST /api/pair HTTP/1.1\r\nHost: ${HOST}\r\nContent-Length: ${Buffer.byteLength(body)}\r\n${HEAD}\r\n${body}`).done;
    assert.ok([400, 429].includes(status), `${body} → ${status}`);
  }
  assert.equal(count(), 5);
  assert.equal((await other.pair(await makeCode(lab), { a: 1 })).status, 200, '이름이 글이 아니어도 등록된다');
  assert.equal(lab.stderr, '');
});

test('보내는 도중에 해제하거나 끄면 그 요청은 일이 되지 않고, 열린 알림이 모두 끊긴다', { timeout: 120_000 }, async (t) => {
  const lab = await makeLab(t, { config: { remote: ADDRESS } });
  await lab.setup();
  const begin = async (name) => {
    const mine = phone(lab);
    assert.equal((await mine.pair(await makeCode(lab), name)).status, 200);
    const { id } = (await mine.go('/api/devices')).body.find((item) => item.current);
    const streams = await Promise.all(Array.from({ length: 4 }, () => mine.go('/api/events', null, { stream: true })));
    t.after(() => streams.forEach((item) => item.close()));
    await until(() => streams.every((item) => /event: hello/.test(item.seen)), '알림이 열림');
    const body = JSON.stringify({ projectId: lab.projectId, text: `${name} 이 보내다 만 말` });
    const half = (route, text) => raw(lab.port, `POST ${route} HTTP/1.1\r\nHost: ${HOST}\r\nOrigin: ${ADDRESS}\r\nCookie: ${mine.cookie}\r\nContent-Length: ${Buffer.byteLength(text)}\r\n${HEAD}\r\n${text.slice(0, 10)}`, text.slice(10));
    const halves = [half('/api/issues', body), half('/api/uploads?name=a.txt', 'a'.repeat(1000))];
    await sleep(300);
    return { mine, id, streams, halves };
  };
  const cut = async ({ mine, streams, halves }, status) => {
    for (const item of halves) item.more();
    for (const item of halves) assert.equal((await item.done).status, 0, '답 없이 끊긴다');
    await until(() => streams.every((item) => item.closed), '알림이 모두 끊김', 2000);
    const late = await Promise.all(Array.from({ length: 30 }, () => mine.go('/api/state')));
    assert.deepEqual([...new Set(late.map((item) => item.status))], [status]);
    assert.deepEqual(lab.db('SELECT id FROM issues'), []);
  };
  const first = await begin('해제할 것');
  // 해제와 함께 쏟아진 요청은 되거나 거절되거나 끊길 뿐 걸려 있지 않는다
  const flood = Array.from({ length: 40 }, () => first.mine.go('/api/state').then((item) => item.status, () => 0));
  assert.equal((await fetch(`${lab.url}/api/devices/${first.id}`, { method: 'DELETE', headers: { 'x-hub-key': lab.key } })).status, 200);
  assert.ok((await Promise.all(flood)).every((status) => [0, 200, 401].includes(status)));
  await cut(first, 401);
  const second = await begin('끌 것');
  await lab.api('/api/remote', { address: '' });
  await cut(second, 403);
  assert.equal((await fetch(lab.url)).status, 200);
  assert.ok(!/(Type|Reference|Range)Error|서버 오류/.test(lab.stderr), lab.stderr);
});

test('강제로 껐다 켜면 쓰던 코드는 못 쓰고, 등록과 해제는 그대로 남는다', { timeout: 120_000 }, async (t) => {
  const lab = await makeLab(t, { config: { remote: ADDRESS } });
  const [kept, gone, late] = [phone(lab), phone(lab), phone(lab)];
  await kept.pair(await makeCode(lab), '남을 것');
  await gone.pair(await makeCode(lab), '해제한 것');
  const [, { id }] = (await kept.go('/api/devices')).body;
  assert.equal((await kept.go(`/api/devices/${id}`, null, { method: 'DELETE' })).status, 200);
  const code = await makeCode(lab);
  await lab.down(); await lab.up();
  assert.equal((await late.pair(code)).status, 400);
  assert.equal((await kept.go('/api/state')).status, 200);
  assert.deepEqual(brief(await gone.go('/api/state')), DENIED);
  assert.equal((await late.pair(await makeCode(lab))).status, 200);
});

test('응답이 끊겨 같은 sendId 로 다시 보내면 한 번만 처리하고 처음의 답을 준다', { timeout: 120_000 }, async (t) => {
  const lab = await makeLab(t, { config: { remote: ADDRESS }, script: `${OWNER.replace('export async function owner', 'async function work')}
export async function owner(api) {
  if (/물어봐/.test(api.prompt)) return void await api.tool('ask_user', { questions: [{ text: '색은?', why: '모름', options: ['파랑', '빨강'] }] });
  await api.tool('report', { result: 'done', summary: '끝' });
}` });
  await lab.setup();
  const mine = phone(lab);
  await mine.pair(await makeCode(lab));
  const count = (table, where = '1') => lab.db(`SELECT count(*) AS n FROM ${table} WHERE ${where}`)[0].n;
  const said = (text) => count('messages', `sender = 'user' AND text = '${text}'`);
  const ask = (text, sendId) => mine.go('/api/issues', { projectId: lab.projectId, text, sendId });
  // 다 보내자마자 답을 받지 않고 끊는다
  const drop = (route, body) => {
    const text = JSON.stringify(body);
    const socket = net.connect(lab.port, '127.0.0.1');
    socket.on('error', () => {});
    socket.write(`POST ${route} HTTP/1.1\r\nHost: ${HOST}\r\nOrigin: ${ADDRESS}\r\nCookie: ${mine.cookie}\r\nContent-Type: application/json\r\nContent-Length: ${Buffer.byteLength(text)}\r\n${HEAD}\r\n${text}`, () => socket.destroy());
  };

  // 한꺼번에
  const first = randomUUID();
  const together = await Promise.all(Array.from({ length: 10 }, () => ask('한꺼번에', first)));
  const { id } = together[0].body;
  assert.deepEqual(together.map(brief), Array(10).fill({ status: 200, body: { id } }));
  assert.deepEqual([count('issues'), said('한꺼번에')], [1, 1]);
  const route = `/api/issues/${id}/messages`;
  const second = randomUUID();
  const words = await Promise.all(Array.from({ length: 10 }, () => mine.go(route, { text: '말', sendId: second })));
  assert.ok(words[0].status === 200 && words[0].body.id > 0);
  assert.deepEqual(words.map(brief), Array(10).fill(brief(words[0])));
  assert.equal(said('말'), 1);

  // 응답이 끊긴 뒤
  const [cutIssue, cutWord] = [randomUUID(), randomUUID()];
  drop('/api/issues', { projectId: lab.projectId, text: '끊긴 요청', sendId: cutIssue });
  drop(route, { text: '끊긴 말', sendId: cutWord });
  await until(() => said('끊긴 요청') && said('끊긴 말'), '끊겨도 받음');
  const resent = [await ask('끊긴 요청', cutIssue), await mine.go(route, { text: '끊긴 말', sendId: cutWord })].map(brief);
  assert.deepEqual(resent, [
    { status: 200, body: { id: lab.db("SELECT id FROM issues WHERE request = '끊긴 요청'")[0].id } },
    { status: 200, body: { id: lab.db("SELECT id FROM messages WHERE text = '끊긴 말'")[0].id } },
  ]);

  // 질문에 번호로 답한 말도 두 번 처리하지 않는다. 다시 처리하면 답이 아니라 새 말이 된다
  const { body: { id: asking } } = await ask('물어봐');
  await until(async () => (await mine.go(`/api/issues/${asking}`)).body.questions.length, '질문');
  const reply = { text: '1. 파랑', sendId: randomUUID() };
  const answers = [await mine.go(`/api/issues/${asking}/messages`, reply), await mine.go(`/api/issues/${asking}/messages`, reply)].map(brief);
  assert.deepEqual(answers, Array(2).fill({ status: 200, body: { answered: 1 } }));

  // 강제로 껐다 켠 뒤
  const before = [count('issues'), count('messages', "sender = 'user'")];
  await lab.down(); await lab.up();
  assert.deepEqual([await ask('한꺼번에', first), await mine.go(route, { text: '말', sendId: second }), await ask('끊긴 요청', cutIssue), await mine.go(route, { text: '끊긴 말', sendId: cutWord })].map(brief), [brief(together[0]), brief(words[0]), ...resent]);
  assert.deepEqual([count('issues'), count('messages', "sender = 'user'")], before);

  // 거부된 것은 적지 않아 고쳐서 다시 보낼 수 있다. 기록하지 못하면 문제도 만들지 않는다
  const again = randomUUID();
  assert.equal((await mine.go('/api/issues', { projectId: 999, text: '거부', sendId: again })).status, 400);
  assert.equal((await mine.go(route, { text: ' ', sendId: again })).status, 400);
  assert.deepEqual([(await ask('거부', again)).status, (await mine.go(route, { text: '고친 말', sendId: again })).status, said('거부'), said('고친 말')], [200, 200, 1, 1]);
  for (const sendId of ['', 'a', 1, {}]) assert.equal((await ask('이상한 것', sendId)).status, 400);
  assert.equal(lab.stderr, '');
  lab.db("CREATE TRIGGER broken BEFORE INSERT ON sends BEGIN SELECT RAISE(ABORT, '일부러'); END");
  const lost = randomUUID();
  assert.deepEqual([(await ask('반쪽', lost)).status, said('반쪽')], [500, 0]);
  lab.db('DROP TRIGGER broken');
  assert.deepEqual([(await ask('반쪽', lost)).status, said('반쪽')], [200, 1]);

  // sendId 가 없으면 전처럼 보낸 만큼 생긴다
  const plain = [await ask('그냥'), await ask('그냥'), await mine.go(route, { text: '그냥 말' }), await mine.go(route, { text: '그냥 말' })];
  assert.deepEqual([plain.map(({ status }) => status), said('그냥'), said('그냥 말')], [[200, 200, 200, 200], 2, 2]);
  assert.ok(plain[0].body.id !== plain[1].body.id && plain[2].body.id !== plain[3].body.id);

  // 30일이 지난 기록만 다음에 보낼 때 지운다
  const day = 24 * 60 * 60_000;
  lab.db('UPDATE sends SET created_at = ? WHERE send_id = ?', Date.now() - 31 * day, first);
  lab.db('UPDATE sends SET created_at = ? WHERE send_id = ?', Date.now() - 29 * day, second);
  await ask('새것', randomUUID());
  assert.deepEqual([count('sends', `send_id = '${first}'`), count('sends', `send_id = '${second}'`)], [0, 1]);
});

test('한도에 두 번 걸리고 그때마다 서버를 강제로 꺼도, 누르지 않고 같은 대화로 이어져 끝나는 것이 휴대폰에 보인다', { timeout: 300_000 }, async (t) => {
  // 충전 시각만으로 이어지는지 보려고 간격을 두고 해 보는 시험은 끈 것과 같게 한다
  const lab = await makeLab(t, { config: { remote: ADDRESS, limitProbeMs: 3_600_000 }, script: `${OWNER}
import fs from 'node:fs';
export async function lead(api) {
  const file = process.env.HUB_FAKE_SCRIPT + '.log';
  fs.appendFileSync(file, api.session + '\\n');
  api.say('하는 중');
  const turn = fs.readFileSync(file, 'utf8').trim().split('\\n').length;
  if (turn <= 2) api.limit(Date.now() + (turn === 1 ? 30000 : 10000)); // 처음 것은 바쁜 PC 에서도 충전 전에 다시 켜지게 넉넉히 둔다
  await api.tool('report', done('이어서 끝냄'));
}` });
  await lab.setup();
  const mine = phone(lab);
  await mine.pair(await makeCode(lab));
  const { body: { id } } = await mine.go('/api/issues', { projectId: lab.projectId, text: '해 줘' });
  const lead = async () => (await mine.go(`/api/issues/${id}`)).body.assignments.find((item) => item.name === '화면');
  const runs = () => lab.db('SELECT outcome, session_id, started_at, ended_at FROM runs WHERE assignment_id = 2 ORDER BY id');
  const waiting = async (n) => { await until(() => runs().length === n && runs()[n - 1].outcome === 'limit', `${n}번째 한도`, 90_000); return until(async () => { const item = await lead(); return item?.status === 'waiting_limit' && item; }, '기다림', 90_000); };
  // 기다리는 동안 껐다가, 충전되기 전에 켠다
  const first = await waiting(1);
  assert.ok(first.resetsAt > Date.now(), '충전 전이다');
  await lab.down(); await lab.up();
  assert.equal((await lead()).status, 'waiting_limit', '켜도 충전 전에는 기다린다');
  // 이번에는 충전된 뒤에 켠다
  const second = await waiting(2);
  await lab.down();
  await sleep(Math.max(0, second.resetsAt - Date.now()) + 200);
  await lab.up();
  await until(async () => (await mine.go(`/api/issues/${id}`)).body.assignments.find((item) => item.name === '오너').status === 'reported', '끝까지 감', 90_000);
  const done = runs();
  assert.deepEqual(done.map((item) => item.outcome), ['limit', 'limit', 'reported']);
  assert.equal(new Set(done.map((item) => item.session_id)).size, 1);
  assert.ok(done[1].started_at >= first.resetsAt && done[2].started_at >= second.resetsAt, '충전된 뒤에 이어진다');
});
});
