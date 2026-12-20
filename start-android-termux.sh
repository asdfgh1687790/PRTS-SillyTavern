#!/usr/bin/env bash
# PRTS-SillyTavern Android (Termux) 一键启动脚本
set -euo pipefail

cd "$(dirname "$0")"

echo "=========================================="
echo "  PRTS-SillyTavern · Android Termux 启动器"
echo "=========================================="

if ! command -v node >/dev/null 2>&1; then
    echo "[1/3] 未检测到 Node.js，正在通过 pkg 安装 nodejs-lts ..."
    pkg update -y && pkg install -y nodejs-lts
fi

NODE_VER="$(node -v)"
echo "[1/3] Node.js 已就绪: ${NODE_VER}"

if [ ! -d "node_modules" ] || [ ! -f "node_modules/express/package.json" ]; then
    echo "[2/3] 首次运行：正在安装依赖（仅生产依赖，跳过重型脚本）..."
    export NODE_ENV=production
    npm install --no-save --no-audit --no-fund --loglevel=error --omit=dev --ignore-scripts
else
    echo "[2/3] 依赖目录 node_modules 已存在，跳过安装。"
fi

echo "[3/3] 启动 PRTS-SillyTavern（手机浏览器打开 http://127.0.0.1:8000，可点「添加到主屏幕」作为独立 App 使用）"
echo "提示：按 Ctrl+C 停止服务。"
export NODE_ENV=production
exec node server.js --browserLaunchEnabled=false "$@"
