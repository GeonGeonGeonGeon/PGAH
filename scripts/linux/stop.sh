#!/usr/bin/env bash
# 허브를 끈다: bash scripts/linux/stop.sh
# 서비스는 남지만 다시 켜지 않는다. 켜려면 sudo systemctl restart pgah. 서버를 재부팅해도 켜진다
cd "$(dirname "${BASH_SOURCE[0]}")/../.." || exit 1
exec node scripts/stop.js
