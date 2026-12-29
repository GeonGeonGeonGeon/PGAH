// 다 쓴 임시 파일을 제자리로 옮긴다. 윈도우는 다른 프로그램이 읽고 있는 파일을 덮어쓰지 못해(EPERM) 잠깐 기다리며 다시 해 본다.
import fs from 'node:fs';

const BUSY = ['EPERM', 'EBUSY', 'EACCES'];
const WAIT_MS = 20;
const TURNS = 25;

export function replaceFile(temp, file) {
  for (let turn = 1; ; turn += 1) {
    try { fs.renameSync(temp, file); return; } catch (error) {
      if (!BUSY.includes(error.code) || turn >= TURNS) { fs.rmSync(temp, { force: true }); throw error; }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, WAIT_MS);
    }
  }
}
