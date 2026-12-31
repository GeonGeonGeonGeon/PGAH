// 카드에서 판단하는 부분: 고른 답 채우기, 위험한 명령의 까닭을 쉬운 말로 풀기.
import { LEAVE } from '../../server/shared/answers.js';

// ── 질문 ── 답은 ['pick', 고른 것] 이나 ['write', 쓴 글]. 직접 쓰기를 눌렀지만 글이 비었으면 아직 답이 아니다
export const answerOf = (pick) => pick?.[1]?.trim() ?? '';
// 이미 고른 답과 쓴 답은 그대로 두고, 비어 있는 질문만 추천으로 채운다
export const fillAnswers = (questions, picks) => questions.map((item) => ({ id: item.id, answer: answerOf(picks[item.id]) || (item.options[0] ?? LEAVE) }));

// ── 위험한 명령 ── [무슨 일이 생기는가, 되돌릴 수 있는가]
// 까닭은 서버가 준 글뿐이고 명령의 인자는 보지 않는다. 그래서 한 프로그램이 여러 일을 하면 '~하거나' 로 모두 적고, 그 가운데 무엇인지 아는 척하지 않는다.
const NO_FILES = '지워진 파일은 허브의 되돌리기로 살릴 수 없습니다.';
const UNSAVED = 'git 에 기록하지 않은 내용은 사라지면 되살리지 못할 수 있습니다.';
const SENT = '밖으로 나간 자료는 거두어들일 수 없습니다.';
const BY_HAND = '허브의 되돌리기로는 돌아오지 않습니다. 원래 설정을 알아야 직접 되돌릴 수 있습니다.';
const DEPENDS = '무엇을 하는지에 따라 달라, 되돌릴 수 있는지 허브가 알 수 없습니다.';

const RIGHTS = ['파일을 누가 보고 고칠 수 있는지를 바꿉니다. 쓰던 프로그램이나 사람이 그 파일을 못 열게 될 수 있습니다.', BY_HAND];
const ADMIN = ['컴퓨터의 무엇이든 바꿀 수 있는 관리자나 다른 계정의 권한으로 명령을 실행합니다.', DEPENDS];
const GENERAL = ['이 프로젝트가 아니라 컴퓨터 자체의 설정이나 프로그램을 바꿉니다. 다른 프로그램에도 영향이 갈 수 있습니다.', BY_HAND];
const REGISTRY = ['윈도우와 프로그램의 설정이 적힌 곳(레지스트리)을 바꾸거나 지웁니다. 잘못되면 프로그램이나 윈도우가 제대로 돌지 않을 수 있습니다.', BY_HAND];
const VARIABLE = ['여러 프로그램이 함께 읽는 컴퓨터의 설정값(환경변수)을 바꿉니다.', BY_HAND];
const WIPE = ['디스크(저장 장치)를 지우거나 덮어씁니다. 거기에 든 파일을 모두 잃습니다.', '지워진 파일은 되돌릴 수 없습니다.'];
const BLIND = ['명령의 내용이 가려져 있어, 무슨 일이 생길지 허브도 알 수 없습니다.', '되돌릴 수 있는지도 알 수 없습니다.'];

// '시스템 설정·프로그램 변경' 과 '서버 설정·프로그램 변경' 은 프로그램 이름으로 더 나눈다. 여기 없으면 GENERAL 이다
const SYSTEM = [
  [/^(choco|winget|scoop|msiexec|apt|apt-get|aptitude|snap|flatpak|dnf|yum|zypper|apk|pacman|rpm|dpkg|do-release-upgrade|unattended-upgrade|uninstall-package|(add|remove)-appxpackage)$/,
    ['이 컴퓨터에 프로그램을 설치하거나 지우거나 다른 버전으로 바꿉니다.', '프로그램은 다시 설치하거나 지울 수 있지만, 그 프로그램에 저장돼 있던 설정과 자료는 돌아오지 않을 수 있습니다.']],
  [/^(shutdown|restart-computer|stop-computer|reboot|halt|poweroff|telinit|init)$/, ['이 컴퓨터를 끄거나 다시 시작하는 명령입니다. 돌고 있는 일이 끊깁니다.', '저장하지 않은 작업은 사라질 수 있습니다.']],
  [/^(diskpart|initialize-disk|resize-partition|(new|set|remove)-partition|mkswap|fdisk|sfdisk|sgdisk|gdisk|cfdisk|parted|wipefs|resize2fs|blkdiscard|growpart|mdadm|cryptsetup|tune2fs|fsck|e2fsck|(pv|vg|lv)[a-z]+)$/,
    ['디스크(저장 장치)를 나누거나 지우거나 구성을 바꿉니다. 거기에 든 파일을 모두 잃을 수 있습니다.', '지워진 파일은 되돌릴 수 없습니다.']],
  [/^(bcdedit|update-grub|grub-install|update-initramfs)$/, ['컴퓨터가 켜지는 방식을 바꿉니다. 잘못되면 컴퓨터가 켜지지 않을 수 있습니다.', BY_HAND]],
  [/^(vssadmin|wbadmin|restore-computer|(disable|enable)-computerrestore)$/, ['컴퓨터의 백업이나 복원 지점을 만들거나 지우거나, 그것으로 컴퓨터를 되돌립니다.', '지워진 백업은 되살릴 수 없습니다.']],
  [/^clear-recyclebin$/, ['휴지통을 비웁니다.', '비운 뒤에는 휴지통에 있던 파일을 되살릴 수 없습니다.']],
  [/^cipher$/, ['이미 지운 파일을 다시 살리지 못하게 디스크의 빈 곳을 덮어씁니다.', '되돌릴 수 없습니다.']],
  [/^(wevtutil|clear-eventlog|remove-eventlog|journalctl)$/, ['컴퓨터가 남겨 둔 작업 기록을 지우거나 기록하는 방식을 바꿉니다.', '지워진 기록은 되살릴 수 없습니다.']],
  [/^wsl$/, ['이 컴퓨터에 설치한 리눅스(WSL) 하나를 그 안의 파일까지 모두 지웁니다.', '지워진 파일은 되돌릴 수 없습니다.']],
  [/^(icacls|takeown|setcap)$/, RIGHTS],
  [/^(schtasks|(new|set|enable|disable)-scheduledtask|(un)?register-scheduledtask|crontab|at|atrm)$/, ['정해 둔 때에 저절로 도는 일을 만들거나 바꾸거나 지우거나 실행합니다.', BY_HAND]],
  [/^(sc|systemctl|service|update-rc\.d|(new|set|remove|start|stop|restart|suspend|resume)-service)$/, ['뒤에서 늘 도는 프로그램(서비스)을 켜거나 끄거나 바꿉니다. 그 프로그램에 기대는 다른 것도 멈출 수 있습니다.', BY_HAND]],
  [/^(netsh|(new|set|remove|enable|disable|rename|add)-(netadapter\w*|netipaddress|netfirewall\w+|dnsclientserveraddress)|ip|ifconfig|route|ip6?tables|iptables-restore|nft|ufw|firewall-cmd|netplan|nmcli|resolvectl|tailscale)$/,
    ['인터넷 연결이나 방화벽 설정을 바꿉니다. 연결이 끊기거나, 막아 둔 접속이 열릴 수 있습니다.', BY_HAND]],
  [/^((new|set|remove|enable|disable|rename|add)-local(user|group|groupmember)|user(add|del|mod)|(add|del)(user|group)|group(add|del|mod)|chpasswd|gpasswd|newusers|chsh|chfn|vipw|passwd|chage|visudo)$/,
    ['컴퓨터에 로그인하는 계정이나 그 계정의 비밀번호·권한을 바꾸거나 지웁니다.', BY_HAND]],
  [/^(runas|su|sudoedit|runuser|pkexec|chroot)$/, ADMIN],
  [/^setx$/, VARIABLE],
  [/^(reg|regedit)$/, REGISTRY],
];
const system = (name) => SYSTEM.find(([names]) => names.test(name))?.[1] ?? GENERAL;

// 괄호 안의 글 → 풀이. '프로그램 (무슨 일)' 로 오는 까닭은 이것으로 알아본다
const DONE = {
  '프로젝트 밖을 지움': ['이 프로젝트 폴더 밖에 있는 파일이나 폴더를 지웁니다.', NO_FILES],
  'git 기록까지 지움': ['이 프로젝트에 쌓아 온 작업 기록(git)까지 지웁니다. 앞 버전으로 돌아갈 수 없게 될 수 있습니다.', '지워진 기록은 허브의 되돌리기로 살릴 수 없습니다.'],
  '지울 위치를 미리 알 수 없음': ['파일을 지우는데, 어디의 무엇을 지울지 허브가 미리 알 수 없습니다.', NO_FILES],
  '찾은 파일을 모두 지움': ['조건에 맞는 파일을 찾아 모두 지웁니다.', '지워진 파일은 되살리지 못할 수 있습니다.'],
  '폴더를 통째로 지움': ['폴더를 그 안의 파일까지 통째로 지웁니다.', '지워진 파일은 되살리지 못할 수 있습니다.'],
  지움: ['파일이나 폴더를 지웁니다.', '지워진 파일은 되살리지 못할 수 있습니다.'],
  '프로젝트 밖의 권한을 바꿈': RIGHTS,

  '작업 중인 변경을 버림': ['아직 git 에 기록하지 않은 고친 내용을 버립니다.', UNSAVED],
  '파일 변경을 버림': ['아직 git 에 기록하지 않은 고친 내용을 버립니다.', UNSAVED],
  '추적하지 않는 파일을 지움': ['git 에 한 번도 기록하지 않은 파일을 지웁니다.', UNSAVED],
  '작업 중인 변경을 치움': ['아직 git 에 기록하지 않은 고친 내용을 따로 치워 두거나, 치워 둔 것을 다시 꺼냅니다.', '치워 둔 내용은 다시 꺼낼 수 있지만, 지금 고친 것과 겹치면 손으로 맞춰야 합니다.'],
  '치워 둔 변경을 아주 지움': ['전에 따로 치워 둔 고친 내용을 아주 지웁니다.', UNSAVED],
  '파일 변경을 버리거나 브랜치를 옮김': ['아직 git 에 기록하지 않은 고친 내용을 버리거나, 파일을 다른 작업 줄기(브랜치)의 내용으로 바꿉니다.', UNSAVED],
  '브랜치를 옮김': ['파일을 다른 작업 줄기(브랜치)의 내용으로 바꿉니다.', '원래 줄기로 다시 옮길 수 있습니다. 다만 아직 git 에 기록하지 않은 내용은 사라질 수 있습니다.'],
  '작업 폴더를 지움': ['따로 만들어 둔 작업 폴더 하나를 지웁니다.', UNSAVED],
  '기록을 정리함': ['쌓아 온 작업 기록(git)을 고쳐 쓰거나 오래된 것을 지웁니다.', '사라진 기록은 되살리지 못할 수 있습니다.'],

  '외부로 연결': ['다른 컴퓨터에 연결합니다. 이 컴퓨터의 자료를 보내거나 그쪽 컴퓨터를 바꿀 수 있습니다.', SENT],
  '외부로 보냄': ['다른 컴퓨터와 파일을 주고받습니다. 이 컴퓨터의 파일이 밖으로 나갈 수 있습니다.', SENT],
  '외부로 올림': ['만든 것을 인터넷에 올려 다른 사람이 보거나 쓰게 합니다.', '나중에 내려도 그사이 받아 간 것은 거둘 수 없습니다.'],
  '이름으로 보아 외부로 올림': ['이름을 보면 만든 것을 인터넷에 올리는 명령 같습니다. 안의 내용은 허브가 보지 못해 확실하지 않습니다.', SENT],
  'GitHub 에 쓰기': ['GitHub 에 있는 이 프로젝트나 다른 저장소의 내용을 만들거나 바꾸거나 지웁니다. 다른 사람에게 바로 보일 수 있습니다.', '올라간 글과 지워진 것은 허브가 되돌릴 수 없습니다.'],
  '외부 서비스 조작': ['인터넷에서 돌고 있는 서비스나 거기에 둔 자료를 만들거나 바꾸거나 지울 수 있습니다. 요금이 들 수도 있습니다.', '그쪽에서 바뀌거나 지워진 것은 허브가 되돌릴 수 없습니다.'],

  '관리자 권한으로 실행': ADMIN,
  '다른 프로그램 끝내기': ['이 컴퓨터에서 돌고 있는 다른 프로그램을 끝냅니다.', '프로그램은 다시 켤 수 있지만, 저장하지 않은 작업은 사라질 수 있습니다.'],
  '서비스 변경': system('sc'),
};
DONE['외부 서비스를 바꿈'] = DONE['외부 서비스 조작'];

const PUBLISH = ['만든 것을 누구나 받을 수 있는 곳(패키지 저장소)에 올리거나, 올려 둔 것을 내립니다.', '올린 것은 그사이 받아 간 사람이 있으면 거둘 수 없고, 지우지 못할 수도 있습니다.'];
// 글 전체로 알아보는 까닭
const WHOLE = {
  '프로젝트 밖까지 바뀜': ['이 프로젝트 폴더 밖의 파일까지 함께 바뀝니다.', '프로젝트 밖의 파일은 허브의 되돌리기로 살릴 수 없습니다.'],
  'git 전역 설정 바꾸기': ['이 컴퓨터의 모든 프로젝트가 함께 쓰는 git 설정을 바꿉니다.', BY_HAND],
  '외부로 보내는 요청': ['명령에 적힌 인터넷 주소로 자료를 보냅니다. 받는 쪽의 자료가 바뀌거나 지워질 수도 있습니다.', SENT],
  '레지스트리 변경': REGISTRY,
  '레지스트리·인증서 지우기': ['윈도우와 프로그램의 설정(레지스트리)이나 신원을 확인하는 데 쓰는 파일(인증서)을 지웁니다. 프로그램이나 로그인이 안 될 수 있습니다.', '지워진 것은 허브가 되살릴 수 없습니다.'],
  '사용자 환경변수 바꾸기': VARIABLE,
  '디스크 포맷': WIPE,
  '디스크 덮어쓰기': WIPE,
  '내용을 볼 수 없게 부호화한 명령': BLIND,
  '내용을 미리 볼 수 없는 명령을 실행': BLIND,
};

function meaning(text) {
  if (Object.hasOwn(WHOLE, text)) return WHOLE[text];
  if (/^\S+ 전역 설치$/.test(text)) return ['이 프로젝트가 아니라 컴퓨터 전체에서 쓰는 프로그램을 설치하거나 지우거나 바꿉니다.', '허브의 되돌리기로는 돌아오지 않습니다. 직접 지우거나 다시 설치해야 합니다.'];
  const [, name, why] = /^(.+) \(([^()]+)\)$/s.exec(text) ?? [];
  if (!why) return null;
  if (why === '시스템 설정·프로그램 변경' || why === '서버 설정·프로그램 변경') return system(name.toLowerCase());
  if (why === '외부로 올림' && name.endsWith(' 배포')) return PUBLISH;
  if (why === '외부로 연결' && name === 'send-mailmessage') return ['메일을 보냅니다.', '보낸 메일은 거두어들일 수 없습니다.'];
  return Object.hasOwn(DONE, why) ? DONE[why] : null;
}

// 서버가 준 까닭(여럿이면 ' · ' 로 이어져 온다) → { known: [{ what, undo }], unknown: [서버의 글] }.
// 모르는 글은 짐작하지 않고 그대로 돌려준다. 까닭 글은 server/shared 의 commands.js·hidden.js·linux.js 가 만든다
export function dangerWords(reason) {
  const [known, unknown] = [new Map(), new Set()];
  for (const text of String(reason ?? '').split(' · ').map((part) => part.trim()).filter(Boolean)) {
    const found = meaning(text);
    if (found) known.set(found[0], { what: found[0], undo: found[1] }); else unknown.add(text);
  }
  return { known: [...known.values()], unknown: [...unknown] };
}
