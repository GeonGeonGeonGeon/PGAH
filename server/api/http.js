// HTTP 서버. 127.0.0.1 에만 열고 Host·Origin 을 검사한다(11장).
import http from 'node:http';
import crypto from 'node:crypto';
import { RuleError } from '../core/states.js';

const MAX_BODY = 2 * 1024 * 1024;
export class HttpError extends Error { constructor(status, message) { super(message); this.status = status; } }

async function readBody(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > MAX_BODY) throw new HttpError(413, '보낸 내용이 너무 큽니다');
    chunks.push(chunk);
  }
  if (!size) return {};
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw new HttpError(400, 'JSON 이 아닙니다'); }
}

const same = (a, b) => a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));

// 화면 주소로 온 것인지. 다른 사이트의 요청과 DNS 바꿔치기를 막는다
function checkOrigin(request, port) {
  const hosts = [`127.0.0.1:${port}`, `localhost:${port}`];
  if (!hosts.includes(request.headers.host)) throw new HttpError(403, '허용하지 않은 주소입니다');
  const { origin } = request.headers;
  if (origin && !hosts.some((host) => origin === `http://${host}`)) throw new HttpError(403, '허용하지 않은 출처입니다');
}

// 화면이 켜질 때 받은 열쇠. 승인 같은 요청을 실행 중인 AI 가 대신 보내지 못하게 한 겹 더 막는다
function checkKey(request, key) {
  const cookie = /(?:^|;\s*)hub-key=([\w-]+)/.exec(request.headers.cookie ?? '')?.[1];
  const given = request.headers['x-hub-key'] ?? cookie ?? '';
  if (!same(String(given), key)) throw new HttpError(401, '화면을 새로고침해 주세요');
}

// routes: [{ method, pattern: RegExp, open?, raw?, handle({ params, query, body, request, response }) }]. raw 면 본문을 읽지 않고 그대로 넘긴다
// ready 가 끝나기 전에는 열린 주소와 화면만 답하고 나머지는 기다리게 한다
export function createServer({ port, key, routes, page, ready = null, log = console.error }) {
  return http.createServer(async (request, response) => {
    const send = (status, value) => {
      if (response.headersSent) return;
      response.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
      response.end(JSON.stringify(value));
    };
    try {
      checkOrigin(request, port);
      const url = new URL(request.url, `http://127.0.0.1:${port}`);
      const route = routes.find((item) => item.method === request.method && item.pattern.test(url.pathname));
      if (!route && request.method === 'GET' && !/^\/(api|agent)\//.test(url.pathname)) { page(url.pathname, response); return; }
      if (!route) throw new HttpError(404, '없는 주소입니다');
      if (!route.open) { checkKey(request, key); await ready; }
      const params = url.pathname.match(route.pattern).slice(1).map(decodeURIComponent);
      const body = request.method === 'GET' || route.raw ? {} : await readBody(request);
      const result = await route.handle({ params, query: url.searchParams, body, request, response });
      if (result !== undefined) send(200, result);
    } catch (error) {
      if (error instanceof RuleError) return send(400, { error: error.message });
      if (error instanceof HttpError) return send(error.status, { error: error.message });
      log(error);
      return send(500, { error: '서버 오류가 났습니다. data/logs 를 확인해 주세요' });
    }
  });
}
