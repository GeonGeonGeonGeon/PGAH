// 시스템 설정·프로그램 설치·레지스트리·디스크, 그리고 리눅스 서버 자체를 바꾸는 명령.
import { changesSystem } from '../hidden.js';
import { changesLinux, ownsPlaces } from '../linux.js';
import { KILL } from './kill.js';
import { has, programName } from './parse.js';
import { isInside, underTemp } from './places.js';

export const SYSTEM = ['reg', 'setx', 'netsh', 'bcdedit', 'diskpart', 'schtasks', 'regedit', 'regsvr32', 'icacls', 'takeown', 'shutdown', 'set-executionpolicy', 'new-service',
  'set-service', 'stop-service', 'restart-computer', 'stop-computer', 'new-netfirewallrule', 'choco', 'winget', 'scoop', 'msiexec'];

export function systemDanger(name, args, next) {
  const lower = args.map((arg) => arg.toLowerCase());
  if (SYSTEM.includes(name) && !['query', '/query', 'list', 'search'].includes(lower[0])) return `${name} (시스템 설정·프로그램 변경)`;
  if (name === 'sc' && ['create', 'delete', 'config', 'stop', 'start'].includes(lower[0])) return 'sc (서비스 변경)';
  if (/^(set|new|remove)-item(property)?$/.test(name) && lower.some((arg) => /^(hk(lm|cu|cr|u)|registry):/.test(arg))) return '레지스트리 변경';
  // 'npm test -- -g 이름' 의 -g 는 시험 프로그램에 넘기는 것이다
  const own = /^(run|run-script|test|t)$/.test(lower[0]) && lower.includes('--') ? lower.slice(0, lower.indexOf('--')) : lower;
  if (['npm', 'pnpm', 'yarn'].includes(name) && has(own, '-g', '--global', 'global')) return `${name} 전역 설치`;
  if (KILL.includes(name)) return `${name} (다른 프로그램 끝내기)`;
  if (name === 'format' && lower.some((arg) => /^[a-z]:$/.test(arg))) return '디스크 포맷';
  const changed = changesSystem(name, lower, next);
  if (changed) return changed;
  if (['format-volume', 'clear-disk'].includes(name) || name.startsWith('mkfs') || (name === 'dd' && lower.some((arg) => arg.startsWith('of=') && arg !== 'of=/dev/null'))) return '디스크 덮어쓰기';
  return null;
}

// 리눅스에서만 보는 것: 서버 자체를 바꾸는 명령과, 프로젝트·임시 폴더 밖의 권한 바꾸기
export function linuxDanger(name, args, tokens, places, root, locate) {
  const raw = tokens.find((token) => programName(token) === name) ?? '';
  // 프로젝트의 './service' 는 이름만 같은 스크립트다
  if (raw.includes('/') && !raw.startsWith('/')) return null;
  const owns = ownsPlaces(name, args);
  const beyond = owns?.places.some((target) => places.some((cwd) => {
    const file = locate(target, cwd);
    return file ? !isInside(file, root) && !underTemp(file) : owns.deep || /^(~|\$\{?HOME\b)/.test(target);
  }));
  return beyond ? `${name} (프로젝트 밖의 권한을 바꿈)` : changesLinux(name, args);
}

// ── 같은 종류 ── 사용자가 '이 문제에서는 계속 허용' 을 누르면 다시 묻지 않을 묶음의 이름. 분명한 꼴만 적고, 여기 없으면 null 이라 매번 묻는다.
// 지우기, git 기록 정리, 디스크, 다른 프로그램을 대신 돌리는 것, 받는 곳이 명령에 보이지 않는 내보내기는 일부러 넣지 않았다
const PACKAGE_VERB = { install: 'install', i: 'install', add: 'install', uninstall: 'uninstall', remove: 'uninstall', rm: 'uninstall', un: 'uninstall', update: 'update', upgrade: 'update', up: 'update', link: 'link' };
const CMDLET_KINDS = /^((new|set|start|stop|restart|suspend|resume)-service|(new|set|enable|disable)-netfirewallrule|(enable|disable)-(windowsoptionalfeature|scheduledtask)|register-scheduledtask|set-executionpolicy)$/;
const hiveOf = (text) => (/^(hkcu|hkey_current_user)\b/i.test(text) ? 'HKCU' : /^(hklm|hkey_local_machine)\b/i.test(text) ? 'HKLM' : null);

export function systemKind(name, args) {
  const lower = args.map((arg) => arg.toLowerCase().replace(/^\/\//, '/'));
  const [first = ''] = lower;
  if (lower.some((arg) => /^-(computername|cimsession)/.test(arg))) return null; // 다른 컴퓨터
  if (['npm', 'pnpm', 'yarn'].includes(name)) {
    const verb = lower.find((arg) => !/^(-g|--global|global)$/.test(arg)) ?? '';
    return Object.hasOwn(PACKAGE_VERB, verb) ? `${name} -g ${PACKAGE_VERB[verb]}` : null;
  }
  if (['winget', 'choco', 'scoop'].includes(name)) return /^(install|upgrade|update|uninstall)$/.test(first) ? `${name} ${first}` : null;
  if (name === 'msiexec') return /^[-/](i|package)$/.test(first) ? 'msiexec install' : /^[-/](x|uninstall)$/.test(first) ? 'msiexec uninstall' : null;
  if (name === 'reg') return first === 'add' && hiveOf(args[1] ?? '') ? `reg add ${hiveOf(args[1])}` : null;
  if (/^(set|new)-item(property)?$/.test(name)) {
    const hives = new Set(lower.filter((arg) => /^(hk\w+|registry):/.test(arg)).map(hiveOf));
    return hives.size === 1 && !hives.has(null) ? `${name} ${[...hives][0]}` : null;
  }
  if (name === 'setx') return lower.some((arg) => /^[-/][sup]$/.test(arg)) ? null : `setx${lower.some((arg) => /^[-/]m$/.test(arg)) ? ' /m' : ''}`;
  if (name === 'sc' || name === 'net') return /^(start|stop)$/.test(first) ? `${name} ${first}` : null;
  if (name === 'schtasks') return /^\/(create|change|run|end)$/.test(first) && !lower.some((arg) => /^\/[su]$/.test(arg)) ? `schtasks ${first}` : null;
  if (name === 'netsh') { const words = /^((?:[a-z0-9]+ )*?(?:add|set))( |$)/.exec(lower.join(' ')); return words ? `netsh ${words[1]}` : null; }
  return CMDLET_KINDS.test(name) ? name : null;
}

// 리눅스 서버: 패키지 설치와 서비스 켜고 끄기만. sudo 로 돌리는 나머지는 매번 묻는다
export function linuxKind(name, args) {
  const [verb = '', ...rest] = args.filter((arg) => arg !== '-y');
  const known = /^(apt|apt-get|dnf|yum|snap)$/.test(name) ? /^(install|update|upgrade)$/ : name === 'systemctl' ? /^(start|stop|restart|reload)$/ : null;
  return known?.test(verb) && !rest.some((arg) => /^(-[^y-]|--(?!yes$|no-install-recommends$))/.test(arg)) ? `${name} ${verb}` : null;
}
