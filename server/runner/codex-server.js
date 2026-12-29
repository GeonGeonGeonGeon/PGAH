// Codex app-server 를 잠깐 띄워 묻는다: 허브 훅의 신뢰 해시, 남은 사용량. 모델은 부르지 않는다.
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { codexScript } from './installed.js';

// npm 의 .cmd 대신 스크립트를 직접 띄워 셸 따옴표 문제를 피한다
function ask(method, params, args = []) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [codexScript(), ...args, 'app-server'], { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
    const finish = (settle, value) => { clearTimeout(timer); child.kill(); settle(value); };
    const timer = setTimeout(() => finish(reject, new Error('Codex app-server 응답 없음')), 30_000);
    const send = (message) => child.stdin.write(`${JSON.stringify(message)}\n`);
    child.on('error', (error) => finish(reject, error));
    // 답 없이 끝났으면 30초를 다 기다리지 않는다
    child.on('close', (code) => finish(reject, new Error(`Codex app-server 가 답하지 않고 끝남(종료 코드 ${code})`)));
    child.stdin.on('error', () => {});
    readline.createInterface({ input: child.stdout }).on('line', (line) => {
      let message;
      try { message = JSON.parse(line); } catch { return; }
      if (message.id === 1) { send({ method: 'initialized' }); send({ id: 2, method, params }); }
      if (message.id === 2) finish(message.error ? reject : resolve, message.error ? new Error(message.error.message) : message.result);
    });
    send({ id: 1, method: 'initialize', params: { clientInfo: { name: 'local-agent-hub', title: 'local-agent-hub', version: '1' } } });
  });
}

// 허브 훅만 믿게 하는 hooks.state 값. 전역 hooks.json 의 훅은 믿지 않은 채로 남아 돌지 않는다
export async function trustHooks(hookArgs, cacheFile) {
  const { mtimeMs } = fs.statSync(codexScript());
  const key = crypto.createHash('sha256').update(JSON.stringify([hookArgs, mtimeMs])).digest('hex');
  let cache = {};
  try { cache = JSON.parse(fs.readFileSync(cacheFile, 'utf8')); } catch { /* 처음이거나 깨졌으면 다시 묻는다 */ }
  if (cache.key === key) return cache.state;
  const result = await ask('hooks/list', { cwds: [path.dirname(cacheFile)] }, hookArgs);
  const own = result.data[0].hooks.filter((hook) => hook.source === 'sessionFlags');
  if (own.length !== 4) throw new Error(`Codex 가 허브 훅을 ${own.length}개만 알아봄(4개여야 함)`);
  const state = Object.fromEntries(own.map((hook) => [hook.key, { enabled: true, trusted_hash: hook.currentHash }]));
  fs.writeFileSync(cacheFile, JSON.stringify({ key, state }));
  return state;
}

export async function readLimits() {
  const { rateLimits } = await ask('account/rateLimits/read');
  return [rateLimits?.primary, rateLimits?.secondary].filter(Boolean).map((item) => ({
    window: item.windowDurationMins > 1440 ? 'seven_day' : 'five_hour', used: item.usedPercent / 100, resetsAt: item.resetsAt * 1000,
  }));
}
