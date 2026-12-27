// 허브 도구 처리. 호출한 배정은 실행 토큰으로 알아내고, AI 가 적은 번호는 자기 바로 아래 것인지 확인한다(6장).
import { LABEL, RuleError, childrenOf, descendantsOf, isActive, move, projectOf } from '../core/states.js';
import { post, wake } from '../core/inbox.js';
import { normalizePaths, outsideOf, overlaps } from '../core/paths.js';
import { pendingOf, requestApproval, withdraw } from '../core/approvals.js';
import { addItem, answerItem, askedTo, askedToUser, closeByWords, nextRuleId, openItems, parseTag, tag } from '../core/questions.js';
import { lastReport, verifyChecks } from '../core/evidence.js';
import { isTestCommand } from '../shared/commands.js';
import { MAX_SEND_BACKS, reportText } from '../core/prompt.js';
import { compareFiles } from '../core/changes.js';
import { findIssues, mergeInto } from '../core/issues.js';
import { findMemory, forgotMemory, suggest } from '../core/memory.js';
import { repair, toolsForRole, validate } from './schemas.js';
import { beginTool, endTool } from './registered.js';
import { canSettleFinding } from '../core/verify.js';

const END_TURN = '이제 턴을 끝내세요. 결과가 오면 허브가 깨웁니다';

function child(ctx, id) {
  const found = childrenOf(ctx.hub, ctx.me.id).find((item) => item.id === id);
  if (!found) throw new RuleError(`#${id} 은 바로 아래 배정이 아닙니다`);
  return found;
}

// 배정 내용 확인. 위에서 받은 경로와 규칙을 벗어나지 못한다
function checkAssignments({ hub, me, issue, project }, list) {
  const lastWord = hub.store.one("SELECT max(created_at) AS at FROM messages WHERE issue_id = ? AND sender = 'user' AND json_extract(meta_json, '$.approvalId') IS NULL", issue.id).at ?? 0;
  const stopped = hub.store.all("SELECT * FROM assignments WHERE issue_id = ? AND cancelled_by = 'user' AND ended_at >= ?", issue.id, lastWord);
  return list.map((given) => {
    const item = { ...given, rules: given.rules.map((rule) => /^R\d+/.exec(rule.trim())?.[0] ?? rule) };
    const paths = normalizePaths(item.paths, project.path);
    const name = item.to.trim();
    if (!item.readOnly && !paths.length) throw new RuleError(`${name}: 고칠 경로(paths)를 적거나 readOnly 로 하세요`);
    if (me.read_only && me.role === 'lead' && !item.readOnly) throw new RuleError(`${name}: 조사 배정 아래에는 readOnly 배정만 만들 수 있습니다`);
    if (me.role === 'lead' && !item.readOnly) {
      const outside = outsideOf(me.paths, paths);
      if (outside.length) throw new RuleError(`${name}: 배정받은 경로 밖입니다: ${outside.join(', ')}. 필요하면 ask_up 으로 올리세요`);
    }
    const unknown = item.rules.filter((id) => !issue.rules.some((rule) => rule.id === id));
    if (unknown.length) throw new RuleError(`${name}: 카드에 없는 규칙입니다: ${unknown.join(', ')}`);
    if (new Set(item.checks.map((check) => check.id)).size !== item.checks.length) throw new RuleError(`${name}: 확인 번호가 겹칩니다`);
    let agentId = null;
    if (me.role === 'owner') {
      agentId = hub.store.one('SELECT id FROM agents WHERE project_id = ? AND name = ?', project.id, name)?.id;
      if (!agentId) throw new RuleError(`'${name}' 담당이 없습니다. 명단에 있는 담당에게 맡기거나 propose_agent 로 제안해 승인을 받으세요`);
    }
    const again = stopped.find((old) => (old.parent_id === me.id && old.name === name) || (!item.readOnly && !old.read_only && overlaps(old.paths, paths)));
    if (again) throw new RuleError(`${name}: 사용자가 멈춘 일(#${again.id})입니다. 사용자가 새로 지시하기 전에는 다시 맡길 수 없습니다`);
    // 테스트·빌드 명령은 검사됨까지만 인정하므로 그보다 높게 요구하면 채울 수 없다
    const checks = item.checks.map((check) => (check.minLevel === '실행됨' && check.command && isTestCommand(check.command) ? { ...check, minLevel: '검사됨' } : check));
    return { ...item, to: name, agentId, checks, paths: item.readOnly ? [] : paths };
  });
}

const L2_ONE = 'L2 는 담당 한 명에게 배정 하나로 맡깁니다. 배정들을 하나로 합쳐 지금 다시 부르세요. 작업자로 나누는 것은 그 담당이 합니다. 담당이 여럿이면 L3 입니다';

const created = (ids, list) => `배정했습니다: ${ids.map((id, index) => `#${id} ${list[index].to}`).join(', ')}. ${END_TURN}`;

// 오너의 배정이 지금 단계와 승인받은 계획에 맞는지
function checkLevel({ hub, me, issue }, list) {
  const writing = list.filter((item) => !item.readOnly);
  if (writing.length && !issue.rules.length) throw new RuleError('먼저 save_issue 로 지킬 규칙을 적으세요');
  const busy = childrenOf(hub, me.id).filter(isActive);
  if (issue.level === 'L0') {
    if (writing.length) throw new RuleError('L0 은 파일을 고치지 않습니다. 고쳐야 하면 save_issue 로 단계를 올리세요');
    if (list.length + busy.length > 1) throw new RuleError('L0 조사는 담당 한 명에게만 맡깁니다');
  } else if (issue.level === 'L1') {
    if (list.length + busy.length > 1) throw new RuleError('L1 은 담당 한 명이 합니다. 나눠야 하면 propose_plan 으로 L2·L3 승인을 받으세요');
  } else {
    if (issue.level === 'L2' && list.length + busy.length > 1) throw new RuleError(L2_ONE);
    if (issue.plan?.level !== issue.level) throw new RuleError(`${issue.level} 은 계획 승인이 먼저입니다. propose_plan 을 쓰세요`);
    const outside = outsideOf(issue.plan.paths, writing.flatMap((item) => item.paths));
    if (outside.length) throw new RuleError(`승인받은 경로 밖입니다: ${outside.join(', ')}. propose_plan 으로 다시 승인을 받으세요`);
  }
}

function ownerDelegate(ctx, list) {
  checkLevel(ctx, list);
  return created(ctx.hub.createAssignments(ctx.me, list), list);
}

function leadDelegate(ctx, list) {
  const { hub, me, issue } = ctx;
  if (['L2', 'L3'].includes(issue.level) && issue.plan) return created(hub.createAssignments(me, list), list);
  if (issue.level === 'L0') throw new RuleError('조사 배정은 나누지 않고 직접 합니다');
  withdraw(hub, me.id, ['split']);
  const text = [`${me.name} 담당이 일을 나누려 합니다`, ...list.map((item) => `- ${item.to}: ${item.goal} (${item.readOnly ? '읽기만' : item.paths.join(', ')})`)].join('\n');
  requestApproval(hub, { assignment: me, run: ctx.run, kind: 'split', title: `${me.name}: 작업자 ${list.length}명으로 나누기`, body: { level: 'L2', reason: '담당이 나누는 편이 낫다고 봄', text, paths: me.paths, assignments: list } });
  return `작은 수정(L1)을 나누려면 사용자 승인이 필요해 계획을 올렸습니다. 승인되면 작업자가 바로 시작합니다. ${END_TURN}`;
}

// 규칙을 빠뜨리지 않았는지, 지적마다 따져 볼 근거가 있는지 본다
function verifierReport({ hub, me, run }, args) {
  const missing = me.rules.filter((id) => !args.rules.some((rule) => rule.id === id));
  if (missing.length) throw new RuleError(`판단하지 않은 규칙이 있습니다: ${missing.join(', ')}. 읽어서 알 수 없으면 unknown 으로 적으세요`);
  const unknown = [...args.rules.map((rule) => rule.id), ...args.findings.map((item) => item.rule)].find((id) => id && !me.rules.includes(id));
  if (unknown) throw new RuleError(`없는 규칙 번호입니다: ${unknown}`);
  const bare = args.findings.find((item) => !item.rule && !item.repro);
  if (bare) throw new RuleError(`지적에는 규칙 번호(rule)나 재현 방법(repro)이 있어야 합니다: ${bare.what}`);
  const silent = args.rules.find((rule) => rule.kept === 'no' && !args.findings.some((item) => item.rule === rule.id));
  if (silent) throw new RuleError(`${silent.id} 를 어겼다면 findings 에 어디가 어떻게 어긋났는지 적으세요`);
  // 어겼다고 보지 않은 규칙을 지적에 다는 일이 있었다. '정해져 있지 않아 모르겠다' 는 지적이 아니다
  const doubted = args.findings.find((item) => item.rule && args.rules.find((rule) => rule.id === item.rule).kept !== 'no');
  if (doubted) throw new RuleError(`${doubted.rule} 을 어겼다고 판단하지 않았으면 지적이 아닙니다. findings 에서 빼세요. 규칙과 상관없이 바뀐 부분 때문에 깨지는 곳이면 rule 을 빼고 repro 를 적으세요`);
  hub.store.update('runs', run.id, { report: args });
  return '보고를 받았습니다. 턴을 끝내세요';
}

const HANDLERS = {
  find_issues: ({ hub, issue }, { query }) => findIssues(hub, issue, query),

  save_issue({ hub, me, run, issue }, args) {
    if (args.sameAs) return mergeInto(hub, { issue, root: me, targetId: args.sameAs });
    let rules = issue.rules;
    for (const rule of args.rules ?? []) {
      if (rule.id) {
        if (!rules.some((item) => item.id === rule.id)) throw new RuleError(`없는 규칙 번호입니다: ${rule.id}. 새 규칙이면 id 를 빼세요`);
        rules = rules.map((item) => (item.id === rule.id ? { ...item, ...rule } : item));
      } else rules = [...rules, { id: nextRuleId(rules), kind: rule.kind, text: rule.text }];
    }
    if (args.level && args.level !== issue.level && !args.levelReason) throw new RuleError('단계를 고른 이유(levelReason)를 적으세요');
    hub.store.update('issues', issue.id, {
      title: args.title, rules, repro: args.repro ? { ...issue.repro, ...args.repro } : undefined, tried: args.tried ? [...issue.tried, ...args.tried] : undefined,
      level: args.level, level_reason: args.levelReason, updated_at: hub.now(),
    });
    hub.touch(run.issue_id);
    return `저장했습니다. 규칙: ${rules.map((rule) => `${rule.id} ${rule.text}`).join(' / ') || '없음'}`;
  },

  propose_plan(ctx, args) {
    const { hub, me, run } = ctx;
    if (args.text.trim().split('\n').length > 10) throw new RuleError('계획은 10줄 이내로 줄이세요');
    if (childrenOf(hub, me.id).some(isActive)) throw new RuleError('진행 중인 배정이 끝난 뒤에 새 계획을 올리세요');
    if (!ctx.issue.rules.length) throw new RuleError('먼저 save_issue 로 지킬 규칙을 적으세요');
    const assignments = checkAssignments(ctx, args.assignments);
    if (args.level === 'L2' && assignments.length > 1) throw new RuleError(L2_ONE);
    withdraw(hub, me.id, ['plan']);
    requestApproval(hub, { assignment: me, run, kind: 'plan', title: `${args.level} 계획`, body: { level: args.level, reason: args.reason, text: args.text.trim(), paths: [...new Set(assignments.flatMap((item) => item.paths))], assignments } });
    return `계획을 올렸습니다. 승인되면 적은 배정이 바로 시작됩니다. ${END_TURN}`;
  },

  propose_agent({ hub, me, run, project }, args) {
    const name = args.name.trim();
    if (hub.store.one('SELECT id FROM agents WHERE project_id = ? AND name = ?', project.id, name)) throw new RuleError(`'${name}' 담당은 이미 있습니다. 바로 맡기세요`);
    withdraw(hub, me.id, ['agent']);
    requestApproval(hub, { assignment: me, run, kind: 'agent', title: `새 담당: ${name}`, body: { ...args, name, paths: normalizePaths(args.paths, project.path) } });
    return `제안을 올렸습니다. 승인 전에는 이 담당에게 맡길 수 없습니다. ${END_TURN}`;
  },

  raise_failure(ctx, { id, cause, smaller }) {
    const { hub, me, run, issue } = ctx;
    const target = child(ctx, id);
    if (target.status !== 'failed') throw new RuleError(`#${id} 은 '${LABEL[target.status]}' 상태입니다. 실패한 배정만 올립니다`);
    const assignments = checkAssignments(ctx, [smaller]);
    checkLevel({ hub, me, issue }, assignments);
    for (const card of pendingOf(hub, me.id)) if (card.kind === 'failure' && card.body.failedId === id) hub.store.update('approvals', card.id, { status: 'withdrawn', decided_at: hub.now() });
    requestApproval(hub, { assignment: me, run, kind: 'failure', title: `${target.name}: ${cause}`, body: { failedId: id, name: target.name, cause, assignments } });
    return `사용자에게 올렸습니다. 다시 시도할지, 줄인 배정으로 할지 사용자가 고르면 바로 시작됩니다. ${END_TURN}`;
  },

  ask_user({ hub, me }, { questions }) {
    const items = questions.map((question) => addItem(hub, me, 'question', question, null));
    hub.touch(me.issue_id);
    return `사용자에게 올렸습니다: ${items.map(tag).join(', ')}. ${END_TURN}`;
  },

  ask_up({ hub, me }, { questions }) {
    const items = questions.map((question) => addItem(hub, me, 'question', question, me.parent_id));
    for (const item of items) post(hub, me.parent_id, 'question', { questionId: item.id });
    wake(hub, me.parent_id);
    return `위로 올렸습니다: ${items.map(tag).join(', ')}. ${END_TURN}`;
  },

  delegate(ctx, { assignments }) {
    if (ctx.me.role === 'owner' && !ctx.issue.level) throw new RuleError('먼저 save_issue 로 규칙과 단계(level)를 정하세요');
    const list = checkAssignments(ctx, assignments);
    return ctx.me.role === 'owner' ? ownerDelegate(ctx, list) : leadDelegate(ctx, list);
  },

  answer({ hub, me }, { id, answer, basis }) {
    const words = me.role === 'owner' && askedToUser(hub, me.issue_id).find((question) => question.id === parseTag(id));
    if (words) { closeByWords(hub, words, answer); return '사용자의 말을 답으로 적고 질문을 닫았습니다. 카드의 규칙에도 넣었습니다'; }
    const item = askedTo(hub, me.id).find((question) => question.id === parseTag(id));
    if (!item) throw new RuleError(`${id} 는 아래에서 온 열린 질문이 아닙니다`);
    answerItem(hub, item, `${answer} (근거: ${basis})`, me.name);
    return '답을 전했습니다';
  },

  accept(ctx, { id }) {
    const target = child(ctx, id);
    if (target.status !== 'reported') throw new RuleError(`#${id} 은 '${LABEL[target.status]}' 상태라 받아들일 수 없습니다`);
    move(ctx.hub, id, 'accepted');
    return `#${id} 을 받아들였습니다`;
  },

  send_back(ctx, { id, reason }) {
    const { hub } = ctx;
    const target = child(ctx, id);
    if (target.status !== 'reported') throw new RuleError(`#${id} 은 '${LABEL[target.status]}' 상태라 되돌려 보낼 수 없습니다${target.status === 'failed' ? '. 다시 하려면 delegate 로 새로 맡기고, 아니면 위에 알리세요' : ''}`);
    if (target.send_backs >= MAX_SEND_BACKS) throw new RuleError(`#${id} 은 이미 ${MAX_SEND_BACKS}번 되돌려 보냈습니다. ${ctx.me.role === 'owner' ? 'ask_user' : 'ask_up'} 로 위의 결정을 받으세요`);
    post(hub, id, 'returned', { reason });
    move(hub, id, 'returned', { send_backs: target.send_backs + 1 });
    hub.store.after(() => hub.tick());
    return `#${id} 을 되돌려 보냈습니다(${target.send_backs + 1}/${MAX_SEND_BACKS}). ${END_TURN}`;
  },

  read_report({ hub, me }, { id }) {
    if (!descendantsOf(hub, me.id).some((item) => item.id === id)) throw new RuleError(`#${id} 은 아래 배정이 아닙니다`);
    const report = lastReport(hub, id);
    if (!report) throw new RuleError(`#${id} 은 아직 보고하지 않았습니다`);
    return `${reportText(hub, report)}\n\n[원문]\n${JSON.stringify(report.body, null, 1)}`;
  },

  suggest_memory: ({ hub, ...ctx }, { items }) => suggest(hub, ctx, items),
  find_memory: ({ hub, me }, { query }) => findMemory(hub, me, query),

  report(ctx, args) {
    const { hub, me, run, issue } = ctx;
    if (me.role === 'verifier') return verifierReport(ctx, args);
    const undone = childrenOf(hub, me.id).filter((item) => isActive(item) || item.status === 'reported');
    if (undone.length) throw new RuleError(`아직 끝나지 않은 하위 배정이 있습니다: ${undone.map((item) => `#${item.id} ${item.name}(${LABEL[item.status]})`).join(', ')}. 보고된 것은 accept 나 send_back 하고, 진행 중이면 턴을 끝내고 기다리세요`);
    const waiting = pendingOf(hub, me.id).find((item) => item.kind === 'danger');
    if (waiting) throw new RuleError(`사용자 확인을 기다리는 명령이 있습니다: ${waiting.body.command}. 보고하지 말고 턴을 끝내세요. 답이 오면 허브가 깨웁니다`);
    const missing = me.checks.filter((check) => !(args.checks ?? []).some((item) => item.id === check.id)).map((check) => check.id);
    if (missing.length) throw new RuleError(`확인 항목이 빠졌습니다: ${missing.join(', ')}. 못 했으면 level 을 '판단' 으로 적고 unverified 에 이유를 쓰세요`);
    const open = openItems(hub, me.id, { below: true });
    const resolved = (args.resolved ?? []).map(({ id, by }) => {
      const item = open.find((entry) => entry.id === parseTag(id));
      if (!item) throw new RuleError(`resolved 의 ${id} 는 아래에서 올라온 열린 항목이 아닙니다`);
      if (item.kind === 'finding' && !canSettleFinding(hub, item)) throw new RuleError(`${tag(item)}: 검증 뒤에 고친 파일이 없습니다. 담당에게 맡겨 고치거나, resolved 에서 빼고 보고하세요. 남은 지적은 허브가 사용자에게 묻습니다`);
      return { id: item.id, by };
    });
    if (me.role === 'owner' && !args.commitMessage && compareFiles(hub, me, []).changed.length) throw new RuleError('파일이 바뀌었으니 commitMessage 에 커밋 메시지 한 줄을 적으세요');
    if (me.role === 'owner' && !issue.level) hub.store.update('issues', issue.id, { level: 'L0', level_reason: '오너가 직접 답함' });
    const forgot = args.result !== 'blocked' && forgotMemory(hub, me);
    hub.store.update('runs', run.id, { report: { ...args, resolved } });
    const checks = verifyChecks(hub, me, args.checks ?? []);
    const lowered = checks.filter((check) => check.reason);
    const proven = checks.filter((check) => check.level !== '판단').map((check) => check.id);
    if (!lowered.length) return `보고를 받았습니다. ${proven.length ? `${proven.join(', ')} 의 종료 코드 0 은 허브가 실행 기록에서 확인했습니다. ` : ''}${forgot ? '사용자가 앞으로도 지키라고 한 것이나 코드만 봐서는 알기 어려운 것을 이번에 알게 됐으면 suggest_memory 로 제안하세요. 없으면 ' : ''}턴을 끝내세요`;
    return `보고를 받았습니다. 다만 ${lowered.map((check) => `${check.id} 는 '${check.level}' 으로 내려갑니다(${check.reason})`).join(', ')}. ${lowered.every((check) => check.exitCode) ? '실패가 맞는 결과면 그대로 두고 턴을 끝내세요' : '실제로 확인할 수 있으면 명령을 그대로 돌린 뒤 report 를 다시 부르세요'}`;
  },
};

// 도구 호출 한 번. 같은 callId 는 처음 결과를 그대로 돌려준다(서버가 꺼졌다 켜져 다시 보낸 호출)
export function callTool(hub, run, { callId, tool, args, phase }) {
  const saved = hub.store.one('SELECT * FROM calls WHERE call_id = ?', callId);
  if (saved) return saved.result;
  // 앞서 돌린 명령의 기록을 마저 읽어야 증거를 바로 견줄 수 있다
  if (tool === 'report') hub.runner.drain(run.id);
  return hub.store.tx(() => {
    const me = hub.store.get('assignments', run.assignment_id);
    let result;
    // 규칙 위반은 도구 오류로 저장해 돌려준다
    try {
      if (me.status !== 'running' || run.ended_at) throw new RuleError('이미 끝났거나 멈춘 배정입니다. 턴을 끝내세요');
      const definition = toolsForRole(me.role, [{ name: '', purpose: '' }], true).find((item) => item.name === tool);
      if (!definition) throw new RuleError(`이 역할이 쓸 수 없는 도구입니다: ${tool}`);
      const input = repair(definition.inputSchema, args ?? {});
      const errors = validate(definition.inputSchema, input);
      if (errors.length) throw new RuleError(`형식 오류\n- ${errors.join('\n- ')}`);
      const ctx = { hub, run, me, issue: hub.store.get('issues', me.issue_id), project: projectOf(hub, me.issue_id) };
      result = hub.store.attempt(() => {
        if (tool === 'use_tool') return phase?.end ? endTool(ctx, input, phase.end) : beginTool(ctx, input);
        return { text: HANDLERS[tool](ctx, input) };
      });
    } catch (error) {
      if (!(error instanceof RuleError)) throw error;
      result = { text: error.message, isError: true };
    }
    hub.store.insert('calls', { call_id: callId, run_id: run.id, tool, result, created_at: hub.now() });
    hub.store.after(() => hub.tick());
    return result;
  });
}
