#!/usr/bin/env bash
# 端到端核验一键运行：自动从源码重建 dist、启动静态服务器（随机端口）并运行 Playwright。
# 依赖：Node 22 + 全局 Playwright 1.65（容器预装于 /opt/node-22）与
#       /home/node/.cache/ms-playwright 下的 Chromium；Python 3.12 仅用标准库。
set -euo pipefail
cd "$(dirname "$0")/.."

export NODE_PATH="${NODE_PATH:-}:/opt/node-22/lib/node_modules"
export PATH="/opt/node-22/bin:/opt/python-3.12/bin:${PATH:-}"

NODE_BIN="$(command -v node || echo /opt/node-22/bin/node)"
PY_BIN="$(command -v python3 || echo /opt/python-3.12/bin/python3)"
export PYTHON="$PY_BIN"

echo "[run-verify] node=$($NODE_BIN -v) python=$($PY_BIN -V 2>&1)"
echo "[run-verify] rebuild dist from src"
"$PY_BIN" build.py

exec "$NODE_BIN" verification/verify.cjs "$@"
