// 허브의 중심. 상태는 모두 DB 에 있고, 이 객체는 저장소·실행기·시계를 묶어 주기적으로 굴린다. CLI 는 모른다.
import { EventEmitter } from 'node:events';
import { schedule } from './schedule.js';
import { sweepLimits } from './limits.js';
import { sweepStalls } from './stall.js';
import { onEvents, onExit, recoverRuns } from './runs.js';
import { post } from './inbox.js';
import { Models } from './models.js';
import { lockedByChildren } from './paths.js';
import { resumeTidies } from './tidy.js';

export class Hub extends EventEmitter {
  #timer = null; #ticking = false; #again = false; #lastSweep = 0;

  constructor({ store, blobs, attachments = null, profiles, runner, config, models, prompts, base = null, now = Date.now }) {
    super();
    this.setMaxListeners(0);
    Object.assign(this, { store, blobs, attachments, profiles, runner, config, prompts, base, now });
    this.models = new Models(models);
    runner.connect({ events: (...args) => onEvents(this, ...args), exit: (...args) => onExit(this, ...args) });
  }

  start() {
    recoverRuns(this);
    resumeTidies(this);
    this.tick();
    this.#timer = setInterval(() => this.tick(), this.config.tickMs);
  }

  stop() { clearInterval(this.#timer); this.runner.close(); }

  // 화면에 바뀐 것을 알린다
  touch(issueId) { this.store.after(() => this.emit('change', issueId)); }

  // 한 바퀴: 한도 풀기 → 준비된 배정 시작 → 헛돌기 점검. 도는 중에 또 부르면 끝난 뒤 한 번 더 돈다
  tick() {
    if (this.#ticking) { this.#again = true; return; }
    this.#ticking = true;
    try {
      do {
        this.#again = false;
        this.store.tx(() => { sweepLimits(this); schedule(this); });
        if (this.now() - this.#lastSweep >= this.config.sweepMs) { this.#lastSweep = this.now(); this.store.tx(() => sweepStalls(this)); }
      } while (this.#again);
    } finally { this.#ticking = false; }
  }

  // 바로 아래 역할의 배정을 만든다. 내용 확인은 도구 쪽(mcp/handlers.js)에서 끝났다
  createAssignments(parent, list) {
    const now = this.now();
    const running = this.store.one("SELECT id FROM runs WHERE assignment_id = ? AND status IN ('starting', 'running')", parent.id);
    if (running) this.store.after(() => this.runner.deny(running.id, lockedByChildren(this, parent.id)));
    return list.map((item) => {
      const id = this.store.insert('assignments', {
        issue_id: parent.issue_id, parent_id: parent.id, role: parent.role === 'owner' ? 'lead' : 'worker', agent_id: item.agentId ?? null,
        name: item.to, goal: item.goal, rules: item.rules, context: item.context ?? null, paths: item.paths, read_only: item.readOnly, checks: item.checks,
        ready_at: now, created_at: now, updated_at: now,
      });
      post(this, id, 'assign');
      this.touch(parent.issue_id);
      return id;
    });
  }
}
