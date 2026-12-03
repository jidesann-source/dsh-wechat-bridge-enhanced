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

Write-Host "=== Step 3: Clean test artifacts & npm pack (.tgz) ===" -ForegroundColor Cyan
# Remove test leftovers before packing: bridge.log may contain local paths, and __pycache__ / *.pyc must not ship.
Get-ChildItem -Path $root -Recurse -Directory -Filter "__pycache__" -ErrorAction SilentlyContinue | Remove-Item -Recurse -Force -ErrorAction SilentlyContinue
Get-ChildItem -Path $root -Recurse -File -Filter "*.pyc" -ErrorAction SilentlyContinue | Remove-Item -Force -ErrorAction SilentlyContinue
$bridgeLog = Join-Path $root "bridge\bridge.log"
if (Test-Path -LiteralPath $bridgeLog) {
    Remove-Item -LiteralPath $bridgeLog -Force -ErrorAction SilentlyContinue
}
if (Test-Path -LiteralPath $bridgeLog) {
    throw "无法清理 bridge/bridge.log，拒绝把它打进发行包：$bridgeLog"
}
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

# Hard assert the .tgz contains no bridge.log / __pycache__ / *.pyc.
$packEntries = @(& tar -tf $tgz.FullName 2>$null)
if ($LASTEXITCODE -ne 0) { throw "无法读取 .tgz 文件列表：$($tgz.FullName)" }
$badPack = @($packEntries | Where-Object {
    $_ -match '(^|/)bridge\.log$' -or $_ -match '(^|/)__pycache__(/|$)' -or $_ -match '\.pyc$'
})
if ($badPack.Count) {
    throw ("npm pack 把测试日志 / 字节码缓存打进了发行包：`n" + ($badPack -join "`n"))
}

Write-Host "=== Step 4: Build offline bundle (.zip) ===" -ForegroundColor Cyan
$stage = Join-Path $dist "bundle-stage"
$installerSrc = Join-Path $root "installer"
$installerDest = Join-Path $stage "installer"
if (-not (Test-Path -LiteralPath $installerSrc -PathType Container)) {
    throw "installer 目录不存在：$installerSrc"
}
$installerFiles = @(Get-ChildItem -LiteralPath $installerSrc -Recurse -File)
if (-not $installerFiles.Count) {
    throw "installer 目录里没有可打包的脚本：$installerSrc"
}

New-Item -ItemType Directory -Path $installerDest -Force | Out-Null
Copy-Item -LiteralPath $tgz.FullName -Destination (Join-Path $stage $tgz.Name)
Copy-Item -LiteralPath "$root\README.md" -Destination "$stage\README.md"
Copy-Item -LiteralPath "$root\LICENSE" -Destination "$stage\LICENSE"
# 新人上手材料：人设模板 + 使用指南一并放进离线包，保持根目录 / docs 结构。
$agentsTemplate = Join-Path $root "AGENTS.template.md"
if (-not (Test-Path -LiteralPath $agentsTemplate -PathType Leaf)) {
    throw "AGENTS.template.md 不存在：$agentsTemplate"
}
Copy-Item -LiteralPath $agentsTemplate -Destination (Join-Path $stage "AGENTS.template.md") -Force
$docsSrc = Join-Path $root "docs"
if (Test-Path -LiteralPath $docsSrc -PathType Container) {
    $docsDest = Join-Path $stage "docs"
    New-Item -ItemType Directory -Path $docsDest -Force | Out-Null
    Copy-Item -LiteralPath (Join-Path $docsSrc "*") -Destination $docsDest -Recurse -Force
}
# Copy each file by relative path; -LiteralPath would not expand * and silently skip installer scripts.
foreach ($f in $installerFiles) {
    $rel = $f.FullName.Substring($installerSrc.Length).TrimStart('\', '/')
    $dest = Join-Path $installerDest $rel
    $destDir = Split-Path -Parent $dest
    if (-not (Test-Path -LiteralPath $destDir -PathType Container)) {
        New-Item -ItemType Directory -Path $destDir -Force | Out-Null
    }
    Copy-Item -LiteralPath $f.FullName -Destination $dest -Force
}
$missingStage = @()
foreach ($f in $installerFiles) {
    $rel = $f.FullName.Substring($installerSrc.Length).TrimStart('\', '/')
    if (-not (Test-Path -LiteralPath (Join-Path $installerDest $rel) -PathType Leaf)) {
        $missingStage += $rel
    }
}
if ($missingStage.Count) {
    throw ("installer 脚本没有完整拷进 staging：`n" + ($missingStage -join "`n"))
}

$zipPath = Join-Path $dist ("dsh-wechat-bridge-整合包-v" + $ver + ".zip")
Compress-Archive -Path "$stage\*" -DestinationPath $zipPath -Force

# Assert the zip itself contains every installer script, not just the staging folder.
Add-Type -AssemblyName System.IO.Compression.FileSystem
$zipEntries = @()
$zip = [System.IO.Compression.ZipFile]::OpenRead($zipPath)
try {
    $zipEntries = @($zip.Entries | ForEach-Object { $_.FullName.Replace('\', '/') })
} finally {
    $zip.Dispose()
}
$missingZip = @()
foreach ($f in $installerFiles) {
    $rel = $f.FullName.Substring($installerSrc.Length).TrimStart('\', '/').Replace('\', '/')
    if ($zipEntries -notcontains "installer/$rel") {
        $missingZip += $rel
    }
}
if ($missingZip.Count) {
    throw ("zip 内缺少 installer 脚本：`n" + ($missingZip -join "`n"))
}
Remove-Item -LiteralPath $stage -Recurse -Force

Write-Host "=== BUILD COMPLETE ===" -ForegroundColor Green
Get-ChildItem -Path $dist | Select-Object Name, Length | Format-Table -AutoSize
