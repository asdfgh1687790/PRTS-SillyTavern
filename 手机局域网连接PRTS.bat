@echo off
chcp 65001 >nul
cd /d "%~dp0"
title PRTS-SillyTavern 手机局域网直连服务

set "NODE_EXE=%~dp0runtime\node\node.exe"
if not exist "%NODE_EXE%" set "NODE_EXE=node"

echo ============================================================
echo   PRTS-SillyTavern · 手机局域网直连模式（供安卓/iOS 访问）
echo ============================================================
echo.
echo [提示] 请确保手机和电脑连在同一个 Wi-Fi 下。
echo [提示] 电脑防火墙如弹窗，请勾选“专用网络”并允许访问。
echo [提示] 手机浏览器打开下方任意地址后，点击浏览器菜单“添加到主屏幕”
echo        即可获得全屏独立 PRTS-SillyTavern 安卓 App 体验！
echo.
powershell -NoProfile -Command "Get-NetIPAddress -AddressFamily IPv4 | Where-Object { $_.IPAddress -notlike '127.*' -and $_.IPAddress -notlike '169.254.*' -and $_.InterfaceAlias -notlike '*Loopback*' } | ForEach-Object { Write-Output ('  -> http://' + $_.IPAddress + ':8000   (' + $_.InterfaceAlias + ')') }"
echo.
echo 按 Ctrl+C 或关闭本窗口即可停止局域网开放（日常单机请使用 PRTS-SillyTavern 图标）。
echo ============================================================
echo.

"%NODE_EXE%" server.js --listen=true --whitelist=false --browserLaunchEnabled=false
pause
