// 고친 직후의 문법 검사. 확실한 오류만 알린다. JS·TS 계열과 JSON, Python(설치돼 있으면)만 본다.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

// 훅은 사본으로 돈다(copies.js). 사본에는 패키지가 없어, 사본의 package.json 에 적힌 허브 폴더(hub)에서 찾는다
function parser() {
  const own = path.join(import.meta.dirname, '..', '..', 'package.json');
  const { hub } = JSON.parse(fs.readFileSync(own, 'utf8'));
  return import(pathToFileURL(createRequire(hub ? path.join(hub, 'package.json') : own).resolve('rolldown/parseAst')));
}

const LANGS = { '.js': ['jsx', 'tsx'], '.mjs': ['jsx', 'tsx'], '.cjs': ['jsx', 'tsx'], '.jsx': ['jsx'], '.ts': ['ts'], '.mts': ['ts'], '.cts': ['ts'], '.tsx': ['tsx'] };
export const canCheck = (file) => { const ext = path.extname(file).toLowerCase(); return Boolean(LANGS[ext]) || ['.json', '.py'].includes(ext); };

// 오류 글 또는 null. .js 는 JSX 나 타입이 섞여 있을 수 있어 둘 다 안 될 때만 오류다
export async function syntaxError(file, text) {
  const ext = path.extname(file).toLowerCase();
  if (LANGS[ext]) {
    const { parseAst } = await parser();
    let first = null;
    for (const lang of LANGS[ext]) {
      try { parseAst(text, { lang }); return null; } catch (error) { first ??= error.message; }
    }
    // CommonJS 는 맨 바깥의 return 을 허용한다
    return /'return' statement can only be used/.test(first) ? null : first.split('\n').slice(1, 6).join('\n');
  }
  if (ext === '.json') {
    if (/\/\/|\/\*/.test(text.replace(/"(?:\\.|[^"\\\n])*"/g, '""'))) return null; // 주석을 허용하는 설정 파일. 글 안의 https:// 는 주석이 아니다
    try { JSON.parse(text.replace(/^\uFEFF/, '')); return null; } catch (error) { return error.message; }
  }
  if (ext === '.py') {
    const done = spawnSync(process.platform === 'win32' ? 'python' : 'python3', ['-c', 'import ast,sys; ast.parse(sys.stdin.buffer.read(), sys.argv[1])', path.basename(file)], { input: text, encoding: 'utf8', windowsHide: true, timeout: 10_000, env: { ...process.env, PYTHONIOENCODING: 'utf-8' } });
    return /(Syntax|Indentation|Tab)Error/.test(done.stderr ?? '') ? done.stderr.trim().split('\n').slice(-4).join('\n') : null;
  }
  return null;
}
