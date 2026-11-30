@echo off
chcp 65001 >nul
setlocal
echo ============================================================
echo   dsh-wechat-bridge 增强版 - 环境自检工具
echo ============================================================
echo.

powershell -NoProfile -ExecutionPolicy Bypass -Command ^
  "$dshDesktop = Join-Path $env:USERPROFILE '.dsh\profiles\desktop';" ^
  "$ok = '[OK]'; $warn = '[提醒]'; $err = '[缺失]';" ^
  "if (Test-Path (Join-Path $dshDesktop 'package.json')) { Write-Host \"$ok DSH 桌面端配置目录存在: $dshDesktop\" -ForegroundColor Green } else { Write-Host \"$err 未找到 DSH 桌面端目录: $dshDesktop（请先运行一次 DeepSeek Harness）\" -ForegroundColor Red };" ^
  "$wx4 = Get-Process -Name 'Weixin' -ErrorAction SilentlyContinue;" ^
  "$wx3 = Get-Process -Name 'WeChat' -ErrorAction SilentlyContinue;" ^
  "if ($wx4) { Write-Host \"$ok 检测到微信 4.x（Weixin.exe），完整支持独立子窗直发\" -ForegroundColor Green } elseif ($wx3) { Write-Host \"$warn 检测到旧版微信 3.x（WeChat.exe），不支持 4.x 独立子窗直发，将走主窗口回退\" -ForegroundColor Yellow } else { Write-Host \"$warn 当前未检测到运行中的微信进程（请先登录电脑版微信 4.x）\" -ForegroundColor Yellow };" ^
  "Add-Type -AssemblyName System.Windows.Forms;" ^
  "$screens = [System.Windows.Forms.Screen]::AllScreens.Count;" ^
  "if ($screens -ge 2) { Write-Host \"$ok 检测到 $screens 块显示器：推荐把常聊子窗拖到副屏，并开启「副屏常驻」\" -ForegroundColor Green } else { Write-Host \"$warn 检测到 1 块显示器（单屏）：建议保持「优先独立子窗 + 活跃避让」开启，不要填负坐标固定窗口\" -ForegroundColor Yellow };" ^
  "$node = Get-Command node -ErrorAction SilentlyContinue;" ^
  "if ($node) { Write-Host \"$ok Node.js: $(& node -v)\" -ForegroundColor Green } else { Write-Host \"$warn 未在 PATH 中找到 node（若使用 DSH 内置运行时可忽略）\" -ForegroundColor Yellow };" ^
  "$pnpm = Get-Command pnpm -ErrorAction SilentlyContinue;" ^
  "if ($pnpm) { Write-Host \"$ok pnpm: $(& pnpm -v)\" -ForegroundColor Green } else { Write-Host \"$warn 未在 PATH 中找到 pnpm（安装脚本会自动探测 DSH 内置工具）\" -ForegroundColor Yellow };" ^
  "$ff = Get-Command ffmpeg -ErrorAction SilentlyContinue;" ^
  "if ($ff) { Write-Host \"$ok ffmpeg 已就绪：支持普通微信小视频抽帧拼图\" -ForegroundColor Green } else { Write-Host \"$warn 未检测到 ffmpeg（可选）：普通小视频将自动降级为看封面缩略图\" -ForegroundColor Yellow };" ^
  "$dshProc = Get-Process -Name 'DeepSeek Harness' -ErrorAction SilentlyContinue;" ^
  "if ($dshProc) { Write-Host \"$warn 检测到 DeepSeek Harness 正在运行：执行安装前请先关闭它\" -ForegroundColor Yellow } else { Write-Host \"$ok DeepSeek Harness 当前未运行，可以随时安装\" -ForegroundColor Green };"

echo.
pause
