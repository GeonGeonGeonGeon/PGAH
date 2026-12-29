// 리눅스에서 서버 자체를 바꾸는 명령 알아보기. commands.js 의 danger 가 리눅스에서만 쓴다.
// 하는 일이 보기와 바꾸기로 나뉘는 프로그램은 보기로 아는 꼴만 지나가게 하고 나머지는 묻는다. 값은 인자를 빈칸으로 이은 글에 맞춰 본다.
const NEVER = /^(?!)/; // 보기가 따로 없는 것
const HELP = /^(--help|--version|-V|-h|help|version)$/;
const PACKAGES = /^(list|show|search|info|policy|depends|rdepends|showpkg|madison|changelog|repolist|check-update|provides|find|services|connections|changes|known|query)( |$)/;

const VIEWS = {
  // 프로그램 설치
  apt: PACKAGES, 'apt-get': PACKAGES, aptitude: PACKAGES, snap: PACKAGES, flatpak: PACKAGES, dnf: PACKAGES, yum: PACKAGES, zypper: PACKAGES, apk: PACKAGES,
  'apt-mark': /^show/, 'apt-key': /^list/, 'add-apt-repository': /^(-L|--list)$/, 'dpkg-reconfigure': NEVER, 'do-release-upgrade': /^(-c|--check-dist-upgrade-only)$/, 'unattended-upgrade': /--dry-run/, pacman: /^-(Q|Ss|Si)/, rpm: /^(-q|--query)/,
  dpkg: /^(-[lLsSpIcC]|--(list|listfiles|status|search|print-\S+|info|contents|get-selections|audit|compare-versions))( |$)/,
  // 서비스와 예약 실행
  systemctl: /^$|^(status|show|cat|list-\S+|is-\S+|get-default)( |$)/, service: /^--status-all$|^\S+ status$/, 'systemd-run': NEVER, 'update-rc.d': NEVER, crontab: /(^| )-l( |$)/, at: /^-[lc]( |$)/, atrm: NEVER,
  journalctl: /^(?!.*--(vacuum|rotate|flush|relinquish|setup-keys|update-catalog))/, loginctl: /^$|^(list-|show-|\S+-status)/,
  // 계정과 권한
  ...Object.fromEntries(['useradd', 'userdel', 'usermod', 'adduser', 'deluser', 'groupadd', 'groupdel', 'groupmod', 'addgroup', 'delgroup', 'chpasswd', 'gpasswd', 'newusers', 'chsh', 'chfn', 'vipw', 'sudoedit', 'su', 'runuser', 'pkexec', 'chroot', 'setcap'].map((name) => [name, NEVER])),
  passwd: /^(-S|--status)/, chage: /^(-l|--list) /, visudo: /^(-c|--check)$/,
  // 디스크
  ...Object.fromEntries(['umount', 'swapoff', 'mkswap', 'gdisk', 'cfdisk', 'resize2fs', 'blkdiscard', 'growpart'].map((name) => [name, NEVER])),
  mount: /^(-l( -t \S+)?)?$/, swapon: /^$|^(-s|--show)/, fdisk: /^(-l|--list)/, sfdisk: /^(-[ldJ]|--(list|dump|json))/, sgdisk: /^(-p|--print) /, parted: /^(-l|--list)|print$/, wipefs: /^(?!.*(-\w*[ao]|--(all|offset)))/,
  mdadm: /^(-[DEQ]|--(detail|examine|query))/, cryptsetup: /^(status|luksDump|isLuks) /, tune2fs: /^-l /, fsck: /^-\w*n/, e2fsck: /^-\w*n/, losetup: /^$|^(-a|-l|--all|--list)/,
  // 켜고 끄기, 커널
  ...Object.fromEntries(['reboot', 'halt', 'poweroff', 'telinit', 'init', 'insmod', 'rmmod', 'depmod', 'update-grub', 'grub-install', 'update-initramfs', 'update-ca-certificates', 'locale-gen'].map((name) => [name, NEVER])),
  sysctl: /^(?!.*(=|(^| )(-w|-p|--write|--load|--system)))/, modprobe: /^(-n|-c|--dry-run|--show)/, ldconfig: /^-p$/, 'update-alternatives': /^--(display|list|query|get-selections)/,
  // 네트워크
  ip: /^(?!.*(^| )(add|a?del|delete|set|flush|change|replace|append|prepend|exec|restore|attach)( |$))/, ifconfig: /^(-a|\S*)$/, route: /^(-\w+)*$/, iptables: /(^| )(-[LS]|--list|--list-rules)( |$)/, ip6tables: /(^| )(-[LS]|--list|--list-rules)( |$)/,
  'iptables-restore': NEVER, nft: /^(-\w+ )*list /, ufw: /^(status|show|app (list|info))( |$)/, 'firewall-cmd': /--(list|get|state|query)/, netplan: /^(get|status|info)( |$)/, nmcli: /^$|(^| )(show|status|list)( |$)/,
  resolvectl: /^$|^(status|query|statistics|show-\S+)( |$)/, tailscale: /^(status|ip|ping|netcheck|whois|dns status)( |$)/,
  // 이름과 시각
  hostnamectl: /^(status|hostname)?$/, hostname: /^(-\S+)?$/, timedatectl: /^$|^(status|show|list-timezones|timesync-status|show-timesync)( |$)/, localectl: /^$|^(status|list-)/, date: /^(?!.*(^| )(-s|--set))/, hwclock: /^(-r|--show)?$/,
};
const LVM = /^(pv|vg|lv)(create|remove|extend|reduce|resize|rename|change|convert|move|export|import|merge|split)$/;
// 하위 명령 앞에 올 수 있는, 값을 받는 옵션
const VALUED = { systemctl: /^-[nptoP]$/, apt: /^-[oc]$/, 'apt-get': /^-[oc]$/, iptables: /^$/ };
const LED = /^(apt|apt-get|aptitude|snap|dnf|yum|systemctl|loginctl|timedatectl|resolvectl|nmcli)$/;

export function changesLinux(name, args) {
  if (LVM.test(name)) return `${name} (서버 설정·프로그램 변경)`;
  if (!Object.hasOwn(VIEWS, name)) return null;
  let at = 0;
  if (LED.test(name)) while (args[at]?.startsWith('-') && !HELP.test(args[at])) at += VALUED[name]?.test(args[at]) ? 2 : 1;
  const line = args.slice(at).join(' ');
  if (HELP.test(line) || VIEWS[name].test(line)) return null;
  // 'apt-get -s install x' 는 해 보기만 한다
  if (/^(apt|apt-get)$/.test(name) && args.some((arg) => /^(-s|--simulate|--dry-run|--just-print)$/.test(arg))) return null;
  return `${name} (서버 설정·프로그램 변경)`;
}

// sudo 를 붙였어도 보기만 하는가. 서버를 통째로 바꿀 수 있어, 보기로 아는 것 말고는 무엇이든 묻는다
const READS = /^(ls|cat|head|tail|grep|egrep|zgrep|zcat|stat|file|du|df|wc|ss|netstat|lsof|ps|id|whoami|groups|free|uptime|lsblk|blkid|last|who|true|find)$/;
export function asRoot(name, args, tokens) {
  const why = 'sudo (관리자 권한으로 실행)';
  if (!name) return tokens.some((token) => /^(-[lvkKV]+|--(list|validate|reset-timestamp|remove-timestamp|version))$/.test(token)) ? null : why;
  if (READS.test(name)) return name === 'find' && args.some((arg) => /^-(exec|ok|delete|fprint|fls)/.test(arg)) ? why : null;
  return Object.hasOwn(VIEWS, name) && !changesLinux(name, args) ? null : `sudo ${name} (관리자 권한으로 실행)`;
}

// 권한·주인을 바꾸는 명령이 가리키는 곳. 그런 명령이 아니면 null
export function ownsPlaces(name, args) {
  if (!['chmod', 'chown', 'chgrp', 'chattr', 'setfacl'].includes(name)) return null;
  const words = args.filter((arg) => !arg.startsWith('-') || arg === '-');
  // 'chmod -x 파일' 처럼 - 로 시작하는 권한이나 --reference 가 있으면 첫 낱말부터 파일이다
  const given = name === 'setfacl' || args.some((arg) => arg.startsWith('--reference')) || (['chmod', 'chattr'].includes(name) && args.some((arg) => (name === 'chmod' ? /^-[rwxXst]+$/ : /^-[aid]+$/).test(arg)));
  return { places: words.slice(given ? 0 : 1), deep: args.some((arg) => arg === '--recursive' || /^-\w*R/.test(arg)) };
}
