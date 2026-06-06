#!/bin/bash
# 积分管理中心 PWA — 一键启动
#   ./start.sh          开发模式 (热更新)
#   ./start.sh preview  预览模式 (生产构建 + PWA 测试)
set -e
cd "$(dirname "$0")"

MODE="${1:-dev}"
PORT=8083
IP=$(ipconfig getifaddr en0 2>/dev/null || echo "你的IP")

if [ "$MODE" = "preview" ]; then
  echo "🏗️  构建生产版本..."
  npx vite build
  echo ""
  echo "⭐ 积分管理中心 PWA — 预览模式"
  echo "   本地:       http://localhost:${PORT}"
  echo "   iPhone 测试: http://${IP}:${PORT}"
  echo ""
  echo "📱 添加到主屏幕:"
  echo "   iPhone: Safari 打开 → 分享 → 添加到主屏幕"
  echo "   Android: Chrome 打开 → 菜单 → 添加到主屏幕"
  echo "   Mac:     Chrome 地址栏右侧安装图标"
  echo ""
  npx vite preview --host --port ${PORT} --open
else
  echo "⭐ 积分管理中心 PWA — 开发模式"
  echo "   本地:       http://localhost:${PORT}"
  echo "   iPhone 测试: http://${IP}:${PORT}"
  echo ""
  echo "📱 Safari 打开 → 分享 → 添加到主屏幕 → 即可安装"
  echo ""
  npx vite --host --port ${PORT} --open
fi
