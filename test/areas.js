// 시험을 영역으로 나눈 목록. 어느 시험이 어느 영역인지는 여기 한 곳에만 적는다.
//   npm run test:screen                              그 영역만 돌린다
//   npm run test:screen -- --test-name-pattern=백업   뒤에 적은 것은 node --test 에 그대로 넘긴다
//   node test/areas.js                               영역마다 어떤 파일이 드는지 보인다
// 새 시험은 아래에 이름을 더한다. 잊어도 빠지지 않는다: 이름 규칙(RULES)에 맞으면 그 영역, 아니면 REST 에서 돌고 그렇다고 알린다.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const words = (text) => text.trim().split(/\s+/);
export const AREAS = {
  flow: { what: '문제·배정·계획·검증·보고·기억·담당·현황의 규칙', files: words(`
    after-report after-restart agent-split confirm-unverified consent engine evidence-fresh flow foreign foreign-orders foreign-rerun foreign-rerun-text
    memory memory-agents-check memory-choose memory-shared orders orders-recheck orders-trouble overview overview-speed parallel parallel-verify
    partial-reason plan-risk profile-edit project-agents projects prompt-text read-only-leads rework rules-retract small-fix split split-trouble steer verify`) },
  files: { what: '파일 자리·기록·되돌리기·작업 사본·합치기·첨부', files: words(`
    busy-files change-reason cleanup copies copies-trouble copies-undo doc-keep doc-seats files keep keep-trouble md-image merge seats seats-hook seats-trouble
    snapshot snapshot-again snapshot-cut split-snapshot undo-busy undo-cut-check undo-keep undo-lab workcopy`) },
  ai: { what: 'AI 실행·훅·명령 판별·한도·금액·멈춤·헛돌기·모델·웹 연동', files: words(`
    adapters cause-codes claude-version client cloud-flow cloud-send codex-stdin commands commands-guard danger-trouble first-version hidden hook hook-judge
    late-end left-notice lost-run model-list model-version outage outage-again outage-trouble paid precheck repeat-fail stall stall-check stall-wide
    stop-check sweeps switch-model unknown-tool usage usage-budget usage-cost-check usage-prices usage-split wait-now`) },
  screen: { what: '화면이 쓰는 값과 표시', files: words(`
    backup-screen card-answers card-follow composer-fix copies-screen draft-windows first-run list-search md-reader memory-cards screen shortcuts
    small-fix-view spent stay-after-answer stopped-state trains trains-motion wait-reason`) },
  setup: { what: '설치·업데이트·백업·포트·트레이·원격·리눅스·저장소 깨끗함', files: words(`
    areas backup linux port project-separation-check release remote repo-clean setup-claude-version stale tray update-busy update-lab-stuck upgrade-records`) },
  process: { what: '진짜 서버·중계·훅을 띄우는 process-*', files: [] },
};
const RULES = [[/^process-/, 'process'], [/-screen$/, 'screen']];
const REST = 'flow';
// 진짜 서버를 여럿 띄우면 PC 가 꽉 차 시간 제한에 걸린다
const GENTLE = { process: ['--test-concurrency=3'] };

const END = '.test.js';
// listed 가 false 면 목록에도 이름 규칙에도 없어 REST 로 보낸 것이다
export function areaOf(file) {
  const name = path.basename(file, END);
  const area = Object.keys(AREAS).find((key) => AREAS[key].files.includes(name)) ?? RULES.find(([rule]) => rule.test(name))?.[1];
  return { area: area ?? REST, listed: Boolean(area) };
}
export const testFiles = (dir = import.meta.dirname) => fs.readdirSync(dir).filter((name) => name.endsWith(END)).sort();
export const unlisted = (files = testFiles()) => files.filter((file) => !areaOf(file).listed);
export const notice = (files) => `목록에 없어 ${REST} 영역에서 도는 시험: ${files.join(', ')}. test/areas.js 의 맞는 영역에 이름을 더해 주세요`;

if (import.meta.main) {
  const [area, ...options] = process.argv.slice(2);
  const strays = unlisted();
  if (strays.length) console.log(notice(strays));
  if (area && !Object.hasOwn(AREAS, area)) {
    console.error(`모르는 영역입니다: ${area}. 쓸 수 있는 것: ${Object.keys(AREAS).join(', ')}`);
    process.exit(2);
  }
  const inside = (key) => testFiles().filter((file) => areaOf(file).area === key);
  if (!area) {
    for (const [key, { what }] of Object.entries(AREAS)) console.log(`\ntest:${key} — ${what} (${inside(key).length}개)\n  ${inside(key).join(' ')}`);
  } else {
    const files = inside(area);
    // 파일을 주지 않고 node --test 를 부르면 엉뚱한 것까지 찾아 돌린다
    if (!files.length) { console.error(`${area} 영역에 시험이 없습니다`); process.exit(1); }
    console.log(`${area} 영역의 시험 파일 ${files.length}개를 돌립니다`);
    const { status } = spawnSync(process.execPath, ['--test', ...(GENTLE[area] ?? []), ...options, ...files.map((file) => path.join(import.meta.dirname, file))], { stdio: 'inherit', windowsHide: true });
    process.exitCode = status ?? 1;
  }
}
