#!/bin/zsh -l
set -eu
cd "$(dirname "$0")"
if ! command -v node >/dev/null || ! command -v npm >/dev/null; then
  echo "请先安装 Node.js 24 并重试"
  exit 1
fi
if [[ ! -f node_modules/markdown-it/dist/browser/markdown-it.umd.min.js || ! -f node_modules/pdfjs-dist/legacy/build/pdf.min.mjs || ! -f node_modules/mammoth/package.json || ! -f node_modules/parse5/package.json || ! -f node_modules/yauzl/package.json || ! -f node_modules/qrcode-terminal/package.json ]]; then
  npm ci --ignore-scripts --omit=dev
fi
port=4317
if [[ -z "${HUB_ORIGIN:-}" ]]; then
  while /usr/sbin/lsof -nP -iTCP:"$port" -sTCP:LISTEN -t >/dev/null 2>&1; do
    (( port += 1 ))
    if (( port > 4330 )); then
      echo "本机端口已占用。请指定空闲端口。"
      exit 1
    fi
  done
fi
echo "请在浏览器打开下方实际地址并输入本次连接码。按 Control+C 停止。"
exec node src/server.js --antigravity --port "$port"
