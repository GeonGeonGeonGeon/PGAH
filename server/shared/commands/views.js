// 바꾸는 일도 하는 프로그램이 보기만 하는가.
import { ghGets } from './gh.js';
import { SYSTEM } from './system.js';

// ── 보기만 하는 명령 ── 바꾸는 일도 하는 프로그램이라 보기로 아는 꼴만 적는다. 여기 없으면 아래의 규칙이 판단한다
const PACKAGE_VIEW = /^(ls|list|ll|la|root|prefix|bin|outdated|view|info|show|search|why|explain|help|get)( |$)|^(config|c) (get|list|ls)( |$)|^global (list|bin|dir)( |$)/;
const VIEWS = {
  npm: PACKAGE_VIEW, pnpm: PACKAGE_VIEW, yarn: PACKAGE_VIEW,
  cargo: /^(search|help|info)( |$)/, gem: /^(search|list|info|help)( |$)/, dotnet: /^help( |$)/,
  winget: /^$|^--info$|^(list|ls|search|find|show|view|features|hash|validate)( |$)|^(source|pin) list( |$)|^(upgrade|update)( --include-unknown)?$/,
  choco: /^$|^(list|search|find|info|outdated|help)( |$)|^(sources?|config|features?|pin)($| (list|get)( |$))/,
  scoop: /^$|^(list|search|info|status|which|prefix|depends|export|cat|checkup|help)( |$)|^(config|cache|bucket)$|^config (?!rm$)\S+$|^(bucket (list|known)|(alias|shim) list|cache show)( |$)|^[a-z]+ --help$/,
  reg: /^compare( |$)|^[a-z]+ \/\?$/,
  schtasks: /^$|^(\/\/|-)query( |$)|^\/[a-z]+ \/\?$/,
  bcdedit: /^$|^\/{1,2}enum( [a-z]+)?( \/{1,2}v)?$|^\/{1,2}v$/,
  icacls: /^$|^[^@\s]\S*( \/{1,2}(t|c|l|q|verify))*$/,
  netsh: /^((interface|int|ip|ipv4|ipv6|tcp|udp|portproxy|teredo|advfirewall|firewall|consec|monitor|wlan|lan|http|winhttp|winsock|dnsclient|dns|trace|bridge) )*show( |$)/,
  ssh: /^$/,
  gh: /^$|^(version|help|completion)( |$)|^run watch( |$)|^config (get|list)( |$)/,
  aws: /^$|^([a-z0-9-]+ ){0,2}help$|^(s3 ls|configure (list|get|list-profiles)|logs (tail|filter-log-events)|dynamodb (scan|query))( |$)|^[a-z0-9-]+ (wait|(describe|list|head|lookup|batch-get)-[a-z0-9-]+|get-(?!(object|id)( |$))[a-z0-9-]+)( |$)/,
  az: /^$|^version( |$)|^config get( |$)|^(?!config )([a-z][\w-]* )+(list|show|exists)(-[\w-]+)?( -|$)/,
  gcloud: /^$|^(version|info|help|config (list|get|get-value)|auth list|app describe|storage (ls|cat|du)|logging read|builds log)( |$)|^([a-z][\w-]* )*(logs read|(?!(add|remove|set|update|clear|delete|move|reset|enable|disable)-)[a-z][\w-]*s (list|describe))( |$)/,
  gsutil: /^$|^(ls|du|cat|stat|hash|version|help)( |$)|^(acl|defacl|iam|cors|lifecycle|logging|versioning|label|web) get( |$)|^notification list( |$)/,
  vercel: /^(ls|list|inspect|logs|whoami|dev|build)( |$)|^(env|domains|projects?|dns|certs|alias|teams) (ls|list|inspect)( |$)/, // 'vercel' 만 치거나 모르는 말을 붙이면 배포한다
  netlify: /^(dev|build|status|sites:list|functions:list|addons:list|help)( |$)/,
  firebase: /^(serve|emulators:[a-z]+|[a-z:]+:list|functions:log|help)( |$)/,
  heroku: /^(apps|ps|releases|addons|domains|buildpacks|status|version|logs)( -|$)|^[a-z]+:(info|whoami)( |$)/,
};
// 하위 명령 앞에 올 수 있는 옵션: [값을 받는 것, 받지 않는 것]. 모르는 옵션이 앞에 있으면 보기로 치지 않는다
const PACKAGE_LEAD = [/^$/, /^(-g|--global|-s|--silent)$/];
const LEAD = {
  npm: PACKAGE_LEAD, pnpm: PACKAGE_LEAD, yarn: PACKAGE_LEAD,
  aws: [/^--(profile|region|output|query|color)$/, /^--(no-cli-pager|no-paginate|no-sign-request|(profile|region|output|query|color)=.*)$/],
  gcloud: [/^--(project|account|configuration|format|verbosity)$/, /^(-q|--quiet|--(project|account|configuration|format|verbosity)=.*)$/],
  gsutil: [/^$/, /^-[mq]$/],
  firebase: [/^(-p|--project)$/, /^--project=.*$/],
};
// '--help' 를 맨 끝에 붙이면 도움말만 보여 주는 프로그램. 남의 명령을 돌리는 run·exec 은 그 명령에 넘어간다
const HELPS = ['npm', 'pnpm', 'yarn', 'cargo', 'dotnet', 'docker', 'winget', 'choco', 'gh', 'az', 'gcloud', 'vercel', 'netlify', 'firebase'];
const HELP = /^(?!.*\b(run|exec|dlx|x|ssh) )([a-z][\w:-]* |-g |--global )*--help$/;
// 비밀값을 화면에 내보이는 조회는 지금처럼 묻는다
const SECRET = /secret[-_ ]|password|-token|credential|connection-string|publishing|with-decryption|key=clear|\bkeys list/;

export function looksOnly(name, args) {
  if (args.some((arg) => arg.includes('`'))) return false; // 안에 다른 명령이 들었을 수 있다
  const [valued, flag] = LEAD[name] ?? [/^$/, /^$/];
  let at = 0;
  for (let arg = args[0]?.toLowerCase(); arg && (valued.test(arg) || flag.test(arg)); arg = args[at]?.toLowerCase()) at += valued.test(arg) ? 2 : 1;
  const line = args.slice(at).map((arg) => arg.toLowerCase().replace(/\s/g, '_')).join(' ');
  if (SECRET.test(line)) return false;
  if (line === '/?' && SYSTEM.includes(name)) return true;
  if (HELPS.includes(name) && HELP.test(line)) return true;
  return Object.hasOwn(VIEWS, name) && ((args.length === 1 && /^(--version|-v|-\?|--help)$/.test(line)) || VIEWS[name].test(line) || (name === 'gh' && ghGets(args)));
}
