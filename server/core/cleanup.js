// 정리(8장). 닫은 지 30일 지난 문제의 첨부와 보관본을 보여 주고, 사용자가 확인하면 지운다. 대화·보고·진행 기록은 DB 에 남는다.
// 실행 폴더에도 고치기 전 원본과 긴 출력이 남아 있어 함께 지운다. 다른 문제가 함께 쓰는 파일은 남긴다.
import fs from 'node:fs';
import path from 'node:path';
import { RuleError } from './states.js';

const KEEP_DAYS = 30;
const DAY = 86_400_000;

function sizeOf(place) {
  const stat = fs.statSync(place, { throwIfNoEntry: false });
  if (!stat) return null;
  return stat.isDirectory() ? fs.readdirSync(place).reduce((sum, name) => sum + (sizeOf(path.join(place, name)) ?? 0), 0) : stat.size;
}

// 오래된 문제만 쓰는 것. rows 는 [문제 번호, 이름] 목록
function onlyOld(rows, old) {
  const kept = new Set(rows.filter(([issueId]) => !old.has(issueId)).map(([, name]) => name));
  return [...new Map(rows.filter(([issueId, name]) => name && old.has(issueId) && !kept.has(name)).map(([issueId, name]) => [name, issueId]))];
}

function plan(hub, ids = null) {
  const issues = hub.store.all("SELECT id, title, project_id, closed_at FROM issues WHERE status <> 'open' AND closed_at <= ? ORDER BY closed_at", hub.now() - KEEP_DAYS * DAY).filter((issue) => !ids || ids.includes(issue.id));
  const old = new Set(issues.map((issue) => issue.id));
  const attached = hub.store.all('SELECT issue_id, hash FROM attachments').map((row) => [row.issue_id, row.hash]);
  const saved = [
    ...hub.store.all('SELECT issue_id, before_hash, after_hash FROM snapshots').flatMap((row) => [[row.issue_id, row.before_hash], [row.issue_id, row.after_hash]]),
    ...hub.store.all('SELECT issue_id, items_json FROM undos').flatMap((undo) => undo.items.flatMap((item) => [[undo.issue_id, item.from], [undo.issue_id, item.to]])),
    ...hub.store.all('SELECT issue_id, before_hash, after_hash FROM copy_changes').flatMap((row) => [[row.issue_id, row.before_hash], [row.issue_id, row.after_hash]]),
    ...hub.store.all('SELECT issue_id, own_json FROM snapshots WHERE own_json IS NOT NULL').flatMap((row) => row.own.flat().map((hash) => [row.issue_id, hash])),
    ...hub.store.all('SELECT a.issue_id, c.merge_json FROM copies c JOIN assignments a ON a.id = c.assignment_id WHERE c.merge_json IS NOT NULL').flatMap((row) => Object.values(row.merge.own ?? {}).flat(2).map((hash) => [row.issue_id, hash])),
  ];
  const places = [
    ...onlyOld(attached, old).map(([hash, issueId]) => [hub.attachments.folder(hash), issueId]),
    ...onlyOld(saved, old).map(([hash, issueId]) => [hub.blobs.file(hash), issueId]),
    ...hub.store.all('SELECT id, issue_id FROM runs').filter((run) => old.has(run.issue_id)).map((run) => [hub.runner.dir(run.id), run.issue_id]),
    ...hub.store.all('SELECT id, issue_id FROM assignments').filter((item) => old.has(item.issue_id)).map((item) => [hub.runner.outputDir(item.id), item.issue_id]),
  ].map(([place, issueId]) => ({ place, issueId, bytes: sizeOf(place) })).filter((item) => item.bytes !== null);
  // 작업 전후를 견줄 때 쓰는 git 사본은 다음 실행이 다시 만든다
  const projects = new Map(issues.filter((issue) => places.some((item) => item.issueId === issue.id)).map((issue) => [issue.project_id, issue.id]));
  for (const [projectId, issueId] of projects) {
    const place = path.join(hub.blobs.dir, '..', 'git', String(projectId));
    const bytes = sizeOf(place);
    if (bytes !== null) places.push({ place, issueId, bytes });
  }
  return { issues, places };
}

export function cleanupView(hub) {
  const { issues, places } = plan(hub);
  const sum = (list) => list.reduce((total, item) => total + item.bytes, 0);
  return {
    days: KEEP_DAYS, bytes: sum(places), busy: isBusy(hub),
    issues: issues.map((issue) => ({ id: issue.id, title: issue.title, closedAt: issue.closed_at, items: places.filter((item) => item.issueId === issue.id) })).filter((issue) => issue.items.length)
      .map(({ items, ...issue }) => ({ ...issue, bytes: sum(items) })),
  };
}

// 도는 중인 실행이나 사본 합치기가 같은 내용을 방금 보관했을 수 있어, 아무것도 돌지 않을 때만 지운다. 업데이트도 이때를 기다린다
export const isBusy = (hub) => Boolean(hub.store.one("SELECT id FROM runs WHERE status IN ('starting', 'running') LIMIT 1") ?? hub.store.one("SELECT id FROM tidies WHERE status = 'running' LIMIT 1") ?? hub.store.one("SELECT id FROM copies WHERE stage = 'merging' LIMIT 1"));

// ids 는 화면에 보였던 문제. 그 사이 다시 연 문제는 빠진다
export function cleanUp(hub, ids) {
  if (!Array.isArray(ids) || !ids.length) throw new RuleError('정리할 문제가 없습니다');
  if (isBusy(hub)) throw new RuleError('일이 도는 동안에는 정리할 수 없습니다. 끝나거나 멈춘 뒤에 다시 눌러 주세요');
  const { places } = plan(hub, ids);
  for (const { place } of places) fs.rmSync(place, { recursive: true, force: true });
  hub.touch(null);
  return { bytes: places.reduce((sum, item) => sum + item.bytes, 0) };
}
