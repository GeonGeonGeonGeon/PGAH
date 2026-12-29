// 브라우저를 창 없이 띄우고 개발자 도구 통로(CDP)로 누른다. screen-check 와 spent-check 가 함께 쓴다.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { sleep, until } from './lab.js';

const EDGE = ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Google/Chrome/Application/chrome.exe'].find((file) => fs.existsSync(file));

const ANSWER_MS = 60_000; // PC 가 붐벼도 이보다 늦지는 않다

export async function openBrowser(folder) {
  const child = spawn(EDGE, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${folder}`, '--no-first-run', '--window-size=1400,900', 'about:blank'], { stdio: 'ignore', windowsHide: true });
  const port = await until(() => { try { return fs.readFileSync(path.join(folder, 'DevToolsActivePort'), 'utf8').split('\n')[0]; } catch { return null; } }, '브라우저 켜기');
  const target = await until(async () => { try { return (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((item) => item.type === 'page'); } catch { return null; } }, '브라우저 화면');
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
  const waiting = new Map(); const errors = []; let last = 0;
  socket.onmessage = ({ data }) => {
    const message = JSON.parse(data);
    if (message.id) { waiting.get(message.id)?.(message); waiting.delete(message.id); }
    if (message.method === 'Runtime.exceptionThrown') errors.push(message.params.exceptionDetails.exception?.description ?? message.params.exceptionDetails.text);
  };
  // 브라우저가 먼저 죽거나 끄라는 말에 답하지 않고 끝나면 답이 영영 오지 않는다. 기다리던 것을 모두 오류로 끝내야 시험이 걸리지 않는다
  const giveUp = (why) => { for (const answer of waiting.values()) answer({ error: { message: why } }); waiting.clear(); };
  socket.onclose = () => giveUp('브라우저와 끊김');
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    if (socket.readyState !== WebSocket.OPEN) { reject(new Error('브라우저와 끊김')); return; }
    const id = last += 1;
    const late = setTimeout(() => { waiting.delete(id); reject(new Error(`브라우저가 답하지 않음: ${method}`)); }, ANSWER_MS);
    waiting.set(id, (answer) => { clearTimeout(late); if (answer.error) reject(new Error(answer.error.message)); else resolve(answer.result); });
    socket.send(JSON.stringify({ id, method, params }));
  });
  await send('Runtime.enable'); await send('Page.enable');
  const run = async (code) => { const answer = await send('Runtime.evaluate', { expression: code, returnByValue: true, awaitPromise: true }); if (answer.exceptionDetails) throw new Error(answer.exceptionDetails.exception?.description); return answer.result.value; };
  const text = () => run('document.body.innerText');
  // 글이 맞는 단추의 한가운데. 다른 것에 가려져 있거나 쓸 수 없으면 null
  const spot = (label) => run(`(() => {
    const button = [...document.querySelectorAll('button')].find((item) => item.innerText.replace(/^[▸▾]\\s*/, '').trim() === ${JSON.stringify(label)} && !item.disabled);
    if (!button) return null;
    button.scrollIntoView({ block: 'center' });
    const box = button.getBoundingClientRect(); const at = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    return box.width && button.contains(document.elementFromPoint(at.x, at.y)) ? at : null;
  })()`);
  const press = async (label) => {
    const at = await until(() => spot(label), `누를 수 있는 단추: ${label}`, 10_000);
    for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, ...at, button: 'left', clickCount: 1 });
  };
  return {
    send, run, text, spot, press, errors,
    open: (url) => send('Page.navigate', { url }),
    shows: (words, ms = 10_000) => until(async () => (await text()).includes(words), `화면에 '${words}'`, ms).catch(async (error) => { throw new Error(`${error.message}\n--- 화면 ---\n${await text()}`); }),
    shot: async (file) => fs.writeFileSync(file, Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).data, 'base64')),
    async close() { const closed = new Promise((resolve) => { child.once('exit', resolve); }); await send('Browser.close').catch(() => {}); await Promise.race([closed, sleep(5000)]); if (child.exitCode === null) child.kill(); },
  };
}
