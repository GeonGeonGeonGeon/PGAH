// 프로세스 트리 끝내기: 하위까지 모두 끝난 뒤에 돌아오고, 남의 프로세스는 건드리지 않는다.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { alive, killTree, sweepTree } from '../server/runner/processes.js';

const WAIT = 'setInterval(() => {}, 1000)';
// 자기 번호를 적고 자식을 띄우는 일을 세 겹 한다
const nest = (depth) => `console.log(process.pid); ${depth ? `require('child_process').spawn(process.execPath, ['-e', ${JSON.stringify(nest(depth - 1))}], { windowsHide: true, stdio: ['ignore', 'inherit', 'ignore'] });` : ''} ${WAIT}`;

async function tree(t) {
  const root = spawn(process.execPath, ['-e', nest(2)], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
  let text = '';
  await new Promise((resolve) => { root.stdout.on('data', (chunk) => { text += chunk; if (text.trim().split('\n').length === 3) resolve(); }); });
  const pids = text.trim().split('\n').map(Number);
  t.after(() => { for (const pid of pids) try { process.kill(pid); } catch { /* 이미 끝남 */ } });
  return pids;
}

describe('프로세스 트리 끝내기', { concurrency: true }, () => {
  for (const [name, kill] of process.platform === 'win32' ? [['작업 개체로 묶어서', killTree], ['taskkill 로', sweepTree]] : [['멈춰 세운 뒤 한꺼번에', killTree]]) {
    test(`${name} 끝내면 돌아왔을 때 손자까지 없고 옆의 것은 남는다`, { timeout: 30_000 }, async (t) => {
      const [mine, other] = await Promise.all([tree(t), tree(t)]);
      await kill(mine[0]);
      assert.deepEqual(mine.map(alive), [false, false, false]);
      assert.deepEqual(other.map(alive), [true, true, true]);
      await kill(mine[0]); // 이미 끝난 것을 다시 끝내도 탈이 없다
      assert.deepEqual(other.map(alive), [true, true, true]);
    });
  }

  test('PowerShell 5.1 이 BOM 없이 읽어도 깨지지 않게 kill-tree.ps1 은 ASCII 로만 쓴다', () => {
    assert.match(fs.readFileSync(new URL('../server/runner/kill-tree.ps1', import.meta.url), 'latin1'), /^[\x00-\x7f]+$/);
  });
});
