// 허브 도구 처리. 호출한 배정은 실행 토큰으로 알아내고, AI 가 적은 번호는 자기 바로 아래 것인지 확인한다(6장).
import { LABEL, RuleError, childrenOf, descendantsOf, isActive, labelsOf, move, projectOf, rootOf, unsettledOf } from '../core/states.js';
import { pending, post, wake } from '../core/inbox.js';
import { normalizePaths, outsideOf, overlaps } from '../core/paths.js';
import { manyLeads, pendingOf, requestApproval, startPlan, startedPlans, withdraw, writesOf } from '../core/approvals.js';
import { addAgent, agentName, editAgent, moveMemories, splitAgent } from '../core/control.js';
import { ANSWERED, addItem, answerItem, askedTo, askedToUser, closeByWords, liveRules, nextRuleId, openItems, parseTag, tag } from '../core/questions.js';
import { lastReport, verifyChecks } from '../core/evidence.js';
import { isTestCommand } from '../shared/commands.js';
import { CAUSES, MAX_SEND_BACKS, reportText, testSteps } from '../core/prompt.js';
import { compareFiles } from '../core/changes.js';
import { besideText, waitsOf } from '../core/seats.js';
import { OUTPUT, lostText, markTold, mustHear } from '../core/keep.js';
import { findIssues, mergeInto, splitOff } from '../core/issues.js';
import { checkRevive, cut, editOrder, heldByUser, rerunOrder, stopOrder, stoppedAlone, stoppedByUser, tellUser } from '../core/orders.js';
import { orderedTarget } from '../core/foreign.js';
import { agentsOf, callAgent, checkPresent, findMemory, forgotMemory, memoriesPage, profileOf, suggest } from '../core/memory.js';
import { LEVELS, dropNulls, repair, toolsForRole, validate } from './schemas.js';
import { beginTool, endTool } from './registered.js';
import { canSettleFinding, dropFindings } from '../core/verify.js';
import { issueText, projectText } from '../core/overview.js';
import { folderOf } from '../core/areas.js';
import { isStuck, needsRestart, restartHold, settleLeft, unleft } from '../core/restart.js';
import { weighPlan } from '../core/plan-risk.js';

// 위험이 없는데 빈칸으로 두지 않고 '없음' 이라고 적는 모델이 있다
const NO_RISK = /^((특별한 |별다른 )?(위험(은|이)? ?)?(없음|없다|없습니다)|none|no|n\/a|-)?\.?$/i;
const BLOCKED = '다른 배정이 고치는 중이라 막힌 파일이 남았습니다';
const LOST = '살펴본 뒤 report 를 다시 부르세요';
const UNLEFT = '재시작 뒤에 할 일을 아직 맡기지 않았습니다';
const END_TURN ='이제 턴을 끝내세요. 결과가 오면 허브가 깨웁니다';

function child(ctx, id) {
  const found = childrenOf(ctx.hub, ctx.me.id).find((item) => item.id === id);
  if (!found) throw new RuleError(`#${id} 은 바로 아래 배정이 아닙니다`);
  return found;
}

function agentNamed(hub, project, name) {
  const found = hub.store.one('SELECT * FROM agents WHERE project_id = ? AND name = ?', project.id, name.trim());
  if (!found) throw new RuleError(`'${name}' 담당이 없습니다. 명단에 있는 이름을 그대로 적으세요`);
  return found;
}
// 기억 정리안을 거둔 것은 사용자가 보던 카드가 사라지는 일이라 함께 알린다
const droppedTidy = (count) => (count ? ' · 승인을 기다리던 기억 정리안은 목록이 달라져 거뒀습니다' : '');

const flat = (text) => text.replace(/\s+/g, ' ').trim();

// 'R1 원 아래는 버린다' 처럼 글까지 적어도 번호로 읽는다
const ruleId = (text) => /^R\d+/.exec(text.trim())?.[0] ?? text;
const retractedIn = (issue, ids) => issue.rules.filter((rule) => rule.retracted && ids.includes(rule.id)).map((rule) => rule.id);

// 배정 내용 확인. 위에서 받은 경로와 규칙을 벗어나지 못한다. target 은 고치거나 다시 실행할 배정(recheck), from 은 다른 문제에서 사용자가 시킨 말(ordered)
function checkAssignments({ hub, me, issue, project, from }, list, target = null) {
  const active = Boolean(target && isActive(target));
  // 하던 일을 고치는 것은 그 아래에서 사용자가 멈춘 작업자의 일을 다시 맡기는 것이 아니다
  const own = active ? descendantsOf(hub, target.id).map((below) => below.id) : [];
  const stopped = stoppedByUser(hub, issue.id, from).filter((old) => !own.includes(old.id));
  // 멈춘 일과 따로 돌던 배정은 이미 맡은 경로가 겹쳐도 다른 일이다. 새로 넣는 경로만 견준다
  const apart = (old) => target && (active || !stoppedAlone(old));
  return list.map((given) => {
    const item = { ...given, rules: given.rules.map(ruleId) };
    const paths = normalizePaths(item.paths, folderOf(hub, me));
    const name = item.to.trim();
    if (!item.readOnly && !paths.length) throw new RuleError(`${name}: 고칠 경로(paths)를 적거나 readOnly 로 하세요`);
    if (me.read_only && me.role === 'lead' && !item.readOnly) throw new RuleError(`${name}: 조사 배정 아래에는 readOnly 배정만 만들 수 있습니다`);
    if (me.role === 'lead' && !item.readOnly) {
      const outside = outsideOf(me.paths, paths);
      if (outside.length) throw new RuleError(`${name}: 배정받은 경로 밖입니다: ${outside.join(', ')}. 필요하면 ask_up 으로 올리세요`);
    }
    const unknown = item.rules.filter((id) => !issue.rules.some((rule) => rule.id === id));
    if (unknown.length) throw new RuleError(`${name}: 카드에 없는 규칙입니다: ${unknown.join(', ')}`);
    // 이미 그 번호를 든 배정을 고치거나 다시 실행할 때, 그 번호로 일하던 담당이 나눌 때는 막지 않는다. 배정 글에는 나가지 않는다
    const held = [...(target?.rules ?? []), ...(me.role === 'lead' ? me.rules : [])];
    const retracted = retractedIn(issue, item.rules.filter((id) => !held.includes(id)));
    if (retracted.length) throw new RuleError(`${name}: 거둔 규칙입니다: ${retracted.join(', ')}. 빼고 다시 부르세요`);
    if (new Set(item.checks.map((check) => check.id)).size !== item.checks.length) throw new RuleError(`${name}: 확인 번호가 겹칩니다`);
    let agentId = null;
    if (me.role === 'owner') {
      agentId = hub.store.one('SELECT id FROM agents WHERE project_id = ? AND name = ?', project.id, name)?.id;
      if (!agentId) throw new RuleError(`'${name}' 담당이 없습니다. 명단에 있는 담당에게 맡기거나 propose_agent 로 만드세요`);
    }
    // 담당은 여러 일을 맡으므로, 멈춘 일과 고칠 경로가 겹치지 않으면 다른 일이다. 조사는 견줄 경로가 없어 이름으로 본다
    const writes = (old) => !item.readOnly && !old.read_only;
    // 경로로는 다른 일이어도, 멈춘 일의 목표를 그대로 옮겨 오면 되살리는 것이다
    const copied = (old) => writes(old) && overlaps(old.paths, paths) && item.goal !== target?.goal && flat(item.goal) === flat(old.goal);
    const again = stopped.find((old) => {
      // 담당은 받은 경로 안에서 작업자를 나눈다. 옆 담당의 멈춘 일과 경로가 겹쳐도 이 담당의 일이고, 제 작업자가 멈춘 일만 견준다
      if (me.role !== 'owner' && old.parent_id !== me.id) return copied(old);
      if (apart(old)) return (writes(old) && overlaps(old.paths, outsideOf(target.paths, paths))) || copied(old);
      return (writes(old) && overlaps(old.paths, paths)) || (old.parent_id === me.id && old.name === name && !(me.role === 'owner' && writes(old)));
    });
    if (again) throw new RuleError(`${name}: 사용자가 멈춘 일(#${again.id})입니다. 사용자가 새로 지시하기 전에는 다시 맡길 수 없습니다`);
    // 테스트·빌드 명령은 검사됨까지만 인정하므로 그보다 높게 요구하면 채울 수 없다
    const checks = item.checks.map((check) => (check.minLevel === '실행됨' && check.command && isTestCommand(check.command) ? { ...check, minLevel: '검사됨' } : check));
    return { ...item, to: name, agentId, checks, paths: item.readOnly ? [] : paths };
  });
}

const NO_RULES = '먼저 save_issue 로 지킬 규칙을 적으세요';
const oneLead = (level) => `${level} 단계는 ${LEVELS[level]}입니다. 한 담당에게 배정을 여러 개 주는 것은 됩니다. 파일을 고치는 담당이 진행 중인 담당까지 세어 여럿이면 propose_plan 으로 L3 계획을 올리세요`;
const APART = '사용자가 새로 시킨 말이고 지금 일과 따로 할 수 있으면 split_issue 로 떼어 내세요. 새 문제에서 바로 시작합니다';
const activeLeads = (hub, id) => childrenOf(hub, id).filter((item) => item.role === 'lead' && isActive(item));

function created(hub, ids, list) {
  const waiting = ids.filter((id) => restartHold(hub, hub.store.get('assignments', id)));
  const restart = waiting.length ? ` ${waiting.map((id) => `#${id}`).join(', ')} 은 AI 없이 기다리다가 사용자가 허브를 재시작하면 저절로 시작합니다. 재시작을 눌러야 하는 까닭을 사용자에게 한두 문장으로 적으세요. 그동안 같은 일을 다시 맡기거나 확인시키지 마세요.` : '';
  return `배정했습니다: ${ids.map((id, index) => `#${id} ${list[index].to}`).join(', ')}.${restart} ${END_TURN}`;
}

// ── 테스트 담당의 검증 ── 요청인지는 오너가 가리고, 허브는 적은 번호가 사용자의 말인지만 본다
function userSaid(hub, issue, given) {
  const [, kind, id] = /^([MQ])(\d+)$/i.exec(given.trim()) ?? [];
  if (!kind) return false;
  return Boolean(kind.toUpperCase() === 'M' ? hub.store.one("SELECT 1 AS x FROM messages WHERE id = ? AND issue_id = ? AND sender = 'user'", Number(id), issue.id)
    : hub.store.one("SELECT 1 AS x FROM questions WHERE id = ? AND issue_id = ? AND answered_by = 'user'", Number(id), issue.id));
}
// 요청을 적지 않고 바로 맡겨도 절차를 받게 한다. 담당의 이름은 프로젝트마다 달라 영역과 고칠 곳(시험 파일뿐인지)도 본다. 틀릴 수 있으므로 막지 않고 알리기만 한다
const CHECKER = /테스트|검증|시험|품질|(^|[^a-z])(qa|tests?|testers?|testing|verif\w*|quality)([^a-z]|$)/i;
const TEST_PATH = /(^|[\\/._-])(tests?|specs?|__tests__|e2e|시험|테스트)([\\/._-]|$)/i;
function stepsFor(hub, list) {
  const checking = list.filter(({ to, agentId, paths }) => CHECKER.test(to) || (paths.length && paths.every((item) => TEST_PATH.test(item)) && CHECKER.test(profileOf(hub, hub.store.get('agents', agentId)).area)));
  return checking.length ? `\n\n${[...new Set(checking.map((item) => item.to))].join(', ')} 에게 맡긴 것이 사용자가 요청한 검증이면 아래 절차를 따르고, 어긋나게 맡겼으면 지금 stop_assignment 나 edit_assignment 로 바로잡으세요. 검증이 아니면 따르지 않아도 됩니다.\n${testSteps}` : '';
}

// 오너의 배정이 지금 단계와 올린 계획에 맞는지. 읽기만 하는 조사는 어느 단계에서나 규칙과 계획 없이 여러 담당에게 맡긴다. begun 은 있던 배정을 다룰 때 이미 시작을 허락받은 경로(begunOf)
function checkLevel({ hub, me, issue }, list, begun = null) {
  const writing = writesOf(list);
  if (!writing.length) return;
  // 있던 배정은 그사이 규칙을 모두 거뒀어도 다룰 수 있다
  if (!(begun ? issue.rules : liveRules(issue)).length) throw new RuleError(NO_RULES);
  // 검증자는 담당이 아니다. 검증하는 동안 온 말도 담당에게 맡길 수 있다
  const active = activeLeads(hub, me.id);
  const many = manyLeads([...writing, ...active]);
  const refuse = (text) => { throw new RuleError(active.length ? `${text}. ${APART}` : text); };
  if (issue.level === 'L0') {
    throw new RuleError(`L0 단계는 ${LEVELS.L0}입니다. 고쳐야 하면 save_issue 로 단계를 올리세요`);
  } else if (issue.level === 'L1') {
    if (many) refuse(oneLead('L1'));
  } else {
    if (issue.level === 'L2' && many) refuse(oneLead('L2'));
    // 단계만 올리고 새 계획은 아직 시작하지 않았어도, 이미 시작한 경로 안에서는 하던 배정을 다룬다
    const planned = issue.plan?.level === issue.level;
    const outside = outsideOf([...(planned ? issue.plan.paths : []), ...(begun ?? [])], writing.flatMap((item) => item.paths));
    if (!planned && (!begun || outside.length)) refuse(`${issue.level} 은 계획이 먼저입니다. propose_plan 을 쓰세요`);
    if (outside.length) refuse(`계획에 적은 경로 밖입니다: ${outside.join(', ')}. propose_plan 으로 그 경로의 계획을 올리세요`);
  }
}

// 오너가 멈추고 고치고 다시 실행할 수 있는 배정: 이 문제의 담당과 작업자, 그리고 사용자가 시켰으면 다른 문제의 것도. 검증자는 오너의 결과를 따로 보는 것이라 오너가 다루지 못한다.
// place 는 내용을 확인할 자리다. 다른 문제의 배정이면 그 문제의 카드와 계획으로 본다. 이 문제의 것으로 보면 그쪽에서 받은 승인을 비켜 간다
function ordered(ctx, id, message) {
  const { hub, me, issue } = ctx;
  if (hub.store.get('assignments', id)?.issue_id !== issue.id) {
    const { target, home, said } = orderedTarget(hub, { issue, root: me, id, message });
    const from = { issue, said, word: message.trim().toUpperCase() };
    return { target, from, place: { ...ctx, issue: home, me: rootOf(hub, home.id), from } };
  }
  const target = descendantsOf(hub, me.id).find((item) => item.id === id);
  if (!target) throw new RuleError(`#${id} 은 이 문제의 배정이 아닙니다`);
  if (target.role === 'verifier') throw new RuleError(`#${id} 은 허브가 띄운 검증자라 멈추거나 고칠 수 없습니다. 끝나면 허브가 알립니다`);
  return { target, from: null, place: ctx };
}
// 작업자의 보고는 나눠 준 담당이 살핀다. 오너는 바로 아래 배정만 받거나 되돌려 보내므로 담당을 거치게 한다
function underLead(hub, target) {
  if (target.role !== 'worker') return null;
  const lead = hub.store.get('assignments', target.parent_id);
  return isActive(lead) ? `담당 #${lead.id} ${lead.name} 이 그 보고를 살핍니다. 바꿀 것이 있으면 edit_assignment 로 #${lead.id} 의 내용을 고치세요`
    : `보고를 살필 담당 #${lead.id} ${lead.name} 이 '${LABEL[lead.status]}' 상태입니다. 더 할 것이 있으면 rerun_assignment 로 #${lead.id} 을 다시 실행하세요`;
}
const AWAY ='결과는 그 문제의 오너가 받고 그쪽 대화에 남습니다. 이 문제에서 더 할 일이 없으면 report 로 사용자에게 알리세요';

// 새 계획이 시작되면 카드에는 그 계획만 남는다. 있던 배정은 앞서 시작한 계획의 경로와 그 배정이 이미 맡은 경로도 함께 본다
const begunOf = ({ hub, issue }, target) => [...target.paths, ...startedPlans(hub, issue.id).flatMap((plan) => plan.body.paths)];

// 고친 내용이나 다시 실행할 내용을 새로 맡길 때와 똑같이 확인한다. 작업자의 것은 나눠 준 담당이 맡기는 것으로 본다
function recheck(ctx, target, patch = {}) {
  const parent = ctx.hub.store.get('assignments', target.parent_id);
  const now = { to: target.name, goal: target.goal, rules: target.rules, context: target.context, paths: target.paths, readOnly: Boolean(target.read_only), checks: target.checks };
  try {
    const [item] = checkAssignments({ ...ctx, me: parent }, [{ ...now, ...patch }], target);
    if (parent.role === 'owner') checkLevel(ctx, [item], begunOf(ctx, target));
    return item;
  } catch (error) {
    if (!(error instanceof RuleError) || !ctx.from) throw error;
    // 위의 글은 자기 문제를 고치는 오너에게 하는 말이라, 그대로 두면 이 문제의 카드나 계획을 고치게 된다
    throw new RuleError(`문제 #${ctx.issue.id} 의 카드와 계획에 맞지 않습니다: ${error.message}\n그쪽의 규칙·단계·계획은 여기서 바꿀 수 없습니다. 맞게 줄여 다시 부르거나, 꼭 필요하면 사용자에게 문제 #${ctx.issue.id} 의 대화에서 말해 달라고 하세요`);
  }
}

function ownerDelegate(ctx, list) {
  checkLevel(ctx, list);
  return `${created(ctx.hub, ctx.hub.createAssignments(ctx.me, list), list)}${stepsFor(ctx.hub, list)}`;
}

// 담당은 받은 경로 안에서 승인 없이 나눈다. 벗어나는 것은 checkAssignments 가 막는다
function leadDelegate({ hub, me, issue }, list) {
  // 앞 버전이 올린 나누기 승인이 남아 있을 수 있다. 뒤늦게 승인되면 같은 일이 두 번 시작된다
  withdraw(hub, me.id, ['split']);
  const retracted = retractedIn(issue, list.flatMap((item) => item.rules));
  return `${retracted.length ? `${retracted.join(', ')} 은 오너가 거둔 규칙이라 작업자에게 전하지 않습니다. 이제 지키지 않아도 됩니다. ` : ''}${created(hub, hub.createAssignments(me, list), list)}`;
}

// 규칙을 빠뜨리지 않았는지, 지적마다 따져 볼 근거가 있는지 본다. 지킨 규칙은 번호만 받아(kept) 규칙마다 { id, kept, why } 로 풀어 저장한다. 화면과 앞 버전의 보고가 그 꼴이다
function verifierReport({ hub, me, issue, run }, given) {
  const said = [...(given.rules ?? []).map((rule) => ({ ...rule, id: ruleId(rule.id) })), ...(given.kept ?? []).map((id) => ({ id: ruleId(id), kept: 'yes', why: '어긋난 곳이 보이지 않음' }))];
  const args = { rules: said.filter((rule, index) => said.findIndex((item) => item.id === rule.id) === index), findings: given.findings.map((item) => (item.rule ? { ...item, rule: ruleId(item.rule) } : item)) };
  const clash = said.find((rule) => args.rules.find((item) => item.id === rule.id).kept !== rule.kept);
  if (clash) throw new RuleError(`${clash.id} 의 판단이 둘입니다. 지켰으면 kept 에만, 어겼거나 알 수 없으면 rules 에만 적으세요`);
  // 검증하는 동안 거둔 규칙은 적지 않아도 된다
  const missing = me.rules.filter((id) => !args.rules.some((rule) => rule.id === id) && !retractedIn(issue, [id]).length);
  if (missing.length) throw new RuleError(`판단하지 않은 규칙이 있습니다: ${missing.join(', ')}. 지켰으면 kept 에 번호를, 읽어서 알 수 없으면 rules 에 unknown 으로 적으세요`);
  const unknown = [...args.rules.map((rule) => rule.id), ...args.findings.map((item) => item.rule)].find((id) => id && !me.rules.includes(id));
  if (unknown) throw new RuleError(`없는 규칙 번호입니다: ${unknown}`);
  const bare = args.findings.find((item) => !item.rule && !item.repro);
  if (bare) throw new RuleError(`지적은 규칙을 어긴 것과 보고가 사실과 다른 것뿐입니다: ${bare.what}. 규칙을 어겼으면 rule 을, 보고가 사실과 다르면 repro 에 보고의 어느 말이 무엇과 다른지 적으세요. 둘 다 아니면 findings 에서 빼세요`);
  const silent = args.rules.find((rule) => rule.kept === 'no' && !args.findings.some((item) => item.rule === rule.id));
  if (silent) throw new RuleError(`${silent.id} 를 어겼다면 findings 에 어디가 어떻게 어긋났는지 적으세요`);
  // 어겼다고 보지 않은 규칙을 지적에 다는 일이 있었다. '정해져 있지 않아 모르겠다' 는 지적이 아니다
  const doubted = args.findings.find((item) => item.rule && args.rules.find((rule) => rule.id === item.rule).kept !== 'no');
  if (doubted) throw new RuleError(`${doubted.rule} 을 어겼다고 판단하지 않았으면 지적이 아닙니다. findings 에서 빼세요. 오너의 보고가 사실과 다를 때만 rule 을 빼고, repro 에 보고의 어느 말이 무엇과 다른지 적으세요`);
  hub.store.update('runs', run.id, { report: args });
  return '보고를 받았습니다. 턴을 끝내세요';
}

// 규칙을 거둔다. 까닭을 대화에 남기고, 그 규칙을 이미 받은 배정과 닫은 지적을 오너에게 알려 준다. rules 는 거둔 표시를 한 새 목록이다
function retractRules({ hub, me, issue }, given, list) {
  let rules = given;
  const notes = [];
  for (const { id: said, why } of list) {
    const id = ruleId(said);
    const rule = rules.find((item) => item.id === id);
    if (!rule) throw new RuleError(`없는 규칙 번호입니다: ${id}`);
    if (rule.retracted) throw new RuleError(`${id} 은 이미 거둔 규칙입니다`);
    rules = rules.map((item) => (item === rule ? { ...item, retracted: { why, at: hub.now() } } : item));
    tellUser(hub, issue.id, `오너가 규칙 ${id} 을(를) 거뒀습니다: ${cut(rule.text, 120)}`, why);
    const closed = dropFindings(hub, me.id, id);
    if (closed.length) notes.push(`${id} 를 어겼다는 지적 ${closed.map(tag).join(', ')} 도 닫았으니 resolved 에 적지 마세요`);
    // 배정 글을 아직 받지 않은 배정에는 거둔 규칙이 나가지 않는다
    const holding = descendantsOf(hub, me.id).filter((item) => item.role !== 'verifier' && isActive(item) && item.rules.includes(id) && !pending(hub, item.id).some((entry) => entry.kind === 'assign'));
    if (holding.length) notes.push(`${holding.map((item) => `#${item.id} ${item.name}(${LABEL[item.status]})`).join(', ')} 은 이미 ${id} 를 받았습니다. 그대로 두어도 보고까지 이어지지만, 하던 일이 달라져야 하면 edit_assignment 로 알리세요`);
  }
  return { rules, notes };
}

// 담당과 작업자의 result, cause, afterRestart 가 서로 맞는지. 위에서는 이 갈래로 다음에 할 일을 정한다
function checkCause({ role }, { result, cause, afterRestart }) {
  const list = Object.entries(CAUSES).map(([key, { name }]) => `${key}(${name})`).join(', ');
  if (result === 'done' && afterRestart) throw new RuleError('재시작 뒤에 할 일이 남았으면 끝냄(done)이 아닙니다. result 를 partial, cause 를 restart 로 적으세요. 적용만 재시작을 기다리고 남은 일이 없으면 afterRestart 를 빼고, 재시작해야 적용된다고 summary 에 적으세요');
  if (result === 'done' && cause) throw new RuleError('끝냄(done)이면 cause 를 빼세요. 남은 일이 있으면 result 를 partial 이나 blocked 로 적으세요');
  if (result !== 'done' && !cause) throw new RuleError(`cause: ${result} 로 보고할 때는 까닭의 갈래를 고르세요: ${list}. 여럿이면 앞의 것을 고르고, 자세한 까닭은 summary 에 적으세요`);
  if (afterRestart && cause !== 'restart') throw new RuleError(`afterRestart 를 적었는데 cause 가 ${cause} 입니다. 재시작해야 이어 할 수 있으면 cause 를 restart 로 고치고, 아니면 afterRestart 를 빼세요`);
  if (role === 'lead' && cause === 'restart' && !afterRestart) throw new RuleError('cause 가 restart 인데 afterRestart 가 없습니다. 재시작이 필요한 까닭(why)과 재시작 뒤에 할 일(todo)을 적으세요. 재시작할 필요가 없으면 cause 를 맞는 갈래로 고치세요');
}

const HANDLERS = {
  find_issues: ({ hub, issue }, { query }) => findIssues(hub, issue, query),
  project_status: ({ hub, issue, project }, { issue: id }) => (id === undefined ? projectText(hub, project, issue.id) : issueText(hub, project, id, issue.id)),

  save_issue(ctx, args) {
    const { hub, me, run, issue } = ctx;
    if (args.sameAs) return mergeInto(hub, { issue, root: me, targetId: args.sameAs });
    let rules = issue.rules;
    for (const rule of args.rules ?? []) {
      if (rule.id) {
        if (!rules.some((item) => item.id === rule.id)) throw new RuleError(`없는 규칙 번호입니다: ${rule.id}. 새 규칙이면 id 를 빼세요`);
        if (retractedIn(issue, [rule.id]).length) throw new RuleError(`${rule.id} 은 거둔 규칙이라 고칠 수 없습니다. 다시 필요하면 id 를 빼고 새 규칙으로 적으세요`);
        rules = rules.map((item) => (item.id === rule.id ? { ...item, ...rule } : item));
      } else rules = [...rules, { id: nextRuleId(rules), kind: rule.kind, text: rule.text }];
    }
    if (args.testAsked && !userSaid(hub, issue, args.testAsked)) throw new RuleError(`testAsked: ${args.testAsked} 은 이 문제에서 받은 사용자의 말이 아닙니다. 검증을 요청한 [사용자 · M12] 의 M12 나 [답 Q3 · 사용자] 의 Q3 을 적으세요. 사용자가 직접 요청하지 않았으면 빼세요`);
    const retracted = retractRules(ctx, rules, args.retract ?? []);
    rules = retracted.rules;
    if (args.level && args.level !== issue.level && !args.levelReason) throw new RuleError('단계를 고른 이유(levelReason)를 적으세요');
    hub.store.update('issues', issue.id, {
      title: args.title, rules, repro: args.repro ? { ...issue.repro, ...args.repro } : undefined, tried: args.tried ? [...issue.tried, ...args.tried] : undefined,
      level: args.level, level_reason: args.levelReason, updated_at: hub.now(),
    });
    hub.touch(run.issue_id);
    const saved = [`저장했습니다. 규칙: ${liveRules({ rules }).map((rule) => `${rule.id} ${rule.text}`).join(' / ') || '없음'}`, ...retracted.notes].join('\n');
    return `${saved}${args.testAsked ? `\n\n${args.testAsked} 의 검증 요청을 적었습니다. 이 요청의 검증 횟수는 처음부터 셉니다.\n${testSteps}` : ''}`;
  },

  split_issue: ({ hub, me, issue }, args) => splitOff(hub, { ...args, issue, root: me }),

  propose_plan(ctx, args) {
    const { hub, me, run } = ctx;
    if (args.text.trim().split('\n').length > 10) throw new RuleError('계획은 10줄 이내로 줄이세요');
    if (!liveRules(ctx.issue).length && writesOf(args.assignments).length) throw new RuleError(NO_RULES);
    const assignments = checkAssignments(ctx, args.assignments);
    if (args.level === 'L2' && manyLeads([...assignments, ...activeLeads(hub, me.id)])) throw new RuleError(oneLead('L2'));
    const paths = [...new Set(assignments.flatMap((item) => item.paths))];
    const text = args.text.trim();
    // 위험을 빠뜨린 것 같으면 여기서 되묻는다. 아래에서 앞의 카드를 거두기 전이어야 한다
    const { risk, record, note } = weighPlan(hub, me, { text, assignments, given: NO_RISK.test(args.risk?.trim() ?? '') ? null : args.risk.trim(), noRisk: args.noRisk });
    // 같은 곳을 고치는 앞의 계획은 대신하고, 다른 곳의 계획은 그대로 답을 기다리게 둔다
    const cards = pendingOf(hub, me.id).filter((card) => card.kind === 'plan');
    const same = cards.filter((card) => !paths.length || !card.body.paths.length || overlaps(card.body.paths, paths));
    for (const card of same) hub.store.update('approvals', card.id, { status: 'withdrawn', decided_at: hub.now() });
    const request = { assignment: me, run, title: `${args.level} 계획`, body: { level: args.level, reason: args.reason, text: risk ? `${text}\n\n**위험**: ${risk}` : `${text}${note}`, risk, paths, assignments, ...record } };
    const kept = cards.length > same.length ? ' 다른 곳을 고치는 앞의 계획은 그대로 승인을 기다립니다.' : '';
    if (!risk) return `계획을 대화에 남기고 바로 시작했습니다.${kept} ${created(hub, startPlan(hub, request), assignments)}${stepsFor(hub, assignments)}`;
    requestApproval(hub, { ...request, kind: 'plan' });
    return `위험이 있는 계획이라 사용자에게 물었습니다.${kept} 승인되면 적은 배정이 바로 시작됩니다. ${END_TURN}${stepsFor(hub, assignments)}`;
  },

  propose_agent({ hub, me, project }, args) {
    const name = agentName(args.name);
    if (hub.store.one('SELECT id FROM agents WHERE project_id = ? AND name = ?', project.id, name)) throw new RuleError(`'${name}' 담당은 이미 있습니다. 바로 맡기세요`);
    // 앞 버전이 올린 같은 이름의 카드가 남아 있으면 거둔다. 뒤늦게 승인하면 이름이 겹쳐 오류가 난다
    for (const card of pendingOf(hub, me.id)) if (card.kind === 'agent' && card.body.name === name) hub.store.update('approvals', card.id, { status: 'withdrawn', decided_at: hub.now() });
    addAgent(hub, project.id, { name, area: args.area.trim(), paths: args.paths });
    hub.store.insert('messages', { issue_id: me.issue_id, sender: 'system', text: `${callAgent(name)}을 새로 만들었습니다. 맡은 영역: ${args.area.trim()}\n까닭: ${args.why}`, meta: { kind: 'agent' }, created_at: hub.now() });
    hub.touch(me.issue_id);
    return `'${name}' 담당을 만들고 사용자에게 알렸습니다. 승인을 기다리지 말고 이 턴에서 바로 맡기세요`;
  },

  edit_agent({ hub, me, project }, { agent, why, ...change }) {
    const found = agentNamed(hub, project, agent);
    if (!Object.keys(change).length) throw new RuleError('고칠 것(name, area, paths)을 하나 이상 적으세요');
    const { before, after } = editAgent(hub, found.id, change);
    const shown = [before.name !== after.name && `이름: ${before.name} → ${after.name}`, before.area !== after.area && `맡은 영역: ${after.area}`, before.paths.join() !== after.paths.join() && `경로: ${after.paths.join(', ') || '없음'}`].filter(Boolean);
    if (!shown.length) return '이미 그 내용입니다. 바뀐 것이 없습니다';
    tellUser(hub, me.issue_id, `오너가 ${callAgent(before.name)}의 정보를 고쳤습니다 · ${shown.join(' · ')}`, why);
    return `고쳤습니다. ${shown.join(' / ')}. 이미 맡긴 배정의 내용과 경로는 그대로이니, 바꾸려면 edit_assignment 를 쓰세요`;
  },

  read_memories: ({ hub, project }, { agent, page }) => memoriesPage(hub, agent ? [agentNamed(hub, project, agent)] : agentsOf(hub, project.id), page),

  split_agent({ hub, me, project }, { agent, keep, others, why }) {
    const { before, agents, dropped } = splitAgent(hub, agentNamed(hub, project, agent).id, { keep, others });
    const shown = agents.map(({ name, count }) => `${callAgent(name)}(기억 ${count}개)`).join(', ');
    tellUser(hub, me.issue_id, `오너가 ${callAgent(before)}을 ${agents.length}명으로 나눴습니다 · ${shown}${droppedTidy(dropped)}`, why);
    return `나눴습니다: ${shown}. 하던 배정과 승인을 기다리는 계획·기억 제안은 ${callAgent(agents[0].name)}에게 그대로 이어집니다`;
  },

  move_memories({ hub, me, project }, { from, memories, to, why }) {
    const done = moveMemories(hub, agentNamed(hub, project, from).id, to.map((name) => agentNamed(hub, project, name).id), memories);
    if (!done.changed) return '이미 그 담당들이 갖고 있습니다. 바뀐 것이 없습니다';
    const names = done.to.map(callAgent).join(', ');
    tellUser(hub, me.issue_id, `오너가 ${callAgent(done.from)}의 기억 ${done.count}개를 ${names}${done.shared ? '도 함께 갖게 했습니다' : '에게 옮겼습니다'}${droppedTidy(done.dropped)}`, why);
    return `기억 ${done.count}개를 ${names}${done.shared ? '도 함께 갖게 했습니다' : '에게 옮겼습니다'}`;
  },

  stop_assignment(ctx, { id, why, message }) {
    const { target, from } = ordered(ctx, id, message);
    if (target.status === 'reported') throw new RuleError(`#${id} 은 이미 보고했습니다. ${from ? '그 문제의 오너가 살피는 중이라 멈출 것이 없습니다' : underLead(ctx.hub, target) ?? 'accept 하거나 send_back 하세요'}`);
    const below = stopOrder(ctx.hub, target, why, from) - (isActive(target) ? 1 : 0);
    const stopped = `#${id} 을 멈췄습니다${below ? `(아래 작업자 ${below}명 포함)` : ''}. 이미 고친 파일은 그대로 남습니다`;
    if (from) return `${stopped}. 그 문제의 오너에게도 알렸고, 사용자가 새로 말하기 전에는 그쪽에서 다시 맡기지 못합니다. 이 문제에서 더 할 일이 없으면 report 로 사용자에게 알리세요`;
    return `${stopped}. 이어서 할 것이 있으면 지금 맡기고, 없으면 report 로 알리세요`;
  },

  edit_assignment(ctx, { id, why, message, ...change }) {
    const { hub } = ctx;
    const { target, from, place } = ordered(ctx, id, message);
    const fields = Object.keys(change);
    if (!fields.length) throw new RuleError('고칠 칸(goal, rules, context, paths, readOnly, checks)을 하나 이상 적으세요');
    if (target.status === 'reported') throw new RuleError(`#${id} 은 이미 보고했습니다. ${from ? '그 문제의 오너가 살피는 중이라 고칠 수 없습니다' : underLead(hub, target) ?? '먼저 send_back 으로 되돌려 보내세요'}`);
    if (target.status === 'accepted') throw new RuleError(`#${id} 은 이미 끝난 배정입니다${from ? '' : '. delegate 로 새로 맡기세요'}`);
    const active = isActive(target);
    if (!active) checkRevive(hub, target, from);
    if (change.paths?.length && (change.readOnly ?? Boolean(target.read_only))) throw new RuleError('조사 배정에는 고칠 경로가 없습니다. 파일을 고치게 하려면 readOnly: false 도 적으세요');
    const item = recheck(place, target, change);
    editOrder(hub, target, item, { why, fields, from });
    if (!active) return `#${id} 의 내용을 고쳤습니다. 아직 멈춰 있${from ? '습니다. 사용자가 다시 돌리라고도 했으면 rerun_assignment 를 부르세요' : '으니 rerun_assignment 로 다시 실행하세요'}`;
    return `#${id} 의 내용을 고쳤습니다. ${target.status === 'running' ? '하던 실행을 멈추고 같은 대화에서 고친 내용으로 이어 갑니다' : '고친 내용으로 이어 갑니다'}. ${from ? AWAY : END_TURN}`;
  },

  rerun_assignment(ctx, { id, why, message }) {
    const { target, from, place } = ordered(ctx, id, message);
    checkRevive(ctx.hub, target, from);
    recheck(place, target);
    rerunOrder(ctx.hub, target, why, from);
    return `#${id} 을 다시 실행시켰습니다. 앞의 실행이 아직 꺼지는 중이면 다 꺼진 뒤에 시작합니다. ${from ? AWAY : END_TURN}`;
  },

  raise_failure(ctx, { id, cause, smaller }) {
    const { hub, me, run, issue } = ctx;
    const target = child(ctx, id);
    if (target.status !== 'failed') throw new RuleError(`#${id} 은 '${LABEL[target.status]}' 상태입니다. 실패한 배정만 올립니다`);
    const assignments = checkAssignments(ctx, [smaller]);
    checkLevel(ctx, assignments, begunOf(ctx, target));
    for (const card of pendingOf(hub, me.id)) if (card.kind === 'failure' && card.body.failedId === id) hub.store.update('approvals', card.id, { status: 'withdrawn', decided_at: hub.now() });
    requestApproval(hub, { assignment: me, run, kind: 'failure', title: `${target.name}: ${cause}`, body: { failedId: id, name: labelsOf(hub, issue.id).get(id), cause, assignments } });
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
    if (ctx.me.role === 'owner' && !ctx.issue.level) throw new RuleError('먼저 save_issue 로 단계(level)를 정하세요. 파일을 고칠 일이면 규칙도 적으세요');
    const list = checkAssignments(ctx, assignments);
    return ctx.me.role === 'owner' ? ownerDelegate(ctx, list) : leadDelegate(ctx, list);
  },

  answer({ hub, me }, { id, answer, basis }) {
    const words = me.role === 'owner' && askedToUser(hub, me.issue_id).find((question) => question.id === parseTag(id));
    if (words) { closeByWords(hub, words, answer); return `사용자의 말을 답으로 적고 질문을 닫았습니다. 이 답은 ${ANSWERED}`; }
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
    checkPresent(hub, target.agent_id);
    // 다른 문제의 지시로 이 문제의 배정 하나만 되살아났을 때다. 되살리라고 한 것이 아니면 보고해 둔 일도 다시 시키지 않는다
    if (ctx.me.role === 'owner' && heldByUser(hub, target)) throw new RuleError(`#${id} 이 보고한 뒤 사용자가 이 문제를 통째로 멈췄습니다. 사용자가 새로 지시하기 전에는 다시 시킬 수 없습니다. 이대로 괜찮으면 accept 하고, 아니면 ask_user 로 물으세요`);
    // 옛 코드로 도는 허브에서 다시 시키면 같은 곳에서 또 막혀 보고와 되돌려 보내기만 되풀이된다
    if (isStuck(hub, id)) throw new RuleError(`#${id} 은 사용자가 허브를 재시작해야 이어 할 수 있는데 아직 재시작하지 않았습니다. accept 하고, 재시작 뒤에 할 일은 delegate 에 afterRestart 를 적어 맡기세요. 재시작하지 않아도 되는 빠진 일이 있으면 afterRestart 없이 따로 맡기세요`);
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
    return `${reportText(hub, report, { guide: childrenOf(hub, me.id).some((item) => item.id === id) })}\n\n[원문]\n${JSON.stringify(report.body, null, 1)}`;
  },

  suggest_memory: ({ hub, ...ctx }, { items }) => suggest(hub, ctx, items),
  find_memory: ({ hub, me }, { query }) => findMemory(hub, me, query),
  who_else: ({ hub, me, project }) => besideText(hub, me, project.id, { all: true }) || '함께 도는 배정이 없습니다',

  report(ctx, args) {
    const { hub, me, run, issue, project } = ctx;
    if (me.role === 'verifier') return verifierReport(ctx, args);
    const undone = unsettledOf(hub, me.id);
    if (undone.length) throw new RuleError(`아직 끝나지 않은 하위 배정이 있습니다: ${undone.map((item) => `#${item.id} ${item.name}(${item.hold === 'restart' ? '재시작을 기다림' : LABEL[item.status]})`).join(', ')}. 보고된 것은 accept 나 send_back 하고, 진행 중이면 턴을 끝내고 기다리세요${undone.some((item) => item.hold === 'restart') ? '. 재시작을 기다리는 것이 있으면 재시작을 눌러야 하는 까닭을 사용자에게 한두 문장으로 적고 턴을 끝내세요. 재시작하면 허브가 이어서 시작합니다' : ''}`);
    // 남은 일을 잊고 끝냈다고 하면 재시작해도 이어지지 않는다. 할 필요가 없어졌을 수도 있으니 한 실행에 한 번만 되묻는다
    const left = me.role === 'owner' ? unleft(hub, me.id) : [];
    if (left.length && !hub.store.one("SELECT 1 AS x FROM calls WHERE run_id = ? AND tool = 'report' AND instr(result_json, ?) > 0", run.id, UNLEFT)) throw new RuleError(`${UNLEFT}: ${left.map((item) => `#${item.assignment_id} ${flat(item.body.afterRestart.todo)}`).join(' / ')}. delegate 에 afterRestart 를 적어 맡기고 턴을 끝내세요. 이제 할 필요가 없으면 report 를 그대로 다시 부르세요`);
    settleLeft(hub, left);
    if (args.afterRestart && args.result === 'blocked') throw new RuleError('막힘(blocked)으로 보고하면 고친 것이 프로젝트 폴더에 합쳐지지 않을 수 있어 재시작해도 적용되지 않습니다. result 를 partial 로 적으세요');
    if (me.role !== 'owner') checkCause(me, args);
    if (args.afterRestart && !needsRestart(hub, me, project, args.changedFiles)) throw new RuleError('허브는 이미 폴더에 있는 코드로 돌고 있어 재시작해도 달라질 것이 없습니다. 기다리지 말고 지금 이어서 하세요. 그래도 안 되면 afterRestart 를 빼고 cause 를 맞는 갈래(없으면 other)로 고친 뒤, 본 것과 까닭을 summary 에 적어 보고하세요');
    const cards = pendingOf(hub, me.id);
    const waiting = cards.find((item) => item.kind === 'danger');
    if (waiting) throw new RuleError(`사용자 확인을 기다리는 명령이 있습니다: ${waiting.body.command}. 보고하지 말고 턴을 끝내세요. 답이 오면 허브가 깨웁니다`);
    // 승인되면 배정이 시작되므로 보고가 끝이 아니게 된다. 앞 턴에 올린 것은 사용자가 그사이 말을 걸어 온 것이라 답하게 둔다
    const starting = cards.find((item) => item.run_id === run.id && ['plan', 'split', 'failure'].includes(item.kind));
    if (starting) throw new RuleError(`이번 턴에 올린 것이 사용자의 승인을 기다립니다: ${starting.title}. 보고하지 말고 턴을 끝내세요. 답이 오면 허브가 깨웁니다`);
    // 막힌 파일을 잊고 끝냈다고 하는 일을 막는다. 고칠 필요가 없어졌을 수도 있으니 한 실행에 한 번만 되묻는다
    const blocked = args.result === 'done' ? waitsOf(hub, me.id) : [];
    if (blocked.length && !hub.store.one("SELECT 1 AS x FROM calls WHERE run_id = ? AND tool = 'report' AND instr(result_json, ?) > 0", run.id, BLOCKED)) throw new RuleError(`${BLOCKED}: ${blocked.join(', ')}. 고칠 것이 남았으면 보고하지 말고 턴을 끝내세요. 자리가 나면 허브가 깨웁니다. 이제 고칠 필요가 없으면 report 를 그대로 다시 부르세요`);
    // 훅이 알려 줄 기회가 없었던 것. 이것도 한 실행에 한 번만 되묻는다
    const lost = lostText(hub, me.id).replaceAll(OUTPUT, hub.runner.outputDir?.(me.id) ?? OUTPUT);
    if (mustHear(hub, me.id) && !hub.store.one("SELECT 1 AS x FROM calls WHERE run_id = ? AND tool = 'report' AND instr(result_json, ?) > 0", run.id, LOST)) throw Object.assign(new RuleError(`${lost}\n${LOST}`), { told: true });
    const missing = me.checks.filter((check) => !(args.checks ?? []).some((item) => item.id === check.id)).map((check) => check.id);
    if (missing.length) throw new RuleError(`확인 항목이 빠졌습니다: ${missing.join(', ')}. 못 했으면 level 을 '판단' 으로 적고 unverified 에 이유를 쓰세요`);
    const open = openItems(hub, me.id, { below: true });
    const resolved = (args.resolved ?? []).map(({ id, by }) => {
      const item = open.find((entry) => entry.id === parseTag(id));
      if (!item) throw new RuleError(`resolved 의 ${id} 는 아래에서 올라온 열린 항목이 아닙니다`);
      if (item.kind === 'finding' && !canSettleFinding(hub, item, args)) throw new RuleError(`${tag(item)}: 검증 뒤에 고친 파일이 없습니다. 규칙을 어긴 것이면 담당에게 맡겨 고치고, 보고가 틀렸다는 지적이면 보고의 그 말을 바로잡으세요. 둘 다 아니면 resolved 에서 빼고 보고하세요. 남은 지적은 허브가 사용자에게 묻습니다`);
      return { id: item.id, by };
    });
    if (me.role === 'owner' && !args.commitMessage && compareFiles(hub, me, []).changed.length) throw new RuleError('파일이 바뀌었으니 commitMessage 에 커밋 메시지 한 줄을 적으세요');
    if (me.role === 'owner' && !issue.level) hub.store.update('issues', issue.id, { level: 'L0', level_reason: '오너가 직접 답함' });
    const forgot = args.result !== 'blocked' && forgotMemory(hub, me);
    hub.store.update('runs', run.id, { report: { ...args, resolved } });
    const checks = verifyChecks(hub, me, args.checks ?? []);
    const lowered = checks.filter((check) => check.reason);
    const proven = checks.filter((check) => check.level !== '판단').map((check) => check.id);
    markTold(hub, me.id);
    const heard = lost ? `\n\n${lost}\n네 스크립트가 쓴 것이면 그대로 두고, 되살릴 것이 있으면 고친 뒤 report 를 다시 부르세요` : '';
    if (!lowered.length) return `보고를 받았습니다. ${proven.length ? `${proven.join(', ')} 의 종료 코드 0 은 허브가 실행 기록에서 확인했습니다. ` : ''}${forgot ? '사용자가 앞으로도 지키라고 한 것이나 코드만 봐서는 알기 어려운 것을 이번에 알게 됐으면 suggest_memory 로 제안하세요. 없으면 ' : ''}턴을 끝내세요${heard}`;
    return `보고를 받았습니다. 다만 ${lowered.map((check) => `${check.id} 는 '${check.level}' 으로 내려갑니다(${check.reason})`).join(', ')}. ${lowered.every((check) => check.exitCode) ? '실패가 맞는 결과면 그대로 두고 턴을 끝내세요' : '실제로 확인할 수 있으면 명령을 그대로 돌린 뒤 report 를 다시 부르세요'}${heard}`;
  },
};

// 보고한 뒤 같은 턴에서 이것을 부르면 할 일이나 기다릴 답이 새로 생겨 그 보고는 더는 결과가 아니다. 두면 하위의 결과나 답이 와도 깨어나지 못한다.
// ask_user 는 답이 오면 보고한 오너도 깨어나므로 보고를 그대로 내보낸다. propose_agent 는 기다릴 답이 없다
const REOPENS = ['delegate', 'send_back', 'propose_plan', 'raise_failure', 'ask_up', 'edit_assignment', 'rerun_assignment'];

// 다른 문제의 배정을 고치거나 다시 실행한 것은 결과가 그쪽으로 가므로 이 문제의 보고는 그대로 결과다
function takeBack(hub, run, tool, input) {
  if (!REOPENS.includes(tool) || !hub.store.get('runs', run.id).report) return '';
  if (['edit_assignment', 'rerun_assignment'].includes(tool) && hub.store.get('assignments', input.id).issue_id !== run.issue_id) return '';
  hub.store.update('runs', run.id, { report: null });
  return '. 앞서 낸 보고는 거뒀습니다. 다시 깨어나 일이 끝나면 report 를 다시 부르세요';
}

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
      const input = dropNulls(repair(definition.inputSchema, args ?? {}));
      const errors = validate(definition.inputSchema, input);
      if (errors.length) throw new RuleError(`형식 오류\n- ${errors.join('\n- ')}`);
      const ctx = { hub, run, me, issue: hub.store.get('issues', me.issue_id), project: projectOf(hub, me.issue_id) };
      result = hub.store.attempt(() => {
        if (tool === 'use_tool') return phase?.end ? endTool(ctx, input, phase.end) : beginTool(ctx, input);
        const text = HANDLERS[tool](ctx, input);
        return { text: `${text}${takeBack(hub, run, tool, input)}` };
      });
    } catch (error) {
      if (!(error instanceof RuleError)) throw error;
      if (error.told) markTold(hub, me.id); // 도구가 한 일은 되돌려졌으므로 여기서 적는다
      result = { text: error.message, isError: true };
    }
    hub.store.insert('calls', { call_id: callId, run_id: run.id, tool, result, created_at: hub.now() });
    hub.store.after(() => hub.tick());
    return result;
  });
}
