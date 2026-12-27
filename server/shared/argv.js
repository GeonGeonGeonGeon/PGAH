// 등록된 툴의 실행 명령을 셸 없이 띄울 수 있게 나눈다. 따옴표만 풀고 역슬래시는 경로로 본다
export function splitCommand(command) {
  const out = [];
  for (const match of String(command).matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)) out.push(match[1] ?? match[2] ?? match[3]);
  return out;
}
