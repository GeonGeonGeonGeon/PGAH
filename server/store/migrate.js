// DB 구조를 이 버전에 맞춘다: node migrate.js <hub.db>. 업데이트가 서버를 켜기 전에(scripts/update.js), 재시작이 사본으로 확인할 때(scripts/check.js) 따로 부른다.
// 백업은 남기지 않는다. 업데이트는 먼저 남겼고, 확인은 사본으로 한다.
import { Store } from './db.js';

try {
  const store = new Store(process.argv[2], { backup: false });
  console.log(`DB 구조 ${store.version}`);
  store.close();
} catch (error) { console.error(error.message); process.exitCode = 1; }
