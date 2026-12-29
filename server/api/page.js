// 빌드한 화면(web/dist)을 내려준다. 첫 화면을 줄 때 열쇠를 쿠키로 심어, 화면을 연 브라우저만 요청을 보낼 수 있게 한다.
// 무엇을 심을지는 http.js 가 정한다. 등록 안 한 바깥 기기에는 심지 않는다(null). 화면 파일에는 사용자의 자료가 없어 등록 화면을 띄우도록 그대로 준다.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.json': 'application/json' };
// 화면 안에 들어온 글이 스크립트로 돌지 못하게 한다. 부품이 만드는 style 속성은 허용한다
const POLICY = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
const MISSING = '<!doctype html><html lang="ko"><meta charset="utf-8"><title>허브</title><p>화면이 아직 만들어지지 않았습니다. 설치 폴더에서 <code>setup.bat</code> 을 실행한 뒤 새로고침해 주세요.</p>';

export function pageServer({ dir }) {
  const index = path.join(dir, 'index.html');
  const read = (file) => { try { return fs.readFileSync(file); } catch { return null; } };
  const page = (pathname, response, cookie) => {
    let name;
    try { name = decodeURIComponent(pathname); } catch { name = '/'; }
    const file = path.join(dir, path.normalize(name));
    const found = file.startsWith(dir + path.sep) && file !== index && TYPES[path.extname(file)] ? read(file) : null;
    if (found) {
      // 빌드한 파일은 이름에 내용 해시가 있어 오래 두어도 된다
      response.writeHead(200, { 'content-type': `${TYPES[path.extname(file)]}; charset=utf-8`, 'cache-control': name.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache', 'x-content-type-options': 'nosniff' });
      response.end(found);
      return;
    }
    if (path.extname(name)) { response.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }); response.end('없는 파일입니다'); return; }
    response.writeHead(200, {
      'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'content-security-policy': POLICY, 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer',
      ...(cookie && { 'set-cookie': cookie }),
    });
    response.end(read(index) ?? MISSING);
  };
  // 새로 빌드했는지 화면이 알아보는 값
  page.build = () => { const html = read(index); return html ? crypto.createHash('sha1').update(html).digest('hex').slice(0, 12) : ''; };
  return page;
}
