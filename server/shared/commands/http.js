// curl·wget·Invoke-WebRequest: 외부로 보내는가, 내 PC 로만 보내는가, 어디로 보내는가.

const SEND_METHOD = /^(post|put|patch|delete)$/i;

// '-sX DELETE', '-sSd a=1' 처럼 값을 받지 않는 글자 뒤에 붙여 쓴 것
const CURL_JOINED = /^-[sSkLfivgNIjqnGlR0-9#]+([XdFT])(.*)$/;

// 'curl -G -d q=x' 는 자료를 주소에 붙여 읽기만 한다. 아는 옵션만 있고 파일(@)을 싣지 않을 때만 그렇게 본다
function curlGets(args) {
  const at = args.findIndex((arg) => ['-G', '--get'].includes(arg));
  return at >= 0 && (at === 0 || !args[at - 1].startsWith('-') || /^-[sSkLfiv]+$/.test(args[at - 1])) && !args.some((arg) => arg.includes('@'))
    && args.every((arg) => !arg.startsWith('-') || /^(-[sSkLfiv]+|-[GdHom]|--(get|data|data-urlencode|header|output|max-time|silent|fail|location))$/.test(arg));
}

// PowerShell 은 '-Method:Post' 처럼 옵션과 값을 붙여 쓰기도 한다
const WEB = ['invoke-webrequest', 'iwr', 'invoke-restmethod', 'irm'];
const WEB_METHOD = /^-(me(t(h(od?)?)?)?|customm\w*)$/i;
const apart = (name, args) => (WEB.includes(name) ? args.flatMap((arg) => {
  const [, option, value] = /^(-[a-z]+):([^]*)$/i.exec(arg) ?? [];
  return !option ? [arg] : !value || /^\$(true|false)$/i.test(value) ? [option] : [option, value];
}) : args);

function curlSends(name, args) {
  if (name === 'curl' && curlGets(args)) return false;
  if (name === 'curl' && args.some((arg, index) => { const joined = CURL_JOINED.exec(arg); return joined && (joined[1] !== 'X' || SEND_METHOD.test(joined[2] || args[index + 1] || '')); })) return true;
  if (args.some((arg, index) => ['-X', '--request', '--method'].includes(arg) && SEND_METHOD.test(args[index + 1] ?? ''))) return true;
  const attached = args.find((arg) => /^(-X|--request=|--method=)\w+/.test(arg))?.replace(/^(-X|--request=|--method=)/, '');
  if (SEND_METHOD.test(attached ?? '')) return true;
  return args.some((arg) => /^(-d|-F|-T|--data.*|--form.*|--json.*|--upload-file.*|--post-(data|file).*|--body-(data|file).*)$/.test(arg) || /^-[dFT]./.test(arg));
}

export function httpSends(name, args) {
  if (name === 'curl' || name === 'wget') return curlSends(name, args);
  const given = apart(name, args);
  return WEB.includes(name) && given.some((arg, index) => /^-(b(o(dy?)?)?|infi(le?)?|form)$/i.test(arg) || (WEB_METHOD.test(arg) && SEND_METHOD.test(given[index + 1] ?? '')));
}

// ── 내 PC 로 보내는 요청 ──
export const HTTP = ['curl', 'wget', 'invoke-webrequest', 'iwr', 'invoke-restmethod', 'irm'];
const LOCAL = /^(https?:\/\/)?(localhost|127\.0\.0\.1|\[::1\])(:(\d+|\$\{?[\w:]+\}?))?([/?#].*)?$/i;
// 값을 하나 받는 옵션. 여기 없는 옵션(프록시, 설정 파일)의 값은 주소로 보여 '내 PC 가 아님' 이 된다
const HTTP_VALUED = {
  curl: /^(-[sSkLfivgNIjqnGlR0-9#]*[XdFTHouAbcemw]|--(request|data(-\w+)*|form(-string)?|json|header|upload-file|output|user|user-agent|cookie|cookie-jar|max-time|connect-timeout|write-out|retry|retry-delay))$/,
  wget: /^-[qSNc]*[OoTtU]$/,
  powershell: /^-(me(t(h(od?)?)?)?|customm\w*|b(o(dy?)?)?|infi(le?)?|form|headers|contenttype|outfile|timeoutsec|websession|sessionvariable|useragent)$/i,
};
// 값을 받지 않거나 붙여 쓴 것 가운데 받는 곳을 바꾸지 않는 옵션
const HTTP_KNOWN = {
  curl: /^(-[sSkLfivgNIjqnGlOJR0-9#]+|-[sSkLfivgNIjqnGlR0-9#]*[XdFTHouAbcemw].+|--(silent|show-error|fail|fail-with-body|location|insecure|include|verbose|compressed|head|get|globoff|no-buffer|no-progress-meter|http1\.[01]|http2|ipv4|ipv6|tlsv1\.[0-3]|(request|data(-\w+)*|form(-string)?|json|header|output|user|max-time)=.*))$/,
  wget: /^(-[qSNcnvd]+|-[qSNc]*[OoTtU].+|--(quiet|no-verbose|continue|server-response|no-check-certificate)|--(post-(data|file)|body-(data|file)|method|header|output-document|timeout|tries|user-agent)=.*)$/,
  powershell: /^-(uri|useb\w*|skipcertificatecheck|skiphttperrorcheck|passthru|disablekeepalive)$/i,
};
const ELSEWHERE = /^(-[sSkLfivgNIjqnGlR0-9#]*[Kx].|-i.|--(proxy|preproxy|config|input-file|execute|base)=)/;

// 앞에서부터 읽어 주소로 보이는 것(targets)과 옵션을 가른다. '-d -o 주소' 의 -o 는 -d 의 값이라 옵션이 아니다. 모르는 옵션의 값은 주소에 섞인다
function httpParts(name, args) {
  const valued = HTTP_VALUED[name] ?? HTTP_VALUED.powershell;
  const [targets, options] = [[], []];
  const list = apart(name, args);
  for (let i = 0; i < list.length; i += 1) {
    if (!list[i].startsWith('-') || list[i] === '-') targets.push(list[i]);
    else if (valued.test(list[i])) { options.push([list[i], list[i + 1] ?? '']); i += 1; } else options.push([list[i]]);
  }
  return { valued, targets, options };
}

export function toLocal(name, args) {
  const { valued, targets } = httpParts(name, args);
  return targets.length > 0 && targets.every((target) => LOCAL.test(target)) && (valued === HTTP_VALUED.powershell || !args.some((arg) => ELSEWHERE.test(arg)));
}

// '계속 허용' 할 종류: '방법 주소' 또는 null. 주소가 하나로 분명할 때만 그것을 받는 곳으로 본다
export function httpKind(name, args) {
  const { valued, targets, options } = httpParts(name, args);
  const windows = valued === HTTP_VALUED.powershell;
  const [target] = targets;
  if (options.some(([option, value]) => value === undefined && !(HTTP_KNOWN[name] ?? HTTP_KNOWN.powershell).test(option))) return null; // 모르는 옵션이 다음 것을 값으로 먹으면 주소를 잘못 읽는다
  if (targets.length !== 1 || !/^(https?:\/\/)?[\w.-]+(:\d+)?([/?][^\s$`{}[\]\\*#]*)?$/i.test(target) || /%(?![0-9a-f]{2})/i.test(target)) return null;
  if ((!windows && args.some((arg) => ELSEWHERE.test(arg))) || args.some((arg) => /^(-H)?\s*host\s*:/i.test(arg))) return null;
  const methods = new Set(options.flatMap(([arg, next = '']) => {
    if (windows) return WEB_METHOD.test(arg) ? [next.toUpperCase()] : [];
    const joined = name === 'curl' ? CURL_JOINED.exec(arg) : null;
    if (joined?.[1] === 'X') return [(joined[2] || next).toUpperCase()];
    if (/^(-X|--request|--method)$/.test(arg)) return [next.toUpperCase()];
    const attached = /^(?:-X|--request=|--method=)(.+)$/.exec(arg);
    return attached ? [attached[1].toUpperCase()] : [];
  }));
  const uploads = !windows && args.some((arg) => /^(-T|--upload-file)/.test(arg) || CURL_JOINED.exec(arg)?.[1] === 'T');
  const [method = uploads ? 'PUT' : 'POST'] = methods;
  const url = URL.parse(/^https?:/i.test(target) ? target : `http://${target}`);
  return url && methods.size < 2 && /^[A-Z]+$/.test(method) ? `${method} ${url.href}` : null;
}
