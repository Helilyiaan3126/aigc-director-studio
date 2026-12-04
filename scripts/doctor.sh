#!/bin/sh
if ! command -v node >/dev/null 2>&1; then
  echo "[缺失] 未检测到 Node.js（需要 >= 22.6，推荐 22.18 LTS 以上）。"
  echo "macOS 请先运行：brew install node@22"
  exit 1
fi
exec node "$(dirname "$0")/studio.mjs" doctor "$@"
