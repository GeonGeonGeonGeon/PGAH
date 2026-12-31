// 트레이를 화면에 띄우지 않고 볼 수 있는 것만 본다. 진짜로 띄워 메뉴를 눌러 보는 것은 node test/tray-check.js 다.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { openTray, script } from '../scripts/tray.js';

test('트레이 스크립트는 PowerShell 5.1 이 한글까지 바르게 읽는다', { skip: process.platform !== 'win32' && '윈도우 전용: 트레이와 PowerShell 5.1 은 윈도우에만 있다' }, () => {
  assert.equal(fs.readFileSync(script).subarray(0, 3).toString('hex'), 'efbbbf', 'BOM 이 없으면 한글이 깨진다');
  const command = `$errors = $null; $tree = [Management.Automation.Language.Parser]::ParseFile($env:TRAY_SCRIPT, [ref]$null, [ref]$errors)
    $errors | ForEach-Object { $_.Message }
    $texts = $tree.FindAll({ $args[0] -is [Management.Automation.Language.StringConstantExpressionAst] }, $true).Value
    [string]::Join(',', ([int[]][char[]]($texts | Where-Object { $_ -like '*' + [char]0xD2B8 + [char]0xB808 + [char]0xC774 + ' *' } | Select-Object -First 1)))`;
  const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], { encoding: 'utf8', windowsHide: true, env: { ...process.env, TRAY_SCRIPT: script } }).trim();
  assert.equal(String.fromCharCode(...out.split(',')), '트레이 닫기');
});

test('트레이를 끄거나 띄울 수 없어도 켜는 일은 이어진다', async () => {
  const { HUB_NO_TRAY, SystemRoot } = process.env;
  try {
    process.env.HUB_NO_TRAY = '1';
    assert.equal(await openTray(), false);
    delete process.env.HUB_NO_TRAY;
    process.env.SystemRoot = 'C:\\없는 폴더'; // PowerShell 을 찾지 못한다
    assert.equal(await openTray(), false);
  } finally {
    process.env.SystemRoot = SystemRoot;
    if (HUB_NO_TRAY === undefined) delete process.env.HUB_NO_TRAY; else process.env.HUB_NO_TRAY = HUB_NO_TRAY;
  }
});
