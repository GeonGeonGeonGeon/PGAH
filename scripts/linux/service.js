// systemd 서비스(pgah.service)의 글을 만든다. setup.sh 가 /etc/systemd/system 에 넣는다.
//   node scripts/linux/service.js            글을 내보낸다
//   node scripts/linux/service.js --wait     허브가 켜졌는지 기다려 본다
import os from 'node:os';
import path from 'node:path';
import { base, health, how, sleep, url } from '../launch.js';

const WAIT_MS = 5 * 60_000; // 새 코드가 있으면 켜기 전에 의존성과 화면을 준비한다

// systemd 가 뜻을 두는 글자를 글 그대로 가게 한다. 실행 줄에서는 $ 도 변수로 읽는다
const plain = (text) => String(text).replace(/[\\"]/g, '\\$&').replaceAll('%', '%%');
const word = (text) => `"${plain(text).replaceAll('$', '$$$$')}"`;

// KillMode=process: 서비스를 끄거나 다시 켤 때 실행 중인 AI(중계)와, 업데이트가 켠 새 서버까지 끝내지 않는다. 허브는 ExecStop 이 끈다
// OOMPolicy=continue: 메모리가 모자라 AI 하나가 끝나도 허브까지 끝내지 않는다
export function unitText({ folder = base, node = process.execPath, user = os.userInfo().username, home = os.homedir(), env = process.env } = {}) {
  const dirs = [...new Set([path.posix.dirname(node), `${home}/.local/bin`, '/usr/local/sbin', '/usr/local/bin', '/usr/sbin', '/usr/bin', '/sbin', '/bin'])];
  const values = { PATH: dirs.join(':'), HOME: home, LANG: 'C.UTF-8', ...Object.fromEntries(['HUB_DATA', 'HUB_PORT'].filter((name) => env[name]).map((name) => [name, env[name]])) };
  const at = (...names) => word(path.posix.join(folder, ...names));
  return `# PGAH 의 scripts/linux/setup.sh 가 만들었다. 다시 실행하면 덮어쓴다
[Unit]
Description=PGAH agent hub
Wants=network-online.target
After=network-online.target

[Service]
Type=simple
User=${user}
WorkingDirectory=${folder.replaceAll('%', '%%')}
${Object.entries(values).map(([name, value]) => `Environment="${name}=${plain(value)}"`).join('\n')}
ExecStart=${word(node)} ${at('scripts', 'linux', 'keep.js')}
ExecStop=${word(node)} ${at('scripts', 'stop.js')}
Restart=always
RestartSec=10
KillMode=process
OOMPolicy=continue
TimeoutStopSec=30

[Install]
WantedBy=multi-user.target
`;
}

async function wait() {
  console.log('허브가 켜지기를 기다립니다');
  for (const end = Date.now() + WAIT_MS; Date.now() < end; await sleep(500)) {
    const now = await health();
    if (now?.ok) { console.log(`\n허브 v${now.version} 이 켜졌습니다(${url}). 이제 서버가 켜질 때마다 저절로 켜집니다.\n상태 보기  systemctl status pgah\n끄기  ${how.stop}\n켜기·다시 켜기  ${how.start}`); return; }
  }
  console.error('허브가 켜지지 않았습니다. 까닭은 journalctl -u pgah -n 50 으로 봅니다');
  process.exitCode = 1;
}

if (import.meta.main) { if (process.argv.includes('--wait')) await wait(); else process.stdout.write(unitText()); }
