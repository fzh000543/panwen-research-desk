@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo 正在启动盘问研究台（关闭此窗口即停止服务）...
start "" cmd /c "timeout /t 2 >nul & start http://localhost:8787"
node server.mjs
pause
