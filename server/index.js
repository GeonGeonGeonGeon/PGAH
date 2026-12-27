// 서버 시작점. 환경변수 HUB_DATA(데이터 폴더)와 HUB_PORT 는 시험과 여러 벌 실행에 쓴다.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Store } from './store/db.js';
import { Blobs } from './store/blobs.js';
import { Attachments } from './files/attachments.js';
import { Profiles } from './files/profiles.js';
import { Hub } from './core/hub.js';
import { isBusy } from './core/cleanup.js';
import { Runner } from './runner/runner.js';
import { createServer } from './api/http.js';
import { agentRoutes } from './api/agent.js';
import { uiRoutes } from './api/ui.js';
import { pageServer } from './api/page.js';
import { Live } from './api/live.js';
import { System, systemRoutes } from './api/system.js';
import { Updater, settled, unfinished } from './api/updater.js';

const BASE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = path.resolve(process.env.HUB_DATA ?? path.join(BASE, 'data'));
const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const { version } = readJson(path.join(BASE, 'package.json'));

fs.mkdirSync(path.join(dataDir, 'logs'), { recursive: true });
const log = (error) => {
  const text = `${new Date().toISOString()} ${error?.stack ?? error}\n`;
  process.stderr.write(text);
  fs.appendFileSync(path.join(dataDir, 'logs', 'server.log'), text);
};

// 업데이트 스크립트가 켠 새 서버는 확인이 끝날 때까지 일을 시작하지 않는다
const trial = process.env.HUB_TRIAL;
delete process.env.HUB_TRIAL;
if (!trial && unfinished(dataDir)) {
  console.log('끝나지 않은 업데이트가 있습니다. 마무리하고 저절로 켜집니다');
  process.exit(0);
}
const ready = trial ? settled(trial) : Promise.resolve();

// 화면만 아는 열쇠. 지우면 다음에 켤 때 새로 만든다
function uiKey() {
  const file = path.join(dataDir, 'ui-key');
  if (!fs.existsSync(file)) fs.writeFileSync(file, crypto.randomBytes(24).toString('hex'));
  return fs.readFileSync(file, 'utf8').trim();
}

const store = new Store(path.join(dataDir, 'hub.db'));
// 베이스 기본값 위에 이 PC 의 설정을 덮는다. 새 버전에서 늘어난 기본값은 그대로 적용된다
const config = { ...readJson(path.join(BASE, 'config', 'defaults.json')), ...store.setting('config', {}) };
const port = Number(process.env.HUB_PORT ?? config.port);
const prompts = Object.fromEntries(['owner', 'lead', 'worker', 'verifier'].map((role) => [role, fs.readFileSync(path.join(BASE, 'prompts', `${role}.md`), 'utf8').trim()]));
const models = [...readJson(path.join(BASE, 'config', 'models.json')), ...(process.env.HUB_FAKE ? [{ id: 'fake', provider: 'fake', model: 'fake', label: '시험용', family: 'fake', efforts: [] }] : [])];

const hub = new Hub({ store, blobs: new Blobs(path.join(dataDir, 'snapshots', 'blobs')), attachments: new Attachments(path.join(dataDir, 'attachments')), profiles: new Profiles(path.join(dataDir, 'agents')), runner: new Runner({ dataDir, config, port }), config, prompts, models, base: BASE });
const key = uiKey();
const page = pageServer({ dir: path.join(BASE, 'web', 'dist'), key });
const live = new Live(hub, { hello: () => ({ version, build: page.build(), pid: process.pid }) });
const close = () => { hub.stop(); server.close(); server.closeAllConnections(); process.exit(0); };
const system = new System({ hub, live, base: BASE, close });
system.version = version;
system.updater = new Updater({ hub, live, base: BASE, dataDir, port, version, close, isBusy: () => system.building || isBusy(hub) });
const health = { method: 'GET', pattern: /^\/health$/, open: true, handle: () => ({ ok: true, version, schema: store.version, pid: process.pid }) };
const server = createServer({ port, key, page, routes: [health, ...agentRoutes(hub), ...systemRoutes(system), ...uiRoutes(hub, system)], ready, log });

process.on('uncaughtException', (error) => { log(error); });
process.on('unhandledRejection', (error) => { log(error); });
server.on('error', (error) => { log(error.code === 'EADDRINUSE' ? `포트 ${port} 를 이미 쓰고 있습니다. 허브가 이미 켜져 있는지 확인해 주세요` : error); process.exit(1); });
server.listen(port, '127.0.0.1', async () => {
  console.log(`허브 v${version} · http://127.0.0.1:${port}`);
  await ready;
  hub.start();
  system.refreshLogins().catch(log);
  system.updater.start();
});
