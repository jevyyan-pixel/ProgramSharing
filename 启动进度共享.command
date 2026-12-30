#!/bin/zsh -l
set -eu
cd "$(dirname "$0")"
if ! command -v node >/dev/null || ! command -v npm >/dev/null; then
  echo "请先安装 Node.js 24 并重试"
  exit 1
fi
if [[ ! -f node_modules/markdown-it/dist/browser/markdown-it.umd.min.js ]]; then
  npm ci --ignore-scripts --omit=dev
fi
echo "浏览器打开 http://127.0.0.1:4317 ，输入下方连接码。按 Control+C 停止。"
exec node src/server.js --antigravity
