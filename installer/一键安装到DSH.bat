@echo off
chcp 65001 >nul
setlocal
echo ============================================================
echo   dsh-wechat-bridge 增强版 - 一键安装到 DeepSeek Harness
echo ============================================================
echo.

powershell -NoProfile -ExecutionPolicy Bypass -Command ^
  "$ErrorActionPreference = 'Stop';" ^
  "$scriptDir = Split-Path -Parent '%~f0';" ^
  "$rootDir = Split-Path -Parent $scriptDir;" ^
  "$dshDesktop = Join-Path $env:USERPROFILE '.dsh\profiles\desktop';" ^
  "if (-not (Test-Path (Join-Path $dshDesktop 'package.json'))) { Write-Host '[错误] 未找到 DSH 桌面端目录：' $dshDesktop -ForegroundColor Red; exit 1 };" ^
  "$running = Get-Process -Name 'DeepSeek Harness' -ErrorAction SilentlyContinue;" ^
  "if ($running) { Write-Host '[提示] 检测到 DeepSeek Harness 正在运行，请先完全关闭后再运行本脚本！' -ForegroundColor Yellow; exit 2 };" ^
  "$tgz = Get-ChildItem -Path $scriptDir,$rootDir,(Join-Path $rootDir 'dist') -Filter 'dsh-wechat-bridge-*.tgz' -ErrorAction SilentlyContinue | Sort-Object LastWriteTime -Descending | Select-Object -First 1;" ^
  "if (-not $tgz) { Write-Host '[错误] 未找到 dsh-wechat-bridge-*.tgz 安装包，请确认压缩包已完整解压。' -ForegroundColor Red; exit 3 };" ^
  "$stamp = Get-Date -Format 'yyyyMMdd-HHmmss';" ^
  "$bakDir = Join-Path $dshDesktop ('.backup-wxbridge-install\' + $stamp);" ^
  "New-Item -ItemType Directory -Path $bakDir -Force | Out-Null;" ^
  "foreach ($f in @('package.json','pnpm-lock.yaml','cordis.patch.yml')) { $p = Join-Path $dshDesktop $f; if (Test-Path $p) { Copy-Item -LiteralPath $p -Destination (Join-Path $bakDir $f) } };" ^
  "$oldPatch = Join-Path $dshDesktop 'patches\dsh-wechat-bridge@1.4.0.patch';" ^
  "if (Test-Path $oldPatch) { Copy-Item -LiteralPath $oldPatch -Destination (Join-Path $bakDir 'dsh-wechat-bridge@1.4.0.patch') };" ^
  "Write-Host ('[1/3] 已自动备份原配置至：' + $bakDir) -ForegroundColor Cyan;" ^
  "$localTgzDir = Join-Path $dshDesktop 'local-packages';" ^
  "New-Item -ItemType Directory -Path $localTgzDir -Force | Out-Null;" ^
  "$destTgz = Join-Path $localTgzDir $tgz.Name;" ^
  "Copy-Item -LiteralPath $tgz.FullName -Destination $destTgz -Force;" ^
  "Write-Host ('[2/3] 正在安装插件包：' + $tgz.Name) -ForegroundColor Cyan;" ^
  "$pnpmCmd = Get-Command pnpm -ErrorAction SilentlyContinue;" ^
  "if (-not $pnpmCmd) { $cand = Get-ChildItem (Join-Path $env:LOCALAPPDATA 'Programs\DeepSeek Harness') -Recurse -Filter 'pnpm.cjs' -ErrorAction SilentlyContinue | Select-Object -First 1; if ($cand) { $pnpmCjs = $cand.FullName } };" ^
  "Push-Location $dshDesktop;" ^
  "try {" ^
  "  if ($pnpmCmd) { & pnpm add ('file:./local-packages/' + $tgz.Name) }" ^
  "  elseif ($pnpmCjs -and (Get-Command node -ErrorAction SilentlyContinue)) { & node $pnpmCjs add ('file:./local-packages/' + $tgz.Name) }" ^
  "  elseif (Get-Command npm -ErrorAction SilentlyContinue) { & npm install ('file:./local-packages/' + $tgz.Name) --no-audit --no-fund }" ^
  "  else { throw '未找到 pnpm 或 npm，请先安装 Node.js（https://nodejs.org）后再运行本脚本。' }" ^
  "  if ($LASTEXITCODE -ne 0) { throw ('包管理器退出码：' + $LASTEXITCODE) }" ^
  "} finally { Pop-Location };" ^
  "$check1 = Join-Path $dshDesktop 'node_modules\dsh-wechat-bridge\lib\host_logic.js';" ^
  "$check2 = Join-Path $dshDesktop 'node_modules\dsh-wechat-bridge\bridge\wx_window.py';" ^
  "if ((Test-Path $check1) -and (Test-Path $check2)) { Write-Host '[3/3] 安装校验通过！请重新启动 DeepSeek Harness，并在微信桥设置页检查配置。' -ForegroundColor Green } else { throw '安装后未检测到核心文件，请检查上方日志。' }"

echo.
pause
