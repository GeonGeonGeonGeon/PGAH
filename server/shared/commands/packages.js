// 패키지 프로그램(npm, pnpm, yarn, cargo, gem, twine, dotnet, nuget)이 외부로 올리는가. 하위 명령 자리의 낱말로 본다.
// 내 PC 에서만 도는 것으로 아는 하위 명령만 풀어 주고, 모르는 것(플러그인, 남의 명령을 돌리는 것)은 뒤에 'publish' 가 있어도 묻는다.
const UPLOADS = /^(publish|unpublish|upload|push|deprecate)$/;
const JS = /^(install|i|in|ci|add|remove|rm|uninstall|un|unlink|link|ln|update|up|upgrade|outdated|audit|dedupe|prune|rebuild|pack|version|init|set|config|c|cache|store|ls|list|la|ll|why|explain|view|info|show|search|fund|doctor|test|t|tst)( |$)/;
const LOCAL = {
  npm: JS, pnpm: JS, yarn: JS,
  cargo: /^(build|b|check|c|test|t|bench|doc|d|clippy|fmt|fix|clean|new|init|add|remove|rm|update|search|info|tree|fetch|vendor|metadata|package|install|uninstall|nextest)( |$)/,
  gem: /^(install|uninstall|update|build|list|search|info|cleanup|env|environment|contents|dependency|fetch|unpack|which|check|pristine)( |$)/,
  twine: /^check( |$)/,
  dotnet: /^(publish|build|test|vstest|restore|clean|new|pack|sln|add|remove|list|reference|package|format|store|workload|build-server|tool (install|update|uninstall|list|restore|search))( |$)/,
  nuget: /^(install|restore|pack|list|search|locals|update|spec|config|sources?|verify)( |$)/,
};
// 시험이나 검사를 돌리는 스크립트와 프로그램. 뒤의 낱말은 고를 시험의 이름이다
const TESTS = /^(tests?|lint|check|typecheck|e2e|unit|spec|tsc|jest|vitest|mocha|eslint|prettier|playwright|cypress)([:._-].*)?$/;
const RUN = /^(run|run-script)$/;

// 하위 명령 앞에 오는 옵션: 값을 받는 것, 받지 않는 것. 프로그램마다 뜻이 다른 것(-w, -C, -f)은 모르는 옵션으로 둔다
const VALUED = /^--(prefix|registry|tag|access|loglevel|cache|userconfig|globalconfig|otp|dir|cwd|filter|config|manifest-path)$/;
const FLAG = /^(--|-g|--global|-s|--silent|-r|--recursive|-q|--quiet|-d+|-v+|--verbose|--offline|--locked|--frozen|--if-present|--workspaces|-ws|-y|--yes|--json|--ignore-scripts|--no-[\w-]+|--[\w-]+=.*)$/;
// 하위 명령이 될 수 있는 자리들. 모르는 옵션 뒤의 낱말은 그 옵션의 값일 수도 있어 그다음 낱말까지 본다
function seats(lower, from = 0) {
  const found = [];
  for (let i = from; i < lower.length; i += 1) {
    if (!/^[-+]/.test(lower[i])) return [...found, i]; // '+nightly' 는 cargo 의 판 고르기
    if (VALUED.test(lower[i])) i += 1;
    else if (!FLAG.test(lower[i]) && lower[i].startsWith('-') && /^[^-]/.test(lower[i + 1] ?? '-')) { i += 1; found.push(i); }
  }
  return found;
}

// dotnet publish 는 내 PC 에 결과물을 만든다. 게시 프로필, 웹 배포 주소, 컨테이너 저장소를 주면 밖으로 내보낼 수 있다
const DOTNET_SENDS = /\b(publishprofile\w*|msdeployserviceurl|containerregistry)=|\bwebpublishmethod=(?!filesystem)|\bpublishurl=["']?(https?|ftps?):/;

function sendsFrom(name, lower, at) {
  const [sub, rest] = [lower[at], lower.slice(at + 1)];
  if (name === 'dotnet' && sub === 'publish') return rest.some((arg) => DOTNET_SENDS.test(arg));
  if (UPLOADS.test(sub)) return true;
  if (isLocal(name, lower, at) || TESTS.test(sub)) return false;
  // 스크립트나 내 프로그램에 넘긴 것은 그 프로그램의 하위 명령 자리만 본다: 'npm run release -- publish'
  const next = (from) => seats(lower, from).some((seat) => UPLOADS.test(lower[seat]));
  if (/^(cargo|dotnet)$/.test(name) && /^(run|r)$/.test(sub)) return next(Math.max(lower.indexOf('--'), at) + 1);
  if (RUN.test(sub)) return seats(lower, at + 1).some((seat) => UPLOADS.test(lower[seat]) || (!TESTS.test(lower[seat]) && next(seat + 1)));
  if (/^(exec|dlx|x)$/.test(sub) && seats(lower, at + 1).every((seat) => TESTS.test(lower[seat]))) return false;
  return rest.some((arg) => UPLOADS.test(arg));
}
const isLocal = (name, lower, at) => LOCAL[name].test(lower.slice(at).filter((arg) => !arg.startsWith('-')).join(' '));

// 패키지 프로그램이 아니면 null, 맞으면 { sends: 외부로 올리는가, args: 이름으로 더 볼 인자(내 PC 에서만 도는 하위 명령이면 null) }
export function packageCall(name, args) {
  if (!Object.hasOwn(LOCAL, name)) return null;
  const lower = args.map((arg) => arg.toLowerCase());
  const found = seats(lower);
  if (found.some((at) => sendsFrom(name, lower, at))) return { sends: true, args };
  if (found.length && found.every((at) => isLocal(name, lower, at) || TESTS.test(lower[at]))) return { sends: false, args: null };
  // 'npm --prefix web run deploy' 처럼 앞에 옵션이 와도 스크립트의 이름을 본다
  const run = /^(npm|pnpm|yarn)$/.test(name) ? found.find((at) => RUN.test(lower[at])) : undefined;
  if (run !== undefined) return { sends: false, args: ['run', ...args.slice(seats(lower, run + 1)[0] ?? args.length)] };
  return { sends: false, args: name === 'yarn' && found.length ? args.slice(found[0]) : args };
}
