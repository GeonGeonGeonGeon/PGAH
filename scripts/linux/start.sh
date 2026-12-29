#!/usr/bin/env bash
# 허브를 켠다. 서비스(keep.js)가 부르고, systemd 가 없는 곳에서는 직접 실행한다: bash scripts/linux/start.sh
# 끊긴 업데이트를 되돌리면 이 파일도 바뀔 수 있어, 한 덩어리로 읽히게 묶는다
{
  cd "$(dirname "${BASH_SOURCE[0]}")/../.." || exit 1
  data="${HUB_DATA:-data}"
  if [ -e "$data/update/running.json" ]; then node "$data/update/update.mjs" "$data/update/running.json" recover; fi
  exec node scripts/start.js --no-tray --no-browser
}
