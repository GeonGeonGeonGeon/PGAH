// 화면이 PC 의 파일을 보는 통로: md 읽기(등록한 프로젝트 안의 md 만)와 프로젝트를 등록할 폴더 고르기.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { liveProjects } from '../core/projects.js';
import { RuleError } from '../core/states.js';
import { isInside } from '../shared/commands.js';

const MAX_MD = 5 * 1024 * 1024;

// file 은 프로젝트 기준 상대 경로이거나 절대 경로. 링크로 프로젝트 밖을 가리키는 것도 막으려고 실제 경로로 견준다
export function readMarkdown(hub, { projectId, file }) {
  const wanted = String(file ?? '').trim().replace(/^file:\/\/\/?/i, '');
  if (!/\.(md|markdown)$/i.test(wanted)) throw new RuleError('md 파일만 열 수 있습니다');
  const projects = liveProjects(hub).sort((a, b) => Number(b.id === projectId) - Number(a.id === projectId));
  let missing = false;
  for (const project of path.isAbsolute(wanted) ? projects : projects.filter((item) => item.id === projectId)) {
    const target = path.resolve(project.path, wanted);
    if (!isInside(target, project.path)) continue;
    let real;
    try { real = fs.realpathSync(target); } catch { missing = true; continue; }
    if (!isInside(real, fs.realpathSync(project.path))) continue;
    const stat = fs.statSync(real);
    if (stat.size > MAX_MD) throw new RuleError('너무 큰 파일입니다(5MB 까지)');
    return { name: path.basename(target), path: path.relative(project.path, target).replace(/\\/g, '/'), full: target, projectId: project.id, project: project.name, text: fs.readFileSync(real, 'utf8').replace(/^\uFEFF/, ''), changedAt: stat.mtimeMs };
  }
  throw new RuleError(missing ? `파일이 없습니다: ${wanted}` : '등록한 프로젝트 폴더 안의 md 만 열 수 있습니다');
}

const HIDDEN = /^([.$]|system volume information$|recovery$|node_modules$)/i;
export function listFolders(value) {
  const wanted = String(value ?? '').trim();
  if (!wanted) {
    const drives = 'CDEFGHIJKLMNOPQRSTUVWXYZAB'.split('').map((letter) => `${letter}:\\`).filter((drive) => fs.existsSync(drive));
    return { path: '', parent: null, folders: [{ name: '내 폴더', path: os.homedir() }, ...drives.map((drive) => ({ name: drive, path: drive }))] };
  }
  const dir = path.resolve(wanted);
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { throw new RuleError(`열 수 없는 폴더입니다: ${wanted}`); }
  const folders = entries.filter((entry) => entry.isDirectory() && !HIDDEN.test(entry.name)).map((entry) => ({ name: entry.name, path: path.join(dir, entry.name) }));
  return { path: dir, parent: path.dirname(dir) === dir ? '' : path.dirname(dir), folders: folders.sort((a, b) => a.name.localeCompare(b.name, 'ko')) };
}
