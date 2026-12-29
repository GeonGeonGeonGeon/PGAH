// 서버 시작점. 켜질 때의 코드를 먼저 적고 나서 나머지를 불러온다. 위에서 함께 import 하면 node 가 모두 읽은 뒤에야 적게 되어,
// 그 사이에 바뀐 파일을 놓친다(api/stale.js).
import './api/started.js';

await import('./api/main.js');
