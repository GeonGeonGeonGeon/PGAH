// DB 구조를 이 버전에 맞춘다: node migrate.js <hub.db>. 업데이트가 서버를 켜기 전에 따로 부른다(scripts/update.js).
import { Store } from './db.js';

const store = new Store(process.argv[2]);
console.log(`DB 구조 ${store.version}`);
store.close();
