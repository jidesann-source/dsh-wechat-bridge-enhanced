$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$dist = Join-Path $root "dist"

Write-Host "=== Step 1: Run full test suite ===" -ForegroundColor Cyan
& "$PSScriptRoot\run-tests.ps1"

Write-Host "=== Step 2: Privacy & secret leak audit ===" -ForegroundColor Cyan
$py = if (Test-Path (Join-Path $env:USERPROFILE ".dsh\bili-humanism\media-runtime\venv\Scripts\python.exe")) {
    Join-Path $env:USERPROFILE ".dsh\bili-humanism\media-runtime\venv\Scripts\python.exe"
} else { "python" }

$auditCode = @'
import os, re, sys
root = sys.argv[1]
# 通用隐私与密钥模式：拦截硬编码本地用户路径（除 demo 外）、真实 API Key、真实长 wxid、Cookie 等
pat_user_path = re.compile(r"[A-Za-z]:[/\\]Users[/\\](?!demo\b)[A-Za-z0-9._-]+[/\\]", re.I)
pat_secret = re.compile(r"sk-[A-Za-z0-9]{16,}|SESSDATA=[A-Za-z0-9%]{10,}|wxid_[0-9a-z]{12,}", re.I)
leaks = []
for dirpath, dirnames, files in os.walk(root):
    dirnames[:] = [d for d in dirnames if d not in (".git", "dist", "node_modules", "__pycache__")]
    for fn in sorted(files):
        p = os.path.join(dirpath, fn)
        txt = open(p, "r", encoding="utf-8", errors="ignore").read()
        for i, l in enumerate(txt.splitlines(), 1):
            if pat_user_path.search(l) or pat_secret.search(l):
                leaks.append(f"{os.path.relpath(p, root)}:{i}: {l.strip()[:120]}")
if leaks:
    print("PRIVACY AUDIT FAILED:")
    for x in leaks:
        print(" ", x)
    sys.exit(2)
print("PRIVACY AUDIT PASSED (0 leaks)")
'@
$auditCode | & $py -X utf8 - $root
if ($LASTEXITCODE -ne 0) { throw "Privacy audit failed!" }

Write-Host "=== Step 3: Clean __pycache__ & npm pack (.tgz) ===" -ForegroundColor Cyan
Get-ChildItem -Path $root -Recurse -Directory -Filter "__pycache__" -ErrorAction SilentlyContinue | Remove-Item -Recurse -Force -ErrorAction SilentlyContinue
if (Test-Path $dist) { Remove-Item -LiteralPath $dist -Recurse -Force }
New-Item -ItemType Directory -Path $dist -Force | Out-Null

$pkg = Get-Content (Join-Path $root "package.json") -Raw -Encoding UTF8 | ConvertFrom-Json
$ver = $pkg.version

Push-Location $root
try {
    $npmCmd = if (Test-Path "C:\Program Files\nodejs\npm.cmd") { "C:\Program Files\nodejs\npm.cmd" } else { "npm" }
    cmd /c "`"$npmCmd`" pack --pack-destination `"$dist`""
    if ($LASTEXITCODE -ne 0) { throw "npm pack failed" }
} finally {
    Pop-Location
}

$tgz = Get-ChildItem -Path $dist -Filter "*.tgz" | Select-Object -First 1
if (-not $tgz) { throw "No .tgz produced" }

Write-Host "=== Step 4: Build offline bundle (.zip) ===" -ForegroundColor Cyan
$stage = Join-Path $dist "bundle-stage"
New-Item -ItemType Directory -Path "$stage\installer" -Force | Out-Null
Copy-Item -LiteralPath $tgz.FullName -Destination (Join-Path $stage $tgz.Name)
Copy-Item -LiteralPath "$root\README.md" -Destination "$stage\README.md"
Copy-Item -LiteralPath "$root\LICENSE" -Destination "$stage\LICENSE"
Copy-Item -LiteralPath "$root\installer\*" -Destination "$stage\installer\"

$zipPath = Join-Path $dist ("dsh-wechat-bridge-整合包-v" + $ver + ".zip")
Compress-Archive -Path "$stage\*" -DestinationPath $zipPath -Force
Remove-Item -LiteralPath $stage -Recurse -Force

Write-Host "=== BUILD COMPLETE ===" -ForegroundColor Green
Get-ChildItem -Path $dist | Select-Object Name, Length | Format-Table -AutoSize
