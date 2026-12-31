// CLI 가 멈춘 까닭 가운데 바깥 환경 탓(인터넷, AI 서비스)과 말없이 사라진 것을 가려낸다. 두 어댑터가 함께 쓴다.
// 까닭은 CLI 가 주는 오류 종류와 HTTP 번호로 먼저 가리고(causeOf), 없을 때만 문구로 가린다.
// 문구는 설치된 CLI(Claude Code 2.1, Codex 0.180)를 가짜 서버로 돌려 받은 것과 그 안에 든 안내 글이다.
const NETWORK = /\b(ECONN[A-Z]+|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|ENETUNREACH|ENETDOWN|EHOSTUNREACH)\b|connection (error|refused|reset|closed|failed|lost|timed out)|connection .{0,30}was (lost|closed)|computer went to sleep|unable to connect|can.?t reach the api|fetch failed|socket hang up|(request|operation) timed out|error sending request|waiting for network|stream disconnected before completion(?!: (incomplete response|websocket request exceeds))/i;
const SERVICE = /overloaded|at capacity|high (demand|load)|\b(status:?|api error:) (429|5\d\d)\b|internal server error|service unavailable|bad gateway|gateway time-?out|server is temporarily/i;
const SERVER_FAULT = /\b(status:?|api error:) (429|5\d\d)\b/i;
// 설정·모델·요청이 잘못된 것은 기다려도 같다. 연결이 끊겼다는 말과 한 줄에 있어도 이쪽이 까닭이다
const MISTAKE = /does not exist|not have access|not (supported|allowed|permitted)|unknown (option|argument|command|model|variant|field)|unexpected argument|unrecognized|invalid[ _](request|settings?|config\w*|option|argument|value|model|schema|param\w*)/i;
const VERDICT = /^\s*(error|fatal)\b/i;
// 멈춘 까닭이 아닌 줄: 'warn: …', '2026-12-28T01:02:03Z WARN …', 'MCP server "x" …'
const WARNING = /^\s*(\d{4}-\d\d\S*\s+)?\W*(warn(ing)?|mcp server)\b/i;
const isMistake = (line) => MISTAKE.test(line) && !SERVER_FAULT.test(line) && !WARNING.test(line);

// 결과 없이 끝났을 때의 stderr 에서 까닭이 될 수 있는 줄만 남긴다. 한도와 로그인은 여기서 찾는다.
// 끝에 오류 줄이 있으면 경고를 빼고, 그것이 설정 잘못이면 그 앞줄을 모두 뺀다. 오류 줄이 따로 없으면 어느 것이 까닭인지 모르므로 그대로 둔다
export function verdictOf(text) {
  const lines = text.split('\n');
  const at = lines.findLastIndex((line) => isMistake(line) || VERDICT.test(line));
  return at < 0 ? text : lines.slice(isMistake(lines[at]) ? at : 0).filter((line) => !WARNING.test(line)).join('\n');
}

// 어댑터가 error.kind 에 적는 것 가운데, 실패로 끝내지 않고 환경이 돌아오기를 기다릴 까닭(core/limits.js)
export const ENV = ['network', 'service', 'login'];
// 글이 여러 줄이면 끝에서부터 까닭을 말한 줄을 찾는다. CLI 는 멈춘 까닭을 마지막에 적고, 앞줄은 MCP 연결 실패 같은 경고일 수 있다
export function envCause(text) {
  for (const line of text.split('\n').reverse()) {
    if (isMistake(line)) return null;
    if (NETWORK.test(line)) return 'network';
    if (SERVICE.test(line)) return 'service';
    if (VERDICT.test(line)) return null;
  }
  return null;
}

// CLI 가 적은 오류 종류(kind)와 HTTP 번호(status)로 먼저 가리고, 그것으로 모를 때만 문구로 가린다.
// kind 는 어댑터가 제 CLI 의 이름을 옮긴 것이다: limit·login·network·service·fatal 은 그대로 까닭이고,
// mistake 는 요청이 잘못된 것(기다려도 같다), rate 는 429(다 쓴 것인지 잠깐 몰린 것인지는 말하지 않는다), server 는 서비스나 인터넷(어느 쪽인지 말하지 않는다).
// said 는 어댑터가 제 문구로 찾은 것 { limit, fatal, login }. → 까닭. 모르면 null
export function causeOf({ kind = null, status = null }, said, text) {
  if (kind === 'mistake') return said.fatal ? 'fatal' : 'mistake';
  if (kind && kind !== 'rate' && kind !== 'server') return kind;
  if (status >= 500) return 'service';
  if (status === 401) return 'login';
  if (said.limit) return 'limit';
  if (kind === 'rate' || status === 429) return 'service';
  if (said.fatal) return 'fatal';
  if (said.login) return 'login';
  // 요청 자체를 물린 것(400 등)은 다시 보내도 같다
  if (status >= 400 && status !== 408) return 'mistake';
  return envCause(text) ?? (kind || status ? 'service' : null);
}

// 윈도우를 끄거나 로그아웃할 때, 창을 닫을 때, 끄는 중이라 뜨지 못했을 때의 종료 코드.
// 리눅스는 128 + 신호 번호다: 터미널 닫힘(1), Ctrl+C(2), 메모리가 모자라 커널이 끝냄(9), 서버를 끄거나 재부팅(15)
const SHUT_DOWN = new Set(process.platform === 'win32' ? [0x40010004, 0xC000013A, 0xC0000142] : [129, 130, 137, 143]);
// 까닭을 한마디도 남기지 않고 끝났으면 프로그램이 스스로 멈춘 것이 아니라 밖에서 꺼진 것이다
export const vanished = (code, said) => code !== 0 && (SHUT_DOWN.has(code) || !said.trim());
