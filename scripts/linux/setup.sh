#!/usr/bin/env bash
# 리눅스 서버에 설치한다: bash scripts/linux/setup.sh
# 필요한 것을 점검·설치하고(scripts/setup.js), 서버가 켜질 때 저절로 켜지는 서비스(pgah)로 등록해 켠다. 서비스를 등록할 때만 sudo 를 쓴다.
# 다시 실행해도 된다. 폴더를 옮겼거나 Node 를 다시 설치했으면 다시 실행해 서비스의 경로를 맞춘다.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/../.."

if [ "$(id -u)" = 0 ]; then
  echo 'root 나 sudo 로 실행하지 마세요. 일반 계정으로 로그인해 다시 실행하세요(README 의 "서버에 설치")' >&2
  exit 1
fi
if ! command -v node >/dev/null; then
  echo 'Node.js 가 없습니다. 아래 명령으로 설치하고 다시 실행하세요.' >&2
  echo '  curl -fsSL https://deb.nodesource.com/setup_26.x | sudo -E bash - && sudo apt install -y nodejs' >&2
  exit 1
fi

node scripts/setup.js

if [ ! -d /run/systemd/system ]; then
  echo '이 컴퓨터에는 systemd 가 없어 저절로 켜지게 등록하지 못했습니다. 켤 때마다 bash scripts/linux/start.sh 를 실행하세요.'
  exit 0
fi
echo
echo '서버가 켜질 때 저절로 켜지게 등록합니다. 비밀번호를 물으면 이 계정의 것을 넣으세요.'
unit="$(node scripts/linux/service.js)"
printf '%s\n' "$unit" | sudo tee /etc/systemd/system/pgah.service >/dev/null
sudo systemctl daemon-reload
sudo systemctl enable pgah
sudo systemctl restart pgah
node scripts/linux/service.js --wait
