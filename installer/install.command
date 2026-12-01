#!/bin/bash
# Keycat 桌宠 · Mac 安装脚本
# 用法：双击本文件；若提示没有权限，在「终端」里运行  bash install.command

set -e
cd "$(dirname "$0")"

echo ""
echo "  🐱  Keycat 桌宠 · 正在安装"
echo "  ─────────────────────────"

# 1) 解压 Electron（macOS 自带的 unzip 会正确还原符号链接）
if [ ! -f electron.zip ]; then
  echo "  ✗ 找不到 electron.zip，请确认所有文件都在同一个文件夹里"
  exit 1
fi

echo "  · 解压运行时…"
rm -rf _tmp Keycat.app
unzip -q electron.zip -d _tmp
mv _tmp/Electron.app ./Keycat.app
rm -rf _tmp

# 2) 放入应用代码
echo "  · 写入应用代码…"
RES="Keycat.app/Contents/Resources/app"
rm -rf "$RES"
mkdir -p "$RES"
cp -R app/* "$RES/"
rm -f Keycat.app/Contents/Resources/default_app.asar

# 3) 改名字和标识
echo "  · 配置应用信息…"
PLIST="Keycat.app/Contents/Info.plist"
PB=/usr/libexec/PlistBuddy
$PB -c "Set :CFBundleName Keycat" "$PLIST" 2>/dev/null || true
$PB -c "Set :CFBundleDisplayName Keycat" "$PLIST" 2>/dev/null || \
  $PB -c "Add :CFBundleDisplayName string Keycat" "$PLIST" 2>/dev/null || true
$PB -c "Set :CFBundleIdentifier com.keycat.pet" "$PLIST" 2>/dev/null || true
$PB -c "Set :CFBundleShortVersionString 1.0.0" "$PLIST" 2>/dev/null || true
$PB -c "Add :LSUIElement bool true" "$PLIST" 2>/dev/null || true

# 4) 重新签名（未签名/签名损坏的 app 在 Apple Silicon 上打不开）
echo "  · 重新签名…"
xattr -cr Keycat.app 2>/dev/null || true
codesign --force --deep --sign - Keycat.app 2>&1 | sed 's/^/    /' || true

# 5) 去掉隔离属性，打开
echo "  · 启动…"
xattr -dr com.apple.quarantine Keycat.app 2>/dev/null || true
open Keycat.app

echo ""
echo "  ✓ 装好了。猫应该已经出现在屏幕右下角。"
echo ""
echo "  第一次运行时，系统会问「辅助功能」权限："
echo "    系统设置 → 隐私与安全性 → 辅助功能 → 勾选 Keycat"
echo "  授权后，在任何软件里打字，键帽都会从猫的键盘飞出来。"
echo ""
echo "  托盘（菜单栏）图标可以：显示/隐藏、鼠标穿透、开机自启、退出。"
echo ""
