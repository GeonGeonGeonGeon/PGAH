// 프로세스 끝내기. 번호로 하나를 끄는 것과 다른 프로그램을 끄는 것은 지나가고, node 를 이름으로 한꺼번에 끄는 것만 막는다.
// 허브와 도는 AI 가 모두 node 라 함께 꺼진다. 'pkill -f 스크립트' 처럼 일부만 고르는 것 같으면 지나가게 둔다.
import { flatten, programName } from './parse.js';
import { globOf } from './places.js';

export const KILL = ['taskkill', 'stop-process', 'kill', 'pkill', 'killall', 'spps'];
const STOP = /^(stop-process|spps|kill)$/;
const EACH = /^(foreach-object|foreach|%)$/;
const WHERE = /^(where-object|where|\?)$/;
const ITEM = /^\$(_|psitem)\b/i;

const NODES = ['node', 'node.exe', 'nodejs'];
const byGlob = (text) => { const glob = globOf(text.trim()); return text.trim() !== '' && NODES.some((name) => glob.test(name)); };
const byRegex = (text) => {
  if (!text.trim()) return false;
  try { const regex = new RegExp(text.trim().replace(/\\\|/g, '|'), 'i'); return NODES.some((name) => regex.test(name)); } catch { return false; }
};
const splitList = (list) => list.join(' ').split(',').map((item) => item.trim()).filter(Boolean);

// ── 이름으로 고르기 ──
// taskkill 과 tasklist 가 고르는 것: 'node', 거르지 않으면 'all', 다른 것이거나 창 제목·번호로 좁혔으면 null
function byImage(args) {
  const values = (option) => args.flatMap((arg, index) => (new RegExp(`^[-/]{1,2}${option}$`, 'i').test(arg) ? [args[index + 1] ?? ''] : []));
  const [images, filters] = [values('im'), values('fi')];
  if (args.some((arg) => /^[-/]+\?$/.test(arg)) || filters.some((filter) => /^\s*(pid|windowtitle|services|modules)\s+eq\b/i.test(filter))) return null;
  const named = filters.flatMap((filter) => /^\s*imagename\s+eq\s+([^]+)$/i.exec(filter)?.[1] ?? []);
  if (!named.every(byGlob) || (images.length && !images.some(byGlob))) return null;
  return images.length || named.length ? 'node' : 'all';
}

// Get-Process 와 Stop-Process 에 적은 이름들. 이름 대신 번호로 골랐으면 null
const PS_VALUED = /^-(ea|erroraction|ev|errorvariable|computername|ov|outvariable)$/i;
function psNames(args, positional) {
  const names = [];
  for (let i = 0; i < args.length; i += 1) {
    const [, option, joined] = /^-([a-z]+)(?::(.*))?$/i.exec(args[i]) ?? [];
    if (!option) { if (positional) names.push(args[i]); continue; }
    if (/^(id|i|inp\w*)$/i.test(option)) return null;
    if (PS_VALUED.test(args[i])) i += 1;
    else if (/^(n|na|nam|name|pr\w*)$/i.test(option)) { if (joined) names.push(joined); while (args[i + 1] !== undefined && !args[i + 1].startsWith('-')) { i += 1; names.push(args[i]); } }
  }
  return splitList(names);
}

// pkill·pgrep·killall·pidof 가 node 를 모두 고르는가. 하나만 고르거나 부모·터미널로 좁힌 것은 아니다
const PICKS = {
  pkill: { valued: /^(-[gGPstuUFN]|--(signal|pgroup|group|parent|session|terminal|euid|uid|pidfile|ns|nslist|older))$/, narrow: /^(-0|-[gPstFNO]|-[a-z]*[nov][a-z]*|--(pgroup|parent|session|terminal|pidfile|newest|oldest|older|inverse|ns).*)$/ },
  killall: { valued: /^(-[suoyZn]|--(signal|user|older-than|younger-than|context|ns))$/, narrow: /^(-0|-[oyln]|--(older-than|younger-than|list|ns).*)$/ },
  pidof: { valued: /^(-[oS]|--(omit-pid|separator))$/, narrow: /^(-s|--single-shot)$/ },
};
PICKS.pgrep = PICKS.pkill;
function picks(name, args) {
  const { valued, narrow } = PICKS[name];
  const words = args.filter((arg, index) => !arg.startsWith('-') && !valued.test(args[index - 1] ?? ''));
  if (args.some((arg) => narrow.test(arg)) || args.some((arg, index) => /^(-s|--signal)$/.test(arg) && args[index + 1] === '0')) return false;
  if (/^p(kill|grep)$/.test(name)) return byRegex(words.at(-1) ?? '');
  return words.some(name === 'killall' && args.some((arg) => /^(-\w*r|--regexp)$/.test(arg)) ? byRegex : (word) => NODES.includes(word));
}

// WMI 의 조건 글. 이름 하나만 볼 때만 안다
const wmiNamed = (text) => { const found = /^(?:[^]*\bwhere\b)?[\s("]*name\s*(?:=|like)\s*['"]?([^'"()]+?)['"]?[\s)"]*$/i.exec(text); return Boolean(found) && byGlob(found[1].replace(/%/g, '*')); };
function byWmi(args) {
  if (!args.some((arg) => /win32_process\b/i.test(arg))) return null;
  const at = args.findIndex((arg) => /^-(f(i\w*)?|q\w*)$/i.test(arg));
  return at < 0 ? 'all' : wmiNamed(args[at + 1] ?? '') ? 'node' : null;
}
const wmicText = (args) => /^process\s+where\s+([^]*?)\s+(get|delete|call\s+terminate)\b/i.exec(args.join(' '));

// ── 앞 명령이 고른 것을 넘겨받아 끄기 ── 'Get-Process node | Stop-Process', 'kill $(pgrep node)', 'ps | grep node | xargs kill'
const isOpen = (segment) => (WHERE.test(segment.name) || EACH.test(segment.name)) && !segment.args.length; // 뒤의 { } 가 다음 구간으로 나뉘어 있다
const linked = (segment) => segment?.op === '|' || (segment !== undefined && isOpen(segment));
const upTo = (segments, end) => { let from = end; while (from > 0 && linked(segments[from - 1])) from -= 1; return segments.slice(from, end + 1).map((segment, index) => ({ segment, at: from + index })); };
const onFrom = (segments, from) => { let end = from; while (end < segments.length - 1 && linked(segments[end])) end += 1; return segments.slice(from, end + 1).map((segment, index) => ({ segment, at: from + index })); };
const headless = (segment, count) => ({ ...segment, name: programName(segment.tokens[count]), args: segment.tokens.slice(count + 1), tokens: segment.tokens.slice(count) });

// 이어진 구간들이 node 를 모두 내놓는가
function yieldsNode(list, segments, depth = 0) {
  let state = null;
  for (const [index, { segment, at }] of list.entries()) {
    state = index ? narrowed(segment, state) : chosen(segment, segments, at, depth);
    if (!state) return false;
  }
  return state === 'node';
}

function chosen({ name, args, tokens, shell }, segments, at, depth) {
  if (/^\$\w+$/.test(tokens[0] ?? '') && tokens.length === 1) return depth < 4 && boundToNode(tokens[0].slice(1), segments, at, depth + 1) ? 'node' : null;
  if (/^(get-process|gps)$/.test(name) || (name === 'ps' && shell === 'powershell')) { const names = psNames(args, true); return !names ? null : !names.length ? 'all' : names.some(byGlob) ? 'node' : null; }
  if (name === 'ps') { const at = args.indexOf('-C'); return at >= 0 ? (NODES.includes(args[at + 1]) ? 'node' : null) : args.some((arg) => /^(-\w*p|--pid|--ppid)/.test(arg)) ? null : 'all'; }
  if (name === 'pgrep' || name === 'pidof') return picks(name, args) ? 'node' : null;
  if (name === 'tasklist') return byImage(args);
  if (name === 'wmic') return wmiNamed(wmicText(args)?.[1] ?? '') ? 'node' : null;
  return /^(get-ciminstance|gcim|get-wmiobject|gwmi)$/.test(name) ? byWmi(args) : null;
}

const KEEPS = /^(sort-object|sort|uniq|tr|cut|out-null|out-string|tee-object|format-table|ft|format-list|fl)$/;
function narrowed({ name, args, tokens }, state) {
  if (KEEPS.test(name) || EACH.test(name) || (tokens.length === 1 && ITEM.test(tokens[0]))) return state;
  if (/^select(-object)?$/.test(name)) return args.some((arg) => /^-(f|l|s|i)/i.test(arg)) ? null : state;
  if (/^(e|f)?grep$|^findstr$|^select-string$|^sls$/.test(name)) {
    const own = name === 'findstr' ? /^\/{1,2}\w/ : /^-/;
    if (args.some((arg) => (name === 'findstr' ? /^\/{1,2}v$/i : /^(-[a-z]*v[a-z]*|--invert-match|-notmatch)$/).test(arg))) return state; // 몇 개를 빼도 나머지는 모두다
    const literal = args.find((arg) => /^\/{1,2}c:/i.test(arg))?.replace(/^\/+c:/i, '');
    const pattern = literal ?? args.find((arg) => !own.test(arg)) ?? '';
    return (name === 'findstr' && !literal ? pattern.split(/\s+/) : [pattern]).some(byRegex) ? 'node' : null;
  }
  if (/^g?awk$/.test(name)) {
    const found = /^\s*(?:\/([^/]+)\/)?\s*\{\s*print\b[^{}]*\}\s*$/.exec(args.find((arg, index) => !arg.startsWith('-') && args[index - 1] !== '-F') ?? '');
    return !found ? null : !found[1] ? state : byRegex(found[1]) ? 'node' : null;
  }
  if (WHERE.test(name) && !args.length) return state; // 조건은 다음 구간에 있다
  const [prop = '', op = '', value = '', ...more] = WHERE.test(name) ? args.filter((arg) => !/^-(property|value)$/i.test(arg)) : tokens;
  const [, not, how] = /^-[ic]?(n(?=e$)|not)?(eq|e|like|match|in|contains)$/i.exec(op) ?? [];
  if (!how || more.length || !/^(\$(_|psitem)\.)?\w+$/i.test(prop)) return null;
  const node = /^(\$\w+\.)?(process)?name$/i.test(prop) && (/match/i.test(how) ? byRegex(value) : byGlob(value));
  return not ? (node ? null : state) : node ? 'node' : null;
}

// 이름에 담긴 것이 node 모두인가: 'p=$(pgrep node)', 'for p in $(…)', '$p = Get-Process node', 'foreach ($p in …)', '… | while read p'
function boundToNode(name, segments, before, depth = 0) {
  for (let i = before - 1; i >= 0; i -= 1) {
    const { tokens, shell } = segments[i];
    const last = tokens.at(-1) ?? '';
    const text = tokens.map((token) => (token.startsWith(`${name}=`) ? token.slice(name.length + 1) : null)).find((token) => token !== null);
    if ((text === '$' && last === `${name}=$`) || (tokens[0] === 'for' && tokens[1] === name && last === '$')) return yieldsNode(onFrom(segments, i + 1), segments, depth);
    if (text !== undefined) return innerNode(text, shell);
    if (tokens[0]?.toLowerCase() === `$${name.toLowerCase()}` && /^(=|in)$/i.test(tokens[1] ?? '')) {
      if (tokens.length === 2 || tokens[2] === '@') return yieldsNode(onFrom(segments, i + 1), segments, depth);
      const [first, ...others] = onFrom(segments, i);
      return yieldsNode([{ ...first, segment: headless(first.segment, 2) }, ...others], segments, depth);
    }
    if (tokens[0] === 'while' && tokens.includes('read') && last === name && segments[i - 1]?.op === '|') return yieldsNode(upTo(segments, i - 1), segments, depth);
  }
  return false;
}
// 글 안에 '$(…)' 나 백틱으로 넣은 명령
function innerNode(text, shell) {
  const inner = /\$\(([^]*)\)|`([^]*)`/.exec(text);
  const segments = inner ? flatten(inner[1] ?? inner[2], 1, shell) : [];
  return segments.length > 0 && yieldsNode(onFrom(segments, 0), segments);
}

// 이 구간이 node 를 한꺼번에 끄는가
export function killsNode(segments, index) {
  const own = segments[index];
  const { name, args, tokens, shell } = own;
  const each = () => { for (let i = index - 1; i >= 0; i -= 1) if (EACH.test(segments[i].name)) return i > 0 && segments[i - 1].op === '|' && yieldsNode(upTo(segments, i - 1), segments); return false; };
  const piped = () => index > 0 && linked(segments[index - 1]) && yieldsNode(upTo(segments, index - 1), segments);
  // '(Get-Process node).Kill()', '$p.Kill()', '… | % Kill', '… | Invoke-CimMethod -MethodName Terminate'
  const method = /^(\$\w+)?\.(kill|terminate)$/i.exec(tokens[0] ?? '');
  if (method) return !method[1] ? index > 0 && yieldsNode(upTo(segments, index - 1), segments) : ITEM.test(method[1]) ? each() : boundToNode(method[1].slice(1), segments, index);
  if ((EACH.test(name) && /^kill$/i.test(args[0] ?? '')) || /^remove-(ciminstance|wmiobject)$/.test(name) || (/^(invoke-cimmethod|icim|invoke-wmimethod)$/.test(name) && args.some((arg) => /^terminate$/i.test(arg)))) return piped();
  if (name === 'wmic') return /^(delete|call)/i.test(wmicText(args)?.[2] ?? '') && wmiNamed(wmicText(args)[1]);
  if (name === 'tskill') return byGlob(args[0] ?? '');
  if (!KILL.includes(name) || args.some((arg) => /^-whatif$/i.test(arg))) return false;
  if (name === 'taskkill' && byImage(args) === 'node') return true;
  if (name === 'pkill' || name === 'killall') return picks(name, args);
  if (STOP.test(name) && (psNames(args, false) ?? []).some(byGlob)) return true;
  // 번호 자리에 다른 명령이 고른 것을 넣었는가
  const targets = args.filter((arg, at) => !/^[-/]/.test(arg) && !PS_VALUED.test(args[at - 1] ?? '') && !/^-[sn]$/.test(args[at - 1] ?? ''));
  if (targets.some((target) => /\$\(|`/.test(target) && innerNode(target, shell))) return true;
  const variables = targets.flatMap((target) => /^\$\{?(\w+)\}?(\.\w+)?$/.exec(target)?.[1] ?? []);
  if (variables.length) return variables.some((variable) => (ITEM.test(`$${variable}`) ? each() : boundToNode(variable, segments, index)));
  if (tokens.some((token) => programName(token) === 'xargs') || (!targets.length && linked(segments[index - 1]))) return piped();
  const last = tokens.at(-1);
  return (last === '$' || (shell === 'powershell' && (!args.length || /^[-/]+(id|i|pid|inp\w*)$/i.test(last)))) && index < segments.length - 1 && yieldsNode(onFrom(segments, index + 1), segments);
}
