// 홈 화면에 추가할 때 쓰는 PNG 아이콘. 아이폰은 svg 아이콘을 받지 않아, 빌드할 때 public/icon.svg 와 같은 그림을 그려 dist 에 넣는다.
// icon.svg 를 고치면 아래의 모양도 함께 고친다.
import { crc32, deflateSync } from 'node:zlib';

const [BACK, LINE, TOP] = [[37, 60, 90], [161, 202, 255], [109, 156, 254]];
// 32×32 자리에서 점이 모양의 가장자리에서 얼마나 떨어져 있는지. 안쪽이면 음수다
const circle = (cx, cy, r) => (x, y) => Math.hypot(x - cx, y - cy) - r;
const segment = (ax, ay, bx, by) => (x, y) => { const [dx, dy] = [bx - ax, by - ay]; const at = Math.min(1, Math.max(0, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy))); return Math.hypot(x - ax - at * dx, y - ay - at * dy); };
const corner = (cx, side) => (x, y) => ((x - cx) * side >= 0 && y <= 19 ? Math.abs(Math.hypot(x - cx, y - 19) - 3) : Infinity);
const LINES = [segment(16, 11, 16, 16), segment(9, 21, 9, 19), segment(12, 16, 20, 16), segment(23, 19, 23, 21), corner(12, -1), corner(20, 1)];
const SHAPES = [[(x, y) => Math.min(...LINES.map((line) => line(x, y))) - 1.2, LINE], [circle(16, 8, 3.2), TOP], [circle(9, 24, 3), LINE], [circle(23, 24, 3), LINE]];
const rounded = (x, y) => { const [dx, dy] = [Math.abs(x - 16) - 8, Math.abs(y - 16) - 8]; return Math.hypot(Math.max(dx, 0), Math.max(dy, 0)) + Math.min(Math.max(dx, dy), 0) - 8; };

function chunk(type, data) {
  const body = Buffer.concat([Buffer.from(type), data]);
  const [size, check] = [Buffer.alloc(4), Buffer.alloc(4)];
  size.writeUInt32BE(data.length); check.writeUInt32BE(crc32(body));
  return Buffer.concat([size, body, check]);
}
// full 이면 배경이 네모를 꽉 채운다. 기기가 모서리를 깎으므로 그림(inner)은 안쪽으로 줄인다
export function drawIcon({ size, full = false, inner = 1 }) {
  const scale = size * inner / 32;
  const rows = Buffer.alloc(size * (size * 4 + 1));
  for (let row = 0; row < size; row += 1) for (let column = 0; column < size; column += 1) {
    const [x, y] = [(column + 0.5 - size / 2) / scale + 16, (row + 0.5 - size / 2) / scale + 16];
    const cover = (away) => Math.min(1, Math.max(0, 0.5 - away * scale));
    let color = BACK;
    for (const [shape, paint] of SHAPES) { const part = cover(shape(x, y)); if (part) color = color.map((value, index) => value + (paint[index] - value) * part); }
    rows.set([...color.map(Math.round), Math.round(255 * (full ? 1 : cover(rounded(x, y))))], row * (size * 4 + 1) + 1 + column * 4);
  }
  const head = Buffer.alloc(13);
  head.writeUInt32BE(size, 0); head.writeUInt32BE(size, 4); head.set([8, 6], 8);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', deflateSync(rows, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

// public/manifest.json 과 index.html 이 이 이름으로 부른다
const ICONS = { 'icon-192.png': { size: 192 }, 'icon-512.png': { size: 512 }, 'icon-full-512.png': { size: 512, full: true, inner: 0.8 }, 'apple-touch-icon.png': { size: 180, full: true, inner: 0.9 } };
export const appIcons = () => ({
  name: 'app-icons', apply: 'build',
  generateBundle() { for (const [fileName, look] of Object.entries(ICONS)) this.emitFile({ type: 'asset', fileName, source: drawIcon(look) }); },
});
