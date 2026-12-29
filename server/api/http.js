// HTTP 서버. 127.0.0.1 에만 열고 Host·Origin 을 검사한다(11장). 밖에서는 Tailscale 이 전달한 요청만 받고, 자료는 등록한 기기에만 준다(devices.js).
import http from 'node:http';
import crypto from 'node:crypto';
import { RuleError } from '../core/states.js';

const MAX_BODY = 2 * 1024 * 1024;
const MAX_PAIR = 4096; // 등록 안 한 기기가 보낼 수 있는 크기
export class HttpError extends Error { constructor(status, message, more = {}) { super(message); this.status = status; this.more = more; } }

async function readBody(request, max) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > max) throw new HttpError(413, '보낸 내용이 너무 큽니다');
    chunks.push(chunk);
  }
  if (!size) return {};
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw new HttpError(400, 'JSON 이 아닙니다'); }
}

export const same = (a, b) => { const [x, y] = [Buffer.from(a), Buffer.from(b)]; return x.length === y.length && crypto.timingSafeEqual(x, y); };

// 허용한 주소로 왔는지 보고, 밖에서 왔으면 true. 다른 사이트의 요청과 DNS 바꿔치기를 막는다.
// Tailscale 은 보낸 쪽이 적은 Host 를 그대로 넘기므로 밖에서 127.0.0.1 이라고 속일 수 있다. 그래서 Tailscale 이 전달할 때 늘 새로 적는 머리말이 있으면 안에서 온 것으로 보지 않는다
const PASSED = /^(x-forwarded-|forwarded$|tailscale-)/;
function fromOutside({ headers }, port, address) {
  const { host = '', origin } = headers;
  const hosts = [`127.0.0.1:${port}`, `localhost:${port}`];
  const inside = hosts.includes(host) && !Object.keys(headers).some((name) => PASSED.test(name));
  const allowed = inside || (address !== null && host.toLowerCase().replace(/:443$/, '') === address.host);
  // funnel 은 공개 인터넷에서 온 것이다
  if (!allowed || 'tailscale-funnel-request' in headers) throw new HttpError(403, '허용하지 않은 주소입니다');
  const origins = inside ? hosts.map((item) => `http://${item}`) : [address.origin];
  if (origin && !origins.includes(origin)) throw new HttpError(403, '허용하지 않은 출처입니다');
  return !inside;
}

// 화면이 켜질 때 받은 열쇠. 승인 같은 요청을 실행 중인 AI 가 대신 보내지 못하게 한 겹 더 막는다
function checkKey(request, key) {
  const cookie = /(?:^|;\s*)hub-key=([\w-]+)/.exec(request.headers.cookie ?? '')?.[1];
  const given = request.headers['x-hub-key'] ?? cookie ?? '';
  if (!same(String(given), key)) throw new HttpError(401, '화면을 새로고침해 주세요');
}

// routes: [{ method, pattern: RegExp, open?, local?, pair?, raw?, handle({ params, query, body, request, response, outside, device }) }]. raw 면 본문을 읽지 않고 그대로 넘긴다
// open 은 화면의 열쇠 없이 부른다. open 과 local 은 밖에서는 없는 주소다. pair 는 등록 안 한 기기도 부른다
// ready 가 끝나기 전에는 열린 주소와 화면만 답하고 나머지는 기다리게 한다
export function createServer({ port, key, devices, routes, page, ready = null, log = console.error }) {
  const ownCookie = `hub-key=${key}; Path=/; HttpOnly; SameSite=Strict; Max-Age=31536000`;
  return http.createServer(async (request, response) => {
    const send = (status, value) => {
      if (response.headersSent) return;
      response.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
      response.end(JSON.stringify(value));
    };
    try {
      const outside = fromOutside(request, port, devices.address);
      const url = URL.parse(request.url, `http://127.0.0.1:${port}`);
      if (!url) throw new HttpError(400, '잘못된 주소입니다');
      const device = outside ? devices.find(request) : null;
      const route = routes.find((item) => item.method === request.method && item.pattern.test(url.pathname));
      if (!route && request.method === 'GET' && !/^\/(api|agent)\//.test(url.pathname)) {
        // 밖에는 hub-key 를 절대 심지 않는다. 등록한 기기에는 제 열쇠를 다시 주어 기한을 늘린다
        page(url.pathname, response, outside ? device && devices.renew(request) : ownCookie);
        return;
      }
      if (outside && !device && !route?.pair && url.pathname.startsWith('/api/')) throw new HttpError(401, '등록하지 않은 기기입니다', { pair: true });
      if (!route || (outside && (route.open || route.local))) throw new HttpError(404, '없는 주소입니다');
      if (!route.open) { if (!outside) checkKey(request, key); await ready; }
      if (device) devices.hold(device, response);
      const params = url.pathname.match(route.pattern).slice(1).map(decodeURIComponent);
      const body = request.method === 'GET' || route.raw ? {} : await readBody(request, route.pair ? MAX_PAIR : MAX_BODY);
      const result = await route.handle({ params, query: url.searchParams, body, request, response, outside, device });
      if (result !== undefined) send(200, result);
    } catch (error) {
      if (error instanceof RuleError) return send(400, { error: error.message });
      if (error instanceof HttpError) return send(error.status, { error: error.message, ...error.more });
      if (error.code === 'ECONNRESET' && response.destroyed) return undefined; // 보내다 끊겨 답할 곳이 없다
      log(error);
      return send(500, { error: '서버 오류가 났습니다. data/logs 를 확인해 주세요' });
    }
  });
}
