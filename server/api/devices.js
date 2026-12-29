// 밖에서 들어오는 기기. 켜 둔 바깥 주소 하나와 일회용 코드로 등록한 기기를 맡는다.
// 코드는 메모리에만 둔다. 서버를 다시 켜면 없어지고 새로 만들면 된다.
import crypto from 'node:crypto';
import { RuleError } from '../core/states.js';
import { HttpError, same } from './http.js';

const LETTERS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // 0·O, 1·I·L 처럼 헷갈리는 글자는 뺀다
const CODE_LENGTH = 8;
const CODE_MS = 10 * 60_000;
const MAX_MISSES = 5;
const SEEN_MS = 60_000;
const COOKIE = '__Host-hub-device'; // 이 앞말이 붙은 쿠키는 같은 tailnet 의 다른 주소가 덮어쓸 수 없다
const COOKIE_AGE = 400 * 24 * 60 * 60; // 브라우저가 받아 주는 가장 긴 시간. 화면을 열 때마다 다시 센다

const hashOf = (token) => crypto.createHash('sha256').update(token).digest('hex');
const plain = (code) => String(code ?? '').toUpperCase().replace(/[\s-]/g, '');
const cookie = (token) => `${COOKIE}=${token}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${COOKIE_AGE}`;
const tokenOf = (request) => /(?:^|;\s*)__Host-hub-device=([\w-]+)/.exec(request.headers.cookie ?? '')?.[1];

// Tailscale 의 HTTPS 주소만 받는다. 비어 있으면 끈 것이다
export function parseAddress(text) {
  if (!text) return null;
  const url = URL.parse(String(text).trim());
  if (url?.protocol !== 'https:' || !/^[\w-]+(\.[\w-]+)+\.ts\.net$/.test(url.hostname) || url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new RuleError('바깥 주소는 https://이름.tailnet이름.ts.net 꼴이어야 합니다');
  }
  return url;
}

export class Devices {
  #code = null; #open = new Map();
  address = null;

  constructor({ store, address, log = console.error, now = Date.now }) {
    Object.assign(this, { store, now });
    // 설정이 틀렸으면 닫아 둔 채로 켠다. 이 PC 에서는 그대로 쓸 수 있어야 한다
    try { this.address = parseAddress(address); } catch (error) { log(error); }
  }

  // 바로 적용된다. 주소가 바뀌거나 꺼지면 밖에서 이어져 있던 것을 모두 끊는다
  setAddress(text) {
    const address = parseAddress(text);
    this.store.setSetting('config', { ...this.store.setting('config', {}), remote: address?.origin ?? '' });
    if (address?.origin === this.address?.origin) return;
    this.address = address;
    this.#code = null;
    for (const id of [...this.#open.keys()]) this.#cut(id);
  }

  makeCode() {
    if (!this.address) throw new RuleError('외부 접속이 꺼져 있습니다. 허브를 설치한 곳에서 node scripts/pair.js <바깥 주소> 로 켜 주세요');
    const letters = Array.from({ length: CODE_LENGTH }, () => LETTERS[crypto.randomInt(LETTERS.length)]).join('');
    this.#code = { letters, expiresAt: this.now() + CODE_MS, misses: 0 };
    return { code: `${letters.slice(0, 4)}-${letters.slice(4)}`, expiresAt: this.#code.expiresAt };
  }

  // 맞으면 기기의 열쇠가 든 쿠키를 돌려준다. 열쇠 원문은 그 기기에만 있다
  pair({ code, name }) {
    const made = this.#code?.expiresAt > this.now() ? this.#code : null;
    if (made?.misses >= MAX_MISSES) throw new HttpError(429, '여러 번 틀려 이 코드는 쓸 수 없습니다. 새 코드를 만들어 주세요');
    if (!made || !same(plain(code), made.letters)) {
      if (made) made.misses += 1;
      throw new HttpError(400, '코드가 맞지 않거나 시간이 지났습니다');
    }
    this.#code = null;
    const token = crypto.randomBytes(32).toString('base64url');
    const label = (typeof name === 'string' ? name : '').replace(/\s+/g, ' ').trim().slice(0, 60) || '새 기기';
    this.store.insert('devices', { name: label, hash: hashOf(token), created_at: this.now(), seen_at: this.now() });
    return cookie(token);
  }

  find(request) {
    const token = tokenOf(request);
    return token ? this.store.one('SELECT * FROM devices WHERE hash = ?', hashOf(token)) : null;
  }
  renew(request) { return cookie(tokenOf(request)); }

  // 답이 끝날 때까지 쥐고 있다가, 등록이 풀리면 그 자리에서 끊는다. 실시간 알림도 이렇게 끊긴다
  hold(device, response) {
    if (this.now() - device.seen_at > SEEN_MS) this.store.update('devices', device.id, { seen_at: this.now() });
    if (response.destroyed) return;
    if (!this.#open.has(device.id)) this.#open.set(device.id, new Set());
    const held = this.#open.get(device.id);
    held.add(response);
    response.once('close', () => { held.delete(response); if (!held.size && this.#open.get(device.id) === held) this.#open.delete(device.id); });
  }

  #cut(id, except = null) { for (const response of [...this.#open.get(id) ?? []]) if (response !== except) response.destroy(); }

  list(current) {
    return this.store.all('SELECT * FROM devices ORDER BY id').map((item) => ({ id: item.id, name: item.name, createdAt: item.created_at, lastSeenAt: item.seen_at, current: item.id === current?.id }));
  }

  // 자기를 해제할 때는 그 요청의 답만 보낸다
  remove(id, response) {
    if (!this.store.run('DELETE FROM devices WHERE id = ?', id).changes) throw new HttpError(404, '없는 기기입니다');
    this.#cut(id, response);
  }
}

// pair: 등록 안 한 기기도 부른다. local: 이 PC 에서만 부른다(http.js)
export function deviceRoutes(devices) {
  const address = () => ({ address: devices.address?.origin ?? null });
  return [
    { method: 'POST', pattern: /^\/api\/pair$/, pair: true, handle: ({ body, response, outside }) => {
      if (!outside) throw new HttpError(400, '이 PC 에서는 등록하지 않아도 됩니다');
      response.setHeader('set-cookie', devices.pair(body ?? {}));
      return { ok: true };
    } },
    { method: 'GET', pattern: /^\/api\/devices$/, handle: ({ device }) => devices.list(device) },
    { method: 'POST', pattern: /^\/api\/devices\/code$/, handle: () => devices.makeCode() },
    { method: 'DELETE', pattern: /^\/api\/devices\/(\d+)$/, handle: ({ params, response }) => { devices.remove(Number(params[0]), response); return { ok: true }; } },
    { method: 'GET', pattern: /^\/api\/remote$/, local: true, handle: address },
    { method: 'POST', pattern: /^\/api\/remote$/, local: true, handle: ({ body }) => { devices.setAddress(body.address); return address(); } },
  ];
}
