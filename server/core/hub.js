// 허브의 중심. 상태는 모두 DB 에 있고, 이 객체는 저장소·실행기·시계를 묶어 주기적으로 굴린다. CLI 는 모른다.
import { EventEmitter } from 'node:events';
import { issuesBehind, schedule } from './schedule.js';
import { ENV, probeNow, sweepLimits } from './limits.js';
import { sweepStalls } from './stall.js';
import { onEvents, onExit, recoverRuns } from './runs.js';
import { post } from './inbox.js';
import { Models } from './models.js';
import { lockedByChildren, outsideOf } from './paths.js';
import { passNotes } from './keep.js';
import { freeSeats } from './seats.js';
import { resumeTidies, retryTidies } from './tidy.js';
import { resumeSweeps } from './sweeps.js';
import { resumeCopies } from './workcopies.js';
import { resumeLandings, sweepLandings } from './landing.js';
import { restartFor } from './restart.js';
import { resumeClouds, sweepClouds } from './cloud.js';

export class Hub extends EventEmitter {
  #timer = null; #ticking = false; #again = false; #lastSweep = 0; #modelAsks = 0;

  // cloud 는 클로드 코드 웹으로 보내는 함수들(runner/cloud.js)
  constructor({ store, blobs, attachments = null, profiles, runner, copying = null, cloud = null, config, models, prompts, base = null, now = Date.now }) {
    super();
    this.setMaxListeners(0);
    Object.assign(this, { store, blobs, attachments, profiles, runner, copying, cloud, config, prompts, base, now });
    this.models = new Models(models, store.setting('codexModels', []));
    this.code = null; // 도는 코드가 폴더의 것보다 옛것인지 아는 것(api/stale.js). 서버의 본문이 켜기 전에 넣는다
    this.startedAt = now(); // 이보다 먼저 시작한 실행이 사라졌으면 서버도 함께 꺼졌던 것이다
    runner.connect({ events: (...args) => onEvents(this, ...args), exit: (...args) => onExit(this, ...args) });
  }

  start() {
    this.store.tx(() => probeNow(this, ENV));
    resumeLandings(this); // 원본에 쓰다 만 것을 끝낸 뒤에 다른 일을 잇는다
    recoverRuns(this);
    resumeSweeps(this);
    resumeTidies(this);
    resumeCopies(this);
    resumeClouds(this);
    this.tick();
    this.#timer = setInterval(() => this.tick(), this.config.tickMs);
  }

  stop() { this.closed = true; clearInterval(this.#timer); this.runner.close(); }

  // 화면에 바뀐 것을 알린다. 이 문제가 끝나기를 기다리는 문제도 막고 있는 작업의 상태를 보이므로 함께 알린다
  touch(issueId) { this.store.after(() => { this.emit('change', issueId); if (issueId) for (const id of issuesBehind(this, issueId)) this.emit('change', id); }); }

  // 별칭으로 고르는 모델의 실제 버전을 다시 묻는다. 묻지 못하면 옛 버전을 남기지 않고 버전 없이 보인다
  async refreshVersions() {
    const next = await this.runner.versions().catch(() => ({}));
    if (!this.closed && this.models.setRunning(next)) this.touch(null);
  }

  // Codex 의 모델 목록을 다시 묻는다. 묻지 못하거나 로그인되어 있지 않으면(ask 가 false) 파일의 목록을 쓴다
  async refreshModels(ask = true) {
    const turn = this.#modelAsks += 1;
    const answer = ask ? await this.runner.models().catch(() => null) : null;
    // 그 사이에 다시 물었으면 늦게 온 앞의 답은 버린다
    if (this.closed || turn !== this.#modelAsks || !this.models.setCodex(answer)) return;
    this.store.tx(() => { if (answer) this.store.setSetting('codexModels', this.models.remembered()); this.touch(null); });
  }

  // 한 바퀴: 끝난 배정의 파일 자리 놓기 → 한도 풀기 → 준비된 배정 시작 → 헛돌기 점검. 도는 중에 또 부르면 끝난 뒤 한 번 더 돈다
  tick() {
    if (this.#ticking) { this.#again = true; return; }
    this.#ticking = true;
    try {
      do {
        this.#again = false;
        this.store.tx(() => { freeSeats(this); passNotes(this); sweepLandings(this); sweepLimits(this); schedule(this); retryTidies(this); });
        if (this.now() - this.#lastSweep >= this.config.sweepMs) { this.#lastSweep = this.now(); this.store.tx(() => sweepStalls(this)); }
      } while (this.#again);
      sweepClouds(this);
    } finally { this.#ticking = false; }
  }

  // 바로 아래 역할의 배정을 만든다. 내용 확인은 도구 쪽(mcp/handlers.js)에서 끝났다
  createAssignments(parent, list) {
    const now = this.now();
    const running = this.store.one("SELECT id FROM runs WHERE assignment_id = ? AND status IN ('starting', 'running')", parent.id);
    if (running) this.store.after(() => this.runner.deny(running.id, lockedByChildren(this, parent.id)));
    const planned = this.store.get('issues', parent.issue_id).plan ? this.store.all("SELECT * FROM approvals WHERE issue_id = ? AND kind IN ('plan', 'split') AND status IN ('approved', 'auto') ORDER BY decided_at DESC, id DESC", parent.issue_id) : [];
    const restart = list.some((item) => item.afterRestart) ? restartFor(this, parent.id) : null; // 재시작 뒤에 할 일이면 무엇을 기다릴지 함께 적는다
    return list.map((item) => {
      const id = this.store.insert('assignments', {
        issue_id: parent.issue_id, parent_id: parent.id, role: parent.role === 'owner' ? 'lead' : 'worker', agent_id: item.agentId ?? null,
        name: item.to, goal: item.goal, rules: item.rules, context: item.context ?? null, paths: item.paths, read_only: item.readOnly, checks: item.checks,
        copy_id: parent.role === 'lead' ? parent.copy_id : null, // 작업자는 담당의 사본에서 함께 일한다
        ready_at: now, created_at: now, updated_at: now,
      });
      // 계획이 여럿 함께 돌 수 있다. 이 배정의 경로를 담은 계획을 적어 두어 남의 계획을 보지 않게 한다
      post(this, id, 'assign', { planId: (planned.find((plan) => !outsideOf(plan.body.paths, item.paths).length) ?? planned[0])?.id, ...(item.afterRestart && { restart: { ...restart, why: item.afterRestart } }) });
      this.touch(parent.issue_id);
      return id;
    });
  }
}
