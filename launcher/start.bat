@echo off
chcp 65001 >nul
cd /d "%~dp0.."
echo 正在启动 Z music 桌面端…
node server.js --open
if errorlevel 1 (
  echo.
  echo 启动失败：请确认已安装 Node.js 18 或更高版本。
  pause
)
