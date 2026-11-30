@echo off
chcp 65001 >nul
setlocal
echo ============================================================
echo   dsh-wechat-bridge 增强版 - 一键还原到安装前备份
echo ============================================================
echo.

powershell -NoProfile -ExecutionPolicy Bypass -Command ^
  "$ErrorActionPreference = 'Stop';" ^
  "$dshDesktop = Join-Path $env:USERPROFILE '.dsh\profiles\desktop';" ^
  "$running = Get-Process -Name 'DeepSeek Harness' -ErrorAction SilentlyContinue;" ^
  "if ($running) { Write-Host '[提示] 请先关闭 DeepSeek Harness 后再执行还原！' -ForegroundColor Yellow; exit 2 };" ^
  "$bakRoot = Join-Path $dshDesktop '.backup-wxbridge-install';" ^
  "if (-not (Test-Path $bakRoot)) { Write-Host '[提示] 未找到安装备份目录：' $bakRoot -ForegroundColor Yellow; exit 1 };" ^
  "$latest = Get-ChildItem -Path $bakRoot -Directory | Sort-Object Name -Descending | Select-Object -First 1;" ^
  "if (-not $latest) { Write-Host '[提示] 备份目录为空。' -ForegroundColor Yellow; exit 1 };" ^
  "Write-Host ('正在从备份恢复：' + $latest.FullName) -ForegroundColor Cyan;" ^
  "foreach ($f in @('package.json','pnpm-lock.yaml','cordis.patch.yml')) { $s = Join-Path $latest.FullName $f; if (Test-Path $s) { Copy-Item -LiteralPath $s -Destination (Join-Path $dshDesktop $f) -Force } };" ^
  "$sp = Join-Path $latest.FullName 'dsh-wechat-bridge@1.4.0.patch';" ^
  "if (Test-Path $sp) { New-Item -ItemType Directory -Path (Join-Path $dshDesktop 'patches') -Force | Out-Null; Copy-Item -LiteralPath $sp -Destination (Join-Path $dshDesktop 'patches\dsh-wechat-bridge@1.4.0.patch') -Force };" ^
  "if (Get-Command pnpm -ErrorAction SilentlyContinue) { Push-Location $dshDesktop; try { & pnpm install } finally { Pop-Location } };" ^
  "Write-Host '[完成] 已恢复至安装前状态，请重新启动 DeepSeek Harness。' -ForegroundColor Green;"

echo.
pause
