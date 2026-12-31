// 위험 칸이 빈 계획에서 위험해 보이는 일을 찾아 AI 에게 한 번만 되묻는다. 찾은 것은 되묻는 까닭일 뿐이고, 위험한지는 AI 가 답한다.
// 글을 뜻까지 읽지는 못하므로 '무엇을 어떻게 한다' 는 분명한 꼴만 본다. 부정문과 '지우는 단추' 처럼 꾸미는 말은 그 꼴이 아니라서 걸리지 않는다.
import { createHash } from 'node:crypto';
import { RuleError } from './states.js';

const KINDS = {
  structure: '자료를 저장하는 구조나 자리를 바꾸는 일',
  erase: '저장된 자료를 지우는 일',
  remove: '쓰던 기능을 없애는 일',
  breaks: '잘되던 것이 안 될 수 있다고 적은 것',
};

// ── 하겠다는 꼴의 동사 ──
const FINAL = { ㄴ: 4, ㄹ: 8, ㅁ: 16, ㅂ: 17 };
const JOB = '(?:작업|일|마이그레이션|처리)';
// '지우' → 지운다·지웁니다·지우고·지워 … '지우지'·'지우면'·'지우는 단추' 는 들지 않는다
function verb(stem, joined) {
  const last = stem.at(-1);
  const ending = (jong) => String.fromCharCode(last.charCodeAt(0) + FINAL[jong]);
  return `${stem.slice(0, -1)}(?:${ending('ㄴ')}다|${ending('ㅂ')}니다|${ending('ㅁ')}(?![가-힣])|${ending('ㄹ')} (?:예정|계획)|${last}(?:고|며|기|도록|게|는 ${JOB}))|${joined}(?!도|서는|야|지|진|져)`;
}
const noun = (words) => `(?:${words})(?:한다|합니다|하고|하며|하기|함|하게|하도록|해(?!도|서는|야|지)|할 (?:예정|계획)|하는 ${JOB}|된다|됩니다|되고|되며|됨|돼|\\s*작업|[을를] (?:한다|합니다|진행)|(?=\\s*(?:$|[(\\[→:])))`;
const any = (...parts) => `(?:${parts.join('|')})`;

const CHANGE = any(verb('바꾸', '바꿔'), verb('고치', '고쳐'), verb('옮기', '옮겨'), verb('합치', '합쳐'), verb('나누', '나눠'), verb('쪼개', '쪼개'), verb('더하', '더해'), verb('만드', '만들어'), '만들고', verb('지우', '지워'), verb('없애', '없애'), '뺀다|뺍니다',
  verb('바뀌', '바뀌어'), verb('생기', '생겨'), verb('없어지', '없어져'), noun('변경|수정|이전|전환|변환|교체|통합|분리|추가|생성|삭제|제거|마이그레이션'));
const MOVE = any(verb('옮기', '옮겨'), verb('합치', '합쳐'), verb('덮어쓰', '덮어써'), noun('이전|변환|마이그레이션'));
const SWAP = any(verb('바꾸', '바꿔'), verb('바뀌', '바뀌어'), noun('변경|전환'));
const ERASE = any(verb('지우', '지워'), verb('비우', '비워'), verb('없애', '없애'), verb('버리', '버려'), verb('지워지', '지워져'), verb('없어지', '없어져'), verb('사라지', '사라져'), noun('삭제|제거|초기화|폐기'));
const REMOVE = any(verb('없애', '없애'), verb('지우', '지워'), verb('없어지', '없어져'), verb('사라지', '사라져'), '뺀다|뺍니다|끈다|끕니다|끊는다|끊습니다', noun('삭제|제거|폐지|중단|중지|종료'));

// 목적어와 동사 사이에 다른 목적어나 다른 마디가 끼면 그 동사의 목적어가 아니다
const GAP = '(?:\\s+(?!(?:안|못|절대)\\s)(?!\\S*(?:[을를이가는면며고때]|도록|눌러|(?<!에)서)\\s)\\S+|\\s+\\S*(?:이|가)\\s+(?:지나면|넘으면)){0,5}';
const does = (what, how) => new RegExp(`(?:${what})들?(?:\\s?(?:을|를|은|는|도|까지|이|가)${GAP}\\s+|\\s*)(?:${how})`, 'i');

// ── 무엇을 ──
const DB = '(?<![A-Za-z가-힣])(?:DB|디비|데이터베이스|SQLite)';
const PART = '표|칸|열|테이블|컬럼|칼럼|구조|스키마|형식|필드|인덱스';
const OF = '(?:의)?(?:\\s?(?:이름|형식|구조|모양|키|종류))?';
const KEPT = '(?:저장된|저장해 둔|기존|쌓인|쌓아 둔|지난|오래된|옛)\\s+(?:\\S+\\s+)?';
const STORE = `(?:자료|데이터)\\s?구조|데이터\\s?모델|저장(?:하는)?\\s?(?:형식|구조|방식|포맷|위치)|${DB}\\s?(?:의|에|에서)?(?:\\s+(?!\\S*[을를]\\s)\\S+){0,3}?\\s*(?:${PART})${OF}|${DB}`;
// 화면이나 문서에도 있는 말이라 둘레의 말과 함께 본다
const TABLE = `(?:스키마|schema|컬럼|칼럼|column|table)${OF}|(?:테이블|[A-Za-z_]{3,}\\s?표)(?:(?:에|의|에서)\\s+(?:\\S+\\s+){0,4}?(?:칸|열))?${OF}`;
const DATA = `자료|데이터|기록|내역|레코드|백업(?:본)?|(?<![가-힣])계정|회원(?:\\s?정보)?|(?<![가-힣])대화|게시글|댓글|첨부(?:\\s?파일)?|${DB}|${KEPT}(?:값|파일|설정|글|사진|메모|행)`;
const FEATURE = '기능|화면|메뉴|단추|버튼|(?<![가-힣])탭|페이지|API|옵션|(?<![가-힣])명령|지원';

const RULES = [
  { kind: 'structure', at: does(STORE, any(CHANGE, verb('올리', '올려'))) },
  { kind: 'structure', at: does(TABLE, CHANGE), unless: /화면|보이|보여|목록|너비|정렬|글자|색|스타일|html|css|readme|마크다운|문서|입력|도구|응답|요청|\bjson\b/i },
  { kind: 'structure', at: does(DATA, MOVE), unless: /화면|위로|아래로|왼쪽|오른쪽|옆으로|앞으로|뒤로/ },
  { kind: 'structure', at: does(`${KEPT}(?:자료|데이터|기록|값|파일)`, SWAP) },
  { kind: 'structure', at: /마이그레이션(?:[을를]\s*(?:새로 )?(?:돌린|돌립|돌리고|실행|추가|더한|더합|더하고|더해|만든|만듭|만들|작성|적용|한다|합니다)|\s*(?:실행|추가|작성|적용)|한다|합니다|하고|(?=\s*$))/ },
  { kind: 'erase', at: does(DATA, ERASE), unless: /누르|누른|눌러|클릭|단추|버튼|고른 |선택한/ },
  // 사용자가 눌러 지우는 기능은 괜찮지만, 저절로 지우는 기능은 모르는 사이에 자료가 사라진다
  { kind: 'erase', at: does(DATA, '(?:지우|비우|없애|삭제하)는 기능'), needs: /저절로|자동|매일|매주|매달|주기/ },
  { kind: 'remove', at: does(FEATURE, REMOVE) },
  { kind: 'breaks', at: /(?:안 될|못 쓸|망가질|깨질|멈출|잃을|끊길|사라질|날아갈) 수도? 있(?:다|습니다|음|고|으)|쓸 수 없게 (?:된|됩|되)|(?:더는|더 이상) (?:읽지|열지|열리지|지원하지) 않(?:는다|습니다|고|게)|호환되지 않(?:는다|습니다|고|게)/ },
  { kind: 'structure', at: /\b(?:alter|drop|rename|truncate)\s+(?:the\s+)?(?:\w+\s+)?(?:table|column|schema|database)s?\b|\b(?:change|migrate)\s+(?:the\s+)?(?:\w+\s+)?(?:schema|database)\b/i, unless: /\b(?:not|never|without|no|don't|doesn't)\b/i },
  { kind: 'erase', at: /\b(?:delete|remove|purge|wipe)\s+(?:(?:the|all|old|existing|stored|user)\s+)+(?:data|records?|rows?)\b/i, unless: /\b(?:not|never|without|no|don't|doesn't)\b/i },
];

// 하겠다는 꼴 바로 뒤에서 뜻이 뒤집히거나, 그 일을 하는 것이 아니라 그 일을 다루는 말이 되는 것
const UNDONE = /^\s*(?:(?:은|는|이|가|도|을|를)\s*)?(?:없|안 |않|아니|말고|못|금지|막|피한|피합|하지|되지|전에|전 |단추|버튼|기능|아이콘|메뉴|창|확인|여부|때|위한|시험|테스트|방법|문제|오류|버그|권한|이력|내역)/;
// 쓰고 버리는 것과, 자료가 아니라 글에 적힌 것. '임시 파일과 저장된 기록' 처럼 나란히 적은 것은 뒤의 것을 본다
const SPARE = /(?:임시|시험|테스트|캐시|예제|샘플|가짜|빌드|연습용|중복|겹치|tmp|temp|cache|mock|fixture|문서|설명|주석|안내|입력)(?!.*(?:과|와|하고|및)\s)[^,]{0,14}$/i;
// '하지 않는 것: …' 과, 지금 어떤지를 적은 문장
const ASIDE = /(?:하지 않|안 하|제외|금지|범위 밖|건드리지)[^:]{0,12}:|^(?:지금은|지금:|현재는|현재:|원래)/;
const BARE = /(?:변경|수정|이전|전환|변환|교체|통합|분리|추가|생성|삭제|제거|초기화|폐기|마이그레이션|중단|중지|종료|폐지)$/;
const SAID_NO = /없(?:이|음|다|습니다|고)|않|금지|제외/;

const clean = (text) => text.replace(/\*\*|__|~~|`/g, '').replace(/^\s*(?:[-*•]|\d+[.)])\s+/, '').trim();
const short = (text) => { const letters = [...text]; return letters.length > 70 ? `${letters.slice(0, 70).join('')}…` : text; };

function risky({ kind, at, unless, needs }, clause, after) {
  const hit = at.exec(clause);
  if (!hit || unless?.test(clause) || (needs && !needs.test(clause))) return false;
  if (kind === 'breaks') return !/지금|현재|가끔/.test(clause);
  const before = clause.slice(0, hit.index);
  const rest = clause.slice(hit.index + hit[0].length);
  if (SPARE.test(before) || UNDONE.test(rest)) return false;
  // '새로 고치면 기록이 사라집니다' 는 하려는 일이 아니라 고치려는 증상이다
  if (/사라[지진집져]|없어[지진집져]/.test(hit[0]) && /면\s/.test(before)) return false;
  // '표 변경, 자료 삭제 없이' 는 끝의 '없이' 가 앞까지 걸린다
  return !(!rest.trim() && BARE.test(hit[0]) && SAID_NO.test(after));
}

function inSentence(sentence) {
  if (ASIDE.test(sentence)) return [];
  const found = [];
  let end = 0;
  for (const part of sentence.split(/(?<=[가-힣](?:고|며))\s+|[,;]\s*/)) {
    end = sentence.indexOf(part, end) + part.length;
    const clause = part.replace(/[.!?…"'”’\s]+$/, '');
    for (const rule of RULES) if (risky(rule, clause, sentence.slice(end))) found.push({ kind: rule.kind, quote: short(clause) });
  }
  return found;
}
const inText = (text) => (text ?? '').split('\n').flatMap((line) => clean(line).split(/(?<=[.!?])\s+/)).filter(Boolean).flatMap(inSentence);

// 이름만으로 저장 구조를 정하는 파일임을 알 수 있는 경로
const STRUCTURE_FILE = /(?:^|\/)(?:migrations?|alembic)(?:\/|$)|\.(?:sql|prisma)$|(?:^|\/)(?:db|database|store|storage|models?|drizzle|prisma)\/(?:[^/]+\/)*schema(?:\.\w+)?$/i;
const TEST_FILE = /(?:^|\/)(?:tests?|__tests__|specs?|fixtures?)\/|\.(?:test|spec)\./i;

// 계획에서 위험해 보이는 일 [{ kind, quote }]. 고치는 배정이 하나도 없으면 바뀌는 것도 없다
export function foundRisks({ text, assignments }) {
  const writing = assignments.filter((item) => !item.readOnly);
  if (!writing.length) return [];
  const all = [
    ...inText(text),
    ...writing.flatMap((item) => [...inText(item.goal), ...inText(item.context)]),
    ...writing.flatMap((item) => item.paths).filter((file) => STRUCTURE_FILE.test(file) && !TEST_FILE.test(file)).map((file) => ({ kind: 'structure', quote: `고칠 경로 ${file}` })),
  ];
  return all.filter((item, index) => all.findIndex((other) => other.kind === item.kind && other.quote === item.quote) === index);
}

// ── 한 번만 되묻기 ──
const placeOf = (assignments) => createHash('sha256').update(JSON.stringify([...new Set(assignments.flatMap((item) => item.paths))].sort())).digest('hex').slice(0, 10);

// 되물었는지는 도구 호출 기록에서 읽는다. 따로 저장하는 것이 없다. 답을 받은 되묻기(body.riskAsks)는 빼서, 뒤에 같은 곳의 새 계획이 오면 다시 묻는다
function openAsks(hub, me, mark) {
  const answered = new Set(hub.store.all("SELECT * FROM approvals WHERE assignment_id = ? AND kind = 'plan'", me.id).flatMap((item) => item.body.riskAsks ?? []));
  return hub.store.all("SELECT calls.* FROM calls JOIN runs ON runs.id = calls.run_id WHERE runs.assignment_id = ? AND calls.tool = 'propose_plan' AND instr(calls.result_json, ?) > 0", me.id, mark).filter((call) => !answered.has(call.call_id));
}

function listed(found) {
  const shown = found.slice(0, 4).map((item) => `- ${KINDS[item.kind]}: "${item.quote}"`);
  return [...shown, ...(found.length > 4 ? [`- 그 밖에 ${found.length - 4}곳`] : [])].join('\n');
}
// 없다고만 하고 까닭은 적지 않은 답
const NO_REASON = /^(?:(?:전혀|아무|특별한|별다른|해당)\s*)*(?:위험|문제|영향|사항)?(?:은|이|가|도|성은|성이)?\s*(?:없음|없다|없습니다|하지 않음|하지 않다|하지 않습니다|괜찮음|괜찮습니다|안전함|안전합니다|none|no|n\/a|-)?[.!]?$/i;

// 계획의 위험을 정한다. given 은 AI 가 적은 위험(없으면 null). 되물을 것이면 거부하고, 아니면 { risk, record, note } 를 준다.
// risk 가 있으면 사용자에게 묻는다. record 는 계획 기록에, note 는 계획 글에 남긴다
export function weighPlan(hub, me, { text, assignments, given, noRisk }) {
  const reason = given || NO_REASON.test(noRisk?.trim() ?? '') ? null : noRisk.trim();
  const found = foundRisks({ text, assignments });
  if (!found.length) return { risk: given, record: reason ? { noRisk: reason } : {}, note: '' };
  const kinds = [...new Set(found.map((item) => item.kind))];
  const mark = `확인 번호 ${placeOf(assignments)}:`;
  const kindsOf = (call) => call.result.text.split(mark).at(-1).match(/[a-z]+/g) ?? [];
  const asks = openAsks(hub, me, mark).filter((call) => kindsOf(call).some((kind) => kinds.includes(kind)));
  const record = { found, riskAsks: asks.map((call) => call.call_id) };
  if (given) return { risk: given, record, note: '' };
  // 글은 견주지 않는다. 같은 곳에서 이미 물은 종류뿐이면 글만 바꿔 올린 것이다
  const asked = asks.flatMap(kindsOf);
  if (kinds.every((kind) => asked.includes(kind))) {
    if (reason) return { risk: null, record: { ...record, noRisk: reason }, note: `\n\n**위험 없음**: ${reason}` };
    return { risk: `AI 가 위험이 있는지 답하지 않아 허브가 계획에서 찾은 것을 보입니다.\n${listed(found)}`, record, note: '' };
  }
  // 되묻기 전에 적은 까닭은 찾은 것을 보고 한 답이 아니다. 버릇처럼 채워도 지나가지 않게 한 번은 보여 준다
  const early = reason ? '\nnoRisk 에 미리 적은 까닭은 이것을 보고 한 답이 아니라서 아직 받지 않았습니다.' : '';
  throw new RuleError(`아직 시작하지 않았습니다. risk 가 비었는데 위험할 수 있는 일이 계획에 보입니다.\n${listed(found)}${early}\n찾은 것을 하나씩 따져 보고, 같은 계획에 둘 중 하나를 적어 propose_plan 을 다시 부르세요.
- 잘되던 기능이 안 되거나 자료가 사라질 수 있으면 risk 에 무엇이 왜 그런지 적는다. 사용자의 승인을 받은 뒤 시작한다
- 찾은 것을 보고도 그럴 일이 없으면 noRisk 에 왜 없는지 적는다. 사용자에게 묻지 않고 바로 시작한다
둘 다 비워 다시 올리면 되묻지 않고 사용자에게 묻습니다. (${mark}${kinds.join('+')})`);
}
