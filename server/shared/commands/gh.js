// GitHub CLI(gh). 무엇을 하는지는 하위 명령 자리의 낱말로만 본다. 제목·본문·라벨에 든 'status' 나 'list' 는 세지 않는다.
const REPO = /^(-R|--repo)$/;
const NESTED = /^repo (deploy-key|autolink|license|gitignore)$/; // 'gh repo deploy-key list' 는 한 칸 더 들어간다
const ALONE = /^(browse|co|copilot)$/; // 하위 명령이 없어 뒤에 오는 낱말은 파일이나 브랜치의 이름이다
const READS =/^(view|list|ls|status|diff|checks|search)$/;

// 하위 명령의 낱말들 [묶음, 할 일, 한 칸 더]. 저장소를 고르는 옵션은 어디에 와도 건너뛰고, 모르는 옵션은 다음 것을 값으로 먹을 수 있어 거기서 멈춘다
function ghWords(args) {
  const words = [];
  for (let i = 0; i < args.length && words.length < 3; i += 1) {
    if (REPO.test(args[i])) i += 1;
    else if (!args[i].startsWith('-')) words.push(args[i]);
    else if (!args[i].startsWith('--repo=')) break;
  }
  return words;
}

export function ghReads(args) {
  const [group, verb, deeper] = ghWords(args);
  if (group === 'status' || group === 'search') return true;
  if (group === 'api') return !args.some((arg) => /^(-x|--method|-f|--field|--raw-field|--input)/i.test(arg));
  if (ALONE.test(group)) return false;
  return READS.test((NESTED.test(`${group} ${verb}`) ? deeper : verb) ?? '');
}

// 'gh api -X GET ... -f q=x' 는 값을 주소에 붙여 읽기만 한다
export function ghGets(args) {
  if (args[0] !== 'api' || args.some((arg) => /^--input|graphql/i.test(arg))) return false;
  const methods = args.flatMap((arg, index) => (/^(-X|--method)$/.test(arg) ? [args[index + 1] ?? ''] : /^(-X|--method=)/.test(arg) ? [arg.replace(/^(-X=?|--method=)/, '')] : []));
  return methods.length > 0 && methods.every((method) => /^get$/i.test(method));
}

// '계속 허용' 할 종류: 하는 일과 저장소. 저장소가 하나로 분명하지 않으면 null
export function ghKind(args) {
  const [group = '', verb = ''] = ghWords(args);
  const at = args.findIndex((arg) => /^(-R|--repo)(=|$)/.test(arg));
  const repo = at < 0 ? '' : args[at].split('=')[1] ?? args[at + 1] ?? '';
  // 앞의 옵션이 '-R' 을 값으로 먹거나, 뒤에 또 적은 것이나 주소가 저장소를 바꿀 수 있다
  const clear = (at === 2 || !args[at - 1]?.startsWith('-')) && !args.some((arg, index) => index !== at && /^(https?:|-R|--repo)/i.test(arg));
  if (!clear || !/^(pr|issue|release|run|workflow|label)$/.test(group) || !/^(?!delete)[a-z-]+$/.test(verb) || !/^[\w.-]+(\/[\w.-]+){1,2}$/.test(repo)) return null;
  const kind = `gh ${group} ${verb} ${repo.toLowerCase()}`;
  // -R 말고도 다른 저장소를 적는 것. 옮기기는 옮겨 갈 곳까지 같아야 하고, 나머지는 매번 묻는다
  if (/^(clone|develop)$/.test(verb)) return null;
  if (verb !== 'transfer') return kind;
  const [issue, to = '', ...more] = args.filter((arg, index) => index > 1 && index !== at && !(index === at + 1 && !args[at].includes('=')));
  return /^\d+$/.test(issue) && /^[\w.-]+(\/[\w.-]+){1,2}$/.test(to) && !more.length ? `${kind} → ${to.toLowerCase()}` : null;
}
