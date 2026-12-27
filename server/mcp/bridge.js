// CLI 옆에서 도는 stdio MCP 서버. 허브 도구 호출을 서버로 넘기고, 서버가 꺼져 있으면 같은 호출 번호로 다시 보낸다.
// node bridge.js <실행 폴더>
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { askHub } from '../runner/client.js';

const dir = process.argv[2];
const load = (name) => JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'));
const guard = load('guard.json');
const tools = load('tools.json');
const send = (message) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
const OUTPUT_LIMIT = 20_000;

// 등록된 툴은 셸 없이 여기서 실행한다. 서버가 꺼져도 실행이 끊기지 않는다
function execute({ argv, cwd }) {
  return new Promise((resolve) => {
    let output = '';
    const child = spawn(argv[0], argv.slice(1), { cwd, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    for (const stream of [child.stdout, child.stderr]) { stream.setEncoding('utf8'); stream.on('data', (chunk) => { output += chunk; }); }
    child.on('error', (error) => resolve({ exitCode: -1, output: `실행하지 못함: ${error.message}` }));
    child.on('close', (code) => {
      if (output.length > OUTPUT_LIMIT) {
        const file = path.join(dir, `tool-output-${Date.now()}.txt`);
        fs.writeFileSync(file, output);
        output = `${output.slice(0, OUTPUT_LIMIT / 2)}\n… 가운데 생략(전체: ${file}) …\n${output.slice(-OUTPUT_LIMIT / 2)}`;
      }
      resolve({ exitCode: code ?? -1, output });
    });
  });
}

async function call(tool, args) {
  const callId = crypto.randomUUID();
  const result = await askHub(guard, '/agent/tool', { callId, tool, args });
  if (!result.exec) return result;
  const done = await execute(result.exec);
  return askHub(guard, '/agent/tool', { callId: `${callId}:end`, tool, args, phase: { end: { id: callId, ...done } } });
}

readline.createInterface({ input: process.stdin }).on('line', async (line) => {
  let message;
  try { message = JSON.parse(line); } catch { return; }
  const { id, method, params } = message;
  if (id === undefined) return;
  if (method === 'initialize') return send({ id, result: { protocolVersion: params?.protocolVersion ?? '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'hub', version: '1' } } });
  if (method === 'ping') return send({ id, result: {} });
  if (method === 'tools/list') return send({ id, result: { tools } });
  if (method !== 'tools/call') return send({ id, error: { code: -32601, message: 'method not found' } });
  try {
    const result = await call(params.name, params.arguments ?? {});
    return send({ id, result: { content: [{ type: 'text', text: result.text }], isError: Boolean(result.isError) } });
  } catch (error) { return send({ id, result: { content: [{ type: 'text', text: error.message }], isError: true } }); }
});
