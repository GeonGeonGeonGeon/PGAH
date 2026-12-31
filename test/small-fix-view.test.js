// 결과 아래의 검증 표시. 브라우저 없이 진짜 대화 화면을 그려 건너뜀·반영됨·못 함이 서로 다르게 보이는지 본다. 토큰도 프로세스도 쓰지 않는다.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';

const CACHE = path.join(os.tmpdir(), `pgah-vite-test-${process.pid}`); // 함께 도는 다른 시험과 같은 폴더를 쓰면 서로 지운다
let vite;
let Messages;
before(async () => {
  // 여기서 그리지 않는 부품은 가짜로 바꾼다. Astryx 를 통째로 불러오면 시험이 수십 초 걸린다
  const fakes = {
    '@astryxdesign/core/Button': 'export const Button = () => null;',
    '@astryxdesign/core/Lightbox': 'export const Lightbox = () => null;',
    '@astryxdesign/core/Link': 'export const Link = () => null;',
    './route.js': 'export const go = () => {}; export const issuePath = () => ""; export const useRoute = () => ({});',
    './store.js': 'export const useHub = () => ({ state: {} }); export const act = (work) => work();',
    './Rich.jsx': 'export const Rich = () => null;',
  };
  const fake = { name: 'fake', enforce: 'pre', resolveId: (id) => (id in fakes ? `\0fake:${id}.js` : null), load: (id) => (id.startsWith('\0fake:') ? fakes[id.slice(6, -3)] : null) };
  const root = path.join(import.meta.dirname, '../web');
  vite = await createServer({ root, configFile: path.join(root, 'vite.config.js'), cacheDir: CACHE, logLevel: 'error', appType: 'custom', server: { middlewareMode: true, ws: false, watch: null }, optimizeDeps: { noDiscovery: true, include: [] }, ssr: { noExternal: [/^@astryxdesign/] }, plugins: [fake] });
  ({ Messages } = await vite.ssrLoadModule('/src/Messages.jsx'));
}, { timeout: 60_000 });
after(async () => { await vite?.close(); fs.rmSync(CACHE, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); });

function draw(verified) {
  const result = { details: '', unverified: [], files: { outside: [], unreported: [] }, checks: [], originals: [], commitMessage: '', verified };
  const message = { id: 1, sender: 'owner', text: '고쳤습니다', at: Date.now(), result };
  return renderToStaticMarkup(createElement(Messages, { view: { issue: { id: 1, status: 'open' }, messages: [message], logs: [], fileCount: 0 }, onDetail() {} }));
}

test('작은 수정이라 건너뛰었으면 경고 색 없이 건너뛴 것과 까닭이 보인다', () => {
  const html = draw({ done: false, small: true, text: '맡긴 일이 하나이고 시험을 모두 통과했습니다' });
  assert.match(html, /<div class="small">검증 건너뜀 · 맡긴 일이 하나이고 시험을 모두 통과했습니다<\/div>/);
  assert.doesNotMatch(html, /검증 반영됨|검증 못 함|tone-ask/);
});

test('검증을 마쳤으면 반영됨으로 보인다', () => {
  const html = draw({ done: true, text: '지적 1개 중 1개를 고쳤습니다' });
  assert.match(html, /<div class="small" title="지적 1개 중 1개를 고쳤습니다">검증 반영됨<\/div>/);
  assert.doesNotMatch(html, /검증 건너뜀|검증 못 함|tone-ask/);
});

test('small 이 없거나 거짓이면 전처럼 경고 색으로 못 했다고 보인다', () => {
  for (const extra of [{}, { small: false }]) {
    const html = draw({ done: false, text: '검증자가 두 번 멈췄습니다', ...extra });
    assert.match(html, /<div class="small"><span class="tone-ask">검증 못 함<\/span> · 검증자가 두 번 멈췄습니다<\/div>/);
    assert.doesNotMatch(html, /검증 건너뜀|검증 반영됨/);
  }
});

test('검증이 없던 결과에는 아무 표시도 없다', () => {
  const html = draw(null);
  assert.match(html, /오너/);
  assert.doesNotMatch(html, /검증/);
});
