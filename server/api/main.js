// 서버의 본문. index.js 가 켜질 때의 코드를 적은 뒤에 연다. 환경변수 HUB_DATA(데이터 폴더), HUB_PORT, HUB_COPIES(사본을 둘 폴더)는 시험과 여러 벌 실행에 쓴다.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Store } from '../store/db.js';
import { settleRestore } from '../store/restore.js';
import { Blobs } from '../store/blobs.js';
import { Attachments } from '../files/attachments.js';
import { Profiles } from '../files/profiles.js';
import { Hub } from '../core/hub.js';
import { isBusy } from '../core/cleanup.js';
import { Runner } from '../runner/runner.js';
import { Copying } from '../runner/copying.js';
import { createServer } from './http.js';
import { Backups, backupRoutes } from './backups.js';
import { Devices, deviceRoutes } from './devices.js';
import { agentRoutes } from './agent.js';
import { uiRoutes } from './ui.js';
import { pageServer } from './page.js';
import { Live } from './live.js';
import { Stale } from './stale.js';
import { startedWith } from './started.js';
import { System, systemRoutes } from './system.js';
import { keepUnseen } from './unseen.js';
import { Updater, settled, unfinished } from './updater.js';

// 클로드 코드 웹으로 보내는 함수. 이 파일이 없어도 허브는 켜지고 웹으로 보내기만 거절한다
const CLOUD = new URL('../runner/cloud.js', import.meta.url);
const cloud = fs.existsSync(CLOUD) ? await import(CLOUD) : null;

const BASE = path.join(import.meta.dirname, '..', '..');
const dataDir = path.resolve(process.env.HUB_DATA ?? path.join(BASE, 'data'));
const VERSIONS_MS = 10 * 60_000;
const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const { version } = readJson(path.join(BASE, 'package.json'));

fs.mkdirSync(path.join(dataDir, 'logs'), { recursive: true });
const log = (error) => {
  const text = `${new Date().toISOString()} ${error?.stack ?? error}\n`;
  process.stderr.write(text);
  fs.appendFileSync(path.join(dataDir, 'logs', 'server.log'), text);
};
try { keepUnseen({ base: BASE, data: dataDir, copies: process.env.HUB_COPIES }); } catch (error) { log(error); } // 가리지 못해도 켠다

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

// 복구하다 끊겼으면 DB 가 제자리에 없을 수 있다. 빈 DB 를 새로 만들기 전에 원래 자료를 돌려놓는다
if (settleRestore(dataDir)) log('복구하다 끊긴 것이 있어 복구하기 전의 자료로 돌려놓았습니다');
const store = new Store(path.join(dataDir, 'hub.db'));
// 베이스 기본값 위에 이 PC 의 설정을 덮는다. 새 버전에서 늘어난 기본값은 그대로 적용된다
const config = { ...readJson(path.join(BASE, 'config', 'defaults.json')), ...store.setting('config', {}) };
const port = Number(process.env.HUB_PORT ?? config.port);
const prompts = Object.fromEntries(['owner', 'lead', 'worker', 'verifier'].map((role) => [role, fs.readFileSync(path.join(BASE, 'prompts', `${role}.md`), 'utf8').trim()]));
const models = [...readJson(path.join(BASE, 'config', 'models.json')), ...(process.env.HUB_FAKE ? [{ id: 'fake', provider: 'fake', model: 'fake', label: '시험용', family: 'fake', efforts: [] }] : [])];

const runner = new Runner({ dataDir, config, port });
const hub = new Hub({ store, blobs: new Blobs(path.join(dataDir, 'snapshots', 'blobs')), attachments: new Attachments(path.join(dataDir, 'attachments')), profiles: new Profiles(path.join(dataDir, 'agents')), runner, copying: new Copying({ dataDir, ...(process.env.HUB_COPIES && { places: [process.env.HUB_COPIES] }) }), cloud, config, prompts, models, base: BASE });
const key = uiKey();
const page = pageServer({ dir: path.join(BASE, 'web', 'dist') });
const devices = new Devices({ store, address: config.remote, log });
const live = new Live(hub, { hello: () => ({ version, build: page.build(), pid: process.pid, restart: system.progress }) });
const backups = new Backups({ hub, dataDir, base: BASE, log });
const close = () => { hub.stop(); backups.stop(); server.close(); server.closeAllConnections(); process.exit(0); };
const system = new System({ hub, live, base: BASE, close });
system.version = version;
system.updater = new Updater({ hub, live, base: BASE, dataDir, port, version, close, isBusy: () => system.building || isBusy(hub) });
system.stale = new Stale({ hub, live, base: BASE, before: startedWith(), lock: path.join(dataDir, 'prepare.lock'), isBusy: () => system.building });
hub.code = system.stale; // 재시작 뒤에 할 일이 이것을 보고 기다린다(core/restart.js)
const health = { method: 'GET', pattern: /^\/health$/, open: true, handle: () => ({ ok: true, version, schema: store.version, pid: process.pid }) };
const server = createServer({ port, key, devices, page, routes: [health, ...deviceRoutes(devices), ...backupRoutes(backups), ...agentRoutes(hub), ...systemRoutes(system), ...uiRoutes(hub, system)], ready, log });

process.on('uncaughtException', (error) => { log(error); });
process.on('unhandledRejection', (error) => { log(error); });
server.on('error', (error) => { log(error.code === 'EADDRINUSE' ? `포트 ${port} 를 이미 쓰고 있습니다. 허브가 이미 켜져 있는지 확인해 주세요` : error); process.exit(1); });
server.listen(port, '127.0.0.1', async () => {
  console.log(`허브 v${version} · http://127.0.0.1:${port}`);
  await ready;
  // 새 실행은 도구 검사의 사본을 확인한 뒤에 시작한다. 이미 도는 실행은 기다리지 않고 바로 이어 읽는다
  runner.prepare().then(({ state, at, why }) => {
    if (state === 'old') log(`도구 검사 코드에 문제가 있어 ${new Date(at).toLocaleString('ko-KR')} 에 확인한 앞의 사본으로 돕니다. 고친 뒤 재시작하면 새 코드를 씁니다\n${why}`);
    if (state === 'none') log(`도구 검사 코드가 고장 났고 앞의 정상 사본도 없어 새 실행을 시작하지 않습니다. 고친 뒤 재시작해 주세요\n${why}`);
    hub.touch(null);
    hub.tick();
  }).catch(log);
  hub.start();
  system.refreshLogins().catch(log);
  // 서버가 켜져 있는 동안에도 CLI 는 저절로 새로워진다
  const askVersions = () => { hub.refreshVersions().catch(log); };
  askVersions();
  // Codex 의 모델 목록은 켤 때 로그인을 확인한 뒤 처음 묻는다(refreshLogins)
  setInterval(() => { askVersions(); system.refreshModels().catch(log); }, VERSIONS_MS).unref();
  system.updater.start();
  backups.start();
  system.stale.start();
});
