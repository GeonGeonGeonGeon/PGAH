// 모델을 고르는 목록이 내 계정에서 못 쓸 수 있는 모델을 고르기 전에 알리고, 그래도 고를 수 있는지 진짜 화면에서 본다: node test/model-picker-check.js [화면을 남길 폴더]
// 브라우저(Edge)와 빌드한 화면(web/dist)이 필요해 npm test 에는 넣지 않는다. AI 는 부르지 않는다. 15초쯤 걸린다.
// 허브를 임시 폴더에 베끼고 CLI 의 답(로그인, 모델 목록)만 told.json 으로 정한다. 까닭은 진짜 서버 코드(server/core/models.js)가 만든 것이 화면까지 온다.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { markPrepared } from '../scripts/prepare.js';
import { openBrowser } from './browser.js';
import { copyHub } from './copy.js';
import { makeLab, sleep, until } from './lab.js';

const ROOT = path.join(import.meta.dirname, '..');
const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
const codexItem = (model, label, efforts = EFFORTS) => ({ model, label, efforts, hidden: false });
// 이 계정의 Codex 에는 GPT-6.2 Sol 이, Claude 에는 Opus 가 없다. 새 모델은 여덟 개 더 있다
const TOLD = {
  claude: { default: 'claude-sonnet-5-6', sonnet: 'claude-sonnet-5-6', haiku: 'claude-haiku-5-5' },
  codex: [codexItem('gpt-6.3-astra', 'GPT-6.3 Astra'), codexItem('gpt-6.1-terra', 'GPT-6.1 Terra'), codexItem('gpt-6-luna', 'GPT-6 Luna'), ...Array.from({ length: 8 }, (_, index) => codexItem(`gpt-9-${index}`, `새 모델 ${index}`, ['low', 'ultra']))],
};
// 옛 서버처럼 blocked 칸을 빼고 읽어 본다
const INIT = `{ const read = window.fetch;
  window.fetch = async (url, options) => {
    const answer = await read(url, options);
    if (!localStorage.getItem('old') || new URL(String(url), location.href).pathname !== '/api/state' || !answer.ok) return answer;
    const state = await answer.json();
    for (const model of state.models) delete model.blocked;
    return new Response(JSON.stringify(state), { status: answer.status, headers: { 'content-type': 'application/json' } });
  }; }`;

function copyTo(home) {
  const copy = copyHub(home);
  fs.cpSync(path.join(ROOT, 'web', 'dist'), path.join(home, 'web', 'dist'), { recursive: true });
  markPrepared(home); // 화면이 바뀌었으니 재시작하라는 안내가 가리지 않게 한다
  const swap = (name, from, to) => copy.edit(name, (code) => { assert.ok(code.includes(from), `${name} 에서 바꿀 곳을 찾음`); return code.replace(from, to); });
  const told = (what) => `JSON.parse(process.getBuiltinModule('node:fs').readFileSync(process.env.HUB_FAKE_SCRIPT + '.told.json', 'utf8')).${what}`;
  swap('server/runner/runner.js', 'if (process.env.HUB_FAKE) return {};', `return { claude: ${told('claude')} };`);
  swap('server/runner/runner.js', 'return process.env.HUB_FAKE ? null : codex.models();', `return ${told('codex')};`);
  swap('server/runner/logins.js', 'await Promise.all([claude(ask), codex(ask)])', '[{ ok: true }, { ok: true }]');
}

const pictures = process.argv[2];
if (pictures) fs.mkdirSync(pictures, { recursive: true });
const cleanups = [];
let browser = null;
let bad = 0;
const began = Date.now();
const time = () => `${((Date.now() - began) / 1000).toFixed(0)}초`;
const check = (ok, text) => { if (!ok) bad += 1; console.log(`${ok ? '✓' : '✗'} ${time()} ${text}`); };
const home = fs.mkdtempSync(path.join(os.tmpdir(), '허브 모델 '));
try {
  copyTo(home);
  const lab = await makeLab({ after: (work) => cleanups.push(work) }, { home });
  const modelsNow = async () => (await lab.api('/api/state')).models;
  // CLI 의 답을 바꾸고 화면의 '다시 확인' 처럼 다시 묻게 한다
  const tell = async (answer, isDone) => {
    fs.writeFileSync(path.join(lab.base, 'script.mjs.told.json'), JSON.stringify(answer));
    await lab.api('/api/system/logins', {});
    await until(async () => isDone(await modelsNow()), 'CLI 의 답이 목록에 반영됨', 10_000);
  };
  await tell(TOLD, (models) => models.filter((model) => model.blocked).length === 2);
  const why = Object.fromEntries((await modelsNow()).map((model) => [model.id, model.blocked]));
  const [SOL, OPUS] = [why['gpt-6.2-sol'], why['claude-opus']];
  check(/Codex 의 모델 목록에 없습니다/.test(SOL) && /Claude Code 의 모델 목록에 없습니다/.test(OPUS), `서버가 까닭을 준다 · ${SOL} · ${OPUS}`);

  browser = await openBrowser(path.join(lab.base, 'edge'));
  await browser.send('Page.addScriptToEvaluateOnNewDocument', { source: INIT });
  const shot = async (name) => { if (pictures) { await sleep(300); await browser.shot(path.join(pictures, `${name}.png`)); } };
  const wait = (code, what) => until(() => browser.run(code), what, 10_000);
  // group: 그 줄이 든 묶음의 눈에 보이는 제목
  const FIND = `window.picker = (label) => [...document.querySelectorAll('button')].find((item) => item.getBoundingClientRect().width && (item.getAttribute('aria-labelledby') ?? '').split(' ').some((id) => document.getElementById(id)?.textContent.trim() === label));
    window.rows = () => [...document.querySelectorAll('[role=option]')].filter((item) => item.getBoundingClientRect().width).map((item) => ({ text: item.innerText.trim(), off: item.getAttribute('aria-disabled') === 'true', on: item.getAttribute('aria-selected') === 'true', group: item.closest('[role=group]')?.firstElementChild.innerText.trim() ?? null }));
    window.note = (label) => (picker(label)?.getAttribute('aria-describedby') ?? '').split(' ').map((id) => document.getElementById(id)?.innerText ?? '').join(' ').trim(); true`;
  const visit = async (hash, words) => { await browser.open('about:blank'); await browser.open(`${lab.url}/${hash}`); await browser.shows(words, 20_000); await browser.run(FIND); };
  const shown = (label) => browser.run(`picker(${JSON.stringify(label)})?.innerText.trim() ?? null`);
  const note = (label) => browser.run(`note(${JSON.stringify(label)})`);
  const rows = () => browser.run('rows()');
  const click = async (code) => {
    const at = await wait(`(() => { const item = ${code}; if (!item) return null; item.scrollIntoView({ block: 'center' }); const box = item.getBoundingClientRect(); return box.width ? { x: box.x + box.width / 2, y: box.y + box.height / 2 } : null; })()`, `누를 것: ${code}`);
    for (const type of ['mousePressed', 'mouseReleased']) await browser.send('Input.dispatchMouseEvent', { type, ...at, button: 'left', clickCount: 1 });
  };
  const openList = async (label) => { await click(`picker(${JSON.stringify(label)})`); await wait('rows().length > 0', `${label} 목록`); return rows(); };
  const option = (text) => `[...document.querySelectorAll('[role=option]')].find((item) => item.getBoundingClientRect().width && item.innerText.trim().startsWith(${JSON.stringify(text)}))`;
  const key = async (name, code) => { for (const type of ['keyDown', 'keyUp']) await browser.send('Input.dispatchKeyEvent', { type, key: name, code: name, windowsVirtualKeyCode: code }); };
  const roles = async () => (await lab.api('/api/state')).roles;
  const saved = (id, effort) => until(async () => { const { owner } = await roles(); return owner.id === id && owner.effort === effort; }, `저장됨: ${id} ${effort}`, 10_000);
  const isWarned = (list, name, reason) => { const own = list.filter((row) => row.text.startsWith(name)); return own.length === 5 && own.every((row) => !row.off && row.text.endsWith('· 못 쓸 수 있음') && row.group.includes(reason)); };

  // 처음 실행: 못 쓸 수 있는 모델은 먼저 권하지 않지만 고를 수는 있다
  await visit('', '어떤 AI 에게 맡길까요?');
  check(/^GPT-6\.3 Astra/.test(await shown('오너 모델')), `처음 실행에서 못 쓸 수 있는 Opus 대신 다음 것을 권한다 · ${await shown('오너 모델')}`);
  check(isWarned(await openList('오너 모델'), 'Claude Opus', OPUS), '처음 실행의 목록에도 까닭이 보인다');
  await shot('처음 실행');
  await click(option('Claude Opus · 높음'));
  await wait(`note('오너 모델').includes(${JSON.stringify(OPUS)})`, '고른 뒤의 안내');
  check(await shown('오너 모델') === 'Claude Opus · 높음 · 못 쓸 수 있음', `처음 실행에서도 고를 수 있다 · ${await shown('오너 모델')}`);

  // 설정: 오너는 못 쓸 수 있는 모델을 이미 골라 두었고, 담당의 기본값도 그렇다
  const picked = { id: 'gpt-6.2-sol', effort: 'high' };
  await lab.setup({ 화면: ['src'] }, { owner: picked, lead: picked, worker: { id: 'gpt-6.3-astra', effort: 'medium' } });
  await visit('#/settings', 'AI 모델');
  check(await shown('오너 모델') === 'GPT-6.2 Sol · 높음 · 못 쓸 수 있음', `이미 고른 값은 그대로 보인다 · ${await shown('오너 모델')}`);
  check((await note('오너 모델')).includes(`고른 모델을 못 쓸 수 있습니다. ${SOL}`), `곁에 안내가 나온다 · ${await note('오너 모델')}`);
  check((await note('화면 모델')).includes(`기본 모델을 못 쓸 수 있습니다. ${SOL}`), `담당이 따르는 기본값도 알린다 · ${await note('화면 모델')}`);
  check(await note('작업자 모델') === '' && await note('검증자 모델') === '', '쓸 수 있는 모델과 사용 안 함에는 안내가 없다');
  await shot('설정');

  const list = await openList('오너 모델');
  await shot('설정 목록');
  await browser.run(`${option('Claude Opus')}.scrollIntoView({ block: 'center' })`);
  await shot('설정 목록의 못 쓸 수 있는 모델');
  check(isWarned(list, 'Claude Opus', OPUS) && isWarned(list, 'GPT-6.2 Sol', SOL), '못 쓸 수 있는 모델은 강도마다 고를 수 있고, 줄에 표시가, 묶음 제목에 서버의 까닭이 보인다');
  check(!list.some((row) => row.off) && list.filter((row) => row.text.includes('못 쓸 수 있음')).length === 10, '막힌 줄이 없고, 다른 모델에는 표시가 없다');
  check(list.some((row) => row.on && row.text.startsWith('GPT-6.2 Sol · 높음')), '이미 고른 줄에 골랐다는 표시가 있다');
  check(list.some((row) => row.text === '새 모델 0 · ultra'), 'CLI 가 준 새 모델과 모르는 강도도 보인다');
  const titles = [...new Set(list.map((row) => row.group))];
  // 회사의 차례는 서버가 준 대로다
  check(titles.map((title) => title?.split(' · ')[0]).join() === 'Claude,Claude Opus,시험용,Codex,GPT-6.2 Sol', `회사별로 묶이고 못 쓸 수 있는 모델은 그 회사의 뒤에 있다 · ${titles.join(' / ')}`);

  // 못 쓸 수 있는 모델도 마우스로, 찾아서 글쇠로 골라진다. 찾는 동안에도 까닭이 보인다
  await click(option('Claude Opus · 매우 높음'));
  await saved('claude-opus', 'xhigh');
  await wait(`note('오너 모델').includes(${JSON.stringify(OPUS)})`, '고른 모델의 안내');
  check(true, '못 쓸 수 있는 모델을 눌러 고르면 저장되고 안내가 나온다');
  await openList('오너 모델');
  await wait(`document.activeElement?.placeholder === '모델 찾기' || (document.querySelector('input[placeholder="모델 찾기"]')?.focus(), false)`, '찾는 칸');
  await browser.send('Input.insertText', { text: 'sol · 높음' });
  await wait('rows().length === 1', '찾은 것 하나');
  check((await rows())[0].group.includes(SOL), '찾는 동안에도 까닭이 보인다');
  await key('ArrowDown', 40);
  await wait(`Boolean(document.activeElement?.getAttribute('aria-activedescendant'))`, '화살표로 줄을 짚음');
  await key('Enter', 13);
  await saved('gpt-6.2-sol', 'high');
  check(true, '찾아서 화살표와 Enter 로도 골라진다');

  // 쓸 수 있는 것은 전처럼 골라지고 안내가 사라진다
  await visit('#/settings', 'AI 모델');
  await openList('오너 모델');
  await click(option('Claude Sonnet 5.6 · 보통'));
  await saved('claude-sonnet', 'medium');
  await wait(`note('오너 모델') === ''`, '안내가 사라짐');
  check((await roles()).lead.id === picked.id, '쓸 수 있는 모델을 고르면 안내가 사라지고, 다른 역할의 값은 그대로다');

  // 요청칸: 이번 문제만 바꾸기
  await visit('', '모델: 기본');
  await browser.press('모델: 기본');
  await wait(`Boolean(picker('담당 모델'))`, '이번 문제만 바꾸는 칸');
  check((await note('담당 모델')).includes(`기본 모델을 못 쓸 수 있습니다. ${SOL}`) && await note('오너 모델') === '', `요청칸에서도 기본값을 알린다 · ${await note('담당 모델')}`);
  await shot('요청칸');
  check((await openList('담당 모델'))[0].text === '기본 (GPT-6.2 Sol · 높음 · 못 쓸 수 있음)', `기본 줄에도 적힌다 · ${(await rows())[0].text}`);

  // 좁은 화면
  await browser.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await browser.send('Emulation.setTouchEmulationEnabled', { enabled: true });
  await visit('#/settings', 'AI 모델');
  check(await browser.run('document.documentElement.scrollWidth <= innerWidth') && (await note('담당 모델')).includes(SOL), '휴대폰 폭에서 옆으로 넘치지 않고 안내가 보인다');
  await shot('휴대폰 설정');
  check(isWarned(await openList('담당 모델'), 'Claude Opus', OPUS), '휴대폰의 목록에도 까닭이 보인다');
  await browser.run(`${option('Claude Opus')}.scrollIntoView({ block: 'center' })`);
  await shot('휴대폰 목록');
  await browser.send('Emulation.clearDeviceMetricsOverride');
  await browser.send('Emulation.setTouchEmulationEnabled', { enabled: false });

  // 알 수 없으면 알리지 않는다. 칸이 없는 옛 서버에서도 전처럼 보인다
  const plain = async (name) => {
    await visit('#/settings', 'AI 모델');
    const all = await openList('담당 모델');
    check(!all.some((row) => row.off || row.text.includes('못 쓸')) && all.filter((row) => row.text.startsWith('GPT-6.2 Sol')).length === 5 && await note('담당 모델') === '' && await shown('담당 모델') === 'GPT-6.2 Sol · 높음', `${name}: 알리지 않고 강도마다 고를 수 있다`);
  };
  await browser.run(`localStorage.setItem('old', '1')`);
  await plain('칸이 없음');
  await browser.run(`localStorage.removeItem('old')`);
  await tell({ claude: {}, codex: null }, (models) => models.every((model) => model.blocked === null));
  await plain('CLI 에 묻지 못함(null)');
  check(!browser.errors.length, `화면에서 난 오류가 없다 ${browser.errors.join('\n')}`);
} catch (error) { bad += 1; console.error(error); } finally {
  // 허브 화면을 연 채 닫으면 브라우저가 제때 끝나지 않아 강제로 꺼지고, 그 뒤 오래 폴더를 쥐고 있다
  await browser?.open('about:blank').catch(() => {});
  await sleep(500);
  await browser?.close();
  cleanups.push(() => fs.rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  // 브라우저가 끝난 뒤에도 잠깐 폴더를 쥐고 있어 지우기가 막힐 수 있다
  for (const work of cleanups) for (let left = 5; left; left -= 1) {
    try { await work(); break; } catch (error) { console.log(`  ${time()} 다시 정리함: ${error.message}`); if (left === 1) { bad += 1; console.error('정리하지 못함', error.message); } await sleep(2000); }
  }
  console.log(`  ${time()} 정리 끝`);
}
process.exitCode = bad ? 1 : 0;
