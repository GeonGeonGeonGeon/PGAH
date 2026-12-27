// 실행에 붙일 MCP. 개인 전역 설정은 빼고 프로젝트 폴더 안의 것만 쓴다. 코드그래프는 색인이 있을 때만 붙인다(7장).
import fs from 'node:fs';
import path from 'node:path';

const expand = (value) => {
  if (typeof value === 'string') return value.replace(/\$\{(\w+)(?::-([^}]*))?\}/g, (_, name, fallback) => process.env[name] ?? fallback ?? '');
  if (Array.isArray(value)) return value.map(expand);
  return value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key, expand(item)])) : value;
};

function codegraph(cwd) {
  const script = path.join(process.env.APPDATA ?? '', 'npm', 'node_modules', '@colbymchenry', 'codegraph', 'npm-shim.js');
  if (!fs.existsSync(path.join(cwd, '.codegraph')) || !fs.existsSync(script)) return {};
  return { codegraph: { command: process.execPath, args: [script, 'serve', '--mcp'], env: { CODEGRAPH_MCP_TOOLS: 'explore,node,search,callers,callees,impact' } } };
}

// 프로젝트의 MCP 는 파일을 고칠 수도 있어서 읽기 전용 실행에는 붙이지 않는다
export function projectServers(cwd, readOnly) {
  let own = {};
  if (!readOnly) { try { own = JSON.parse(fs.readFileSync(path.join(cwd, '.mcp.json'), 'utf8')).mcpServers ?? {}; } catch { /* 없으면 붙이지 않는다 */ } }
  const { hub, ...rest } = expand(own);
  return { ...rest, ...codegraph(cwd) };
}
