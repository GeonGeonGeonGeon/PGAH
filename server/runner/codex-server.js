// Codex app-server 를 잠깐 띄워 묻는다: 허브 훅의 신뢰 해시, 고를 수 있는 모델, 남은 사용량. 모델은 부르지 않는다.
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
      if (message.id === 2) finish(message.error ? reject : resolve, message.error ? Object.assign(new Error(message.error.message), { refused: true }) : message.result);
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
  // 묻는 방법이 바뀌어 거절했거나 답의 모양이 달라졌으면 하나도 알아보지 못한 것이다. 답이 없는 것은 잠깐의 일일 수 있어 그대로 던진다
  const result = await ask('hooks/list', { cwds: [path.dirname(cacheFile)] }, hookArgs).catch((error) => { if (error.refused) return null; throw error; });
  const own = (result?.data?.[0]?.hooks ?? []).filter((hook) => hook.source === 'sessionFlags');
  // trouble: 기다려도 풀리지 않는 문제라는 표시. 버전 점검(precheck.js)이 보고 까닭과 할 일을 화면에 알린다
  if (own.length !== 4) throw Object.assign(new Error(`Codex 가 허브의 안전 검사 4개 가운데 ${own.length}개만 알아봐 시작하지 않음. Codex 버전이 바뀐 탓일 수 있으니 허브를 업데이트하거나 Codex 를 앞 버전으로 되돌려 주세요`), { trouble: `허브 훅 4개 가운데 ${own.length}개만 알아봄` });
  const state = Object.fromEntries(own.map((hook) => [hook.key, { enabled: true, trusted_hash: hook.currentHash }]));
  fs.writeFileSync(cacheFile, JSON.stringify({ key, state }));
  return state;
}

// 허브가 쓰는 강도. Codex 는 ultra(일을 나눠 하위 에이전트에 맡김. 허브는 하위 에이전트를 끈다)와 persistent 도 알려 주지만 고르게 하지 않는다
const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
const PAGES = 3; // 지금은 11개가 한 쪽에 모두 온다. 쪽마다 app-server 를 새로 띄우므로 오래 넘기지 않는다

// 지금 로그인한 계정으로 설치된 Codex 가 알려 주는 모델: [{ model, label, efforts, hidden }]. 비었거나 모양이 다르면 오류를 던진다
export async function readModels() {
  const found = [];
  let cursor = null;
  for (let page = 0; page < PAGES; page += 1) {
    const { data, nextCursor } = await ask('model/list', { includeHidden: true, ...(cursor && { cursor }) });
    if (!Array.isArray(data) || !data.every((item) => item?.model && typeof item.model === 'string')) throw new Error('Codex 의 모델 목록을 알아볼 수 없음');
    found.push(...data);
    cursor = nextCursor;
    if (!cursor) break;
  }
  // 뒤가 잘린 목록을 쓰면 멀쩡한 모델을 없는 것으로 알린다
  if (cursor || !found.some((item) => !item.hidden)) throw new Error('Codex 의 모델 목록이 비었거나 끝까지 오지 않음');
  return found.map(({ model, displayName, supportedReasoningEfforts: efforts, hidden }) => ({
    model, label: String(displayName || model).replace(/^(GPT-[\d.]+)-/i, '$1 '), hidden: Boolean(hidden),
    efforts: EFFORTS.filter((name) => Array.isArray(efforts) && efforts.some((item) => item?.reasoningEffort === name)),
  }));
}

export async function readLimits() {
  const { rateLimits } = await ask('account/rateLimits/read');
  return [rateLimits?.primary, rateLimits?.secondary].filter(Boolean).map((item) => ({
    window: item.windowDurationMins > 1440 ? 'seven_day' : 'five_hour', used: item.usedPercent / 100, resetsAt: item.resetsAt * 1000,
  }));
}
