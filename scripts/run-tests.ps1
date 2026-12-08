param(
    [string]$Python = ""
)
$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot

if (-not $Python) {
    $cands = @(
        (Join-Path $env:USERPROFILE ".dsh\bili-humanism\media-runtime\venv\Scripts\python.exe"),
        (Join-Path $env:USERPROFILE ".dsh\wechat-bridge-runtime\python\python.exe"),
        "python"
    )
    foreach ($c in $cands) {
        if ($c -eq "python" -or (Test-Path $c)) { $Python = $c; break }
    }
}

$node = if (Test-Path "C:\Program Files\nodejs\node.exe") { "C:\Program Files\nodejs\node.exe" } else { "node" }

Write-Host "=== 1. Syntax checks ===" -ForegroundColor Cyan
& $Python -m py_compile "$root\bridge\wechat_bridge.py" "$root\bridge\wx_batch.py" "$root\bridge\wx_media.py" "$root\bridge\wx_ops.py" "$root\bridge\wx_window.py" "$root\bridge\wx_vision.py" "$root\bridge\wx_doc.py"
& $node --check "$root\lib\host_logic.js"
& $node --check "$root\lib\host_llm.js"
& $node --check "$root\lib\host_ops.js"
& $node --check "$root\lib\vision.js"
& $node --check "$root\lib\host.js"
& $node --check "$root\lib\client.js"

Write-Host "=== 2. Python: test_wx_batch.py ===" -ForegroundColor Cyan
& $Python "$root\tests\test_wx_batch.py" | Select-Object -Last 4
if ($LASTEXITCODE -ne 0) { throw "test_wx_batch.py failed" }

Write-Host "=== 3. Python: test_wx_media_ops.py ===" -ForegroundColor Cyan
& $Python "$root\tests\test_wx_media_ops.py" | Select-Object -Last 4
if ($LASTEXITCODE -ne 0) { throw "test_wx_media_ops.py failed" }

Write-Host "=== 3b. Python: test_wx_doc.py ===" -ForegroundColor Cyan
& $Python "$root\tests\test_wx_doc.py" | Select-Object -Last 6
if ($LASTEXITCODE -ne 0) { throw "test_wx_doc.py failed" }

Write-Host "=== 3c. Python: test_wx_vision.py ===" -ForegroundColor Cyan
& $Python "$root\tests\test_wx_vision.py" | Select-Object -Last 6
if ($LASTEXITCODE -ne 0) { throw "test_wx_vision.py failed" }

Write-Host "=== 4. Node: test_host_logic.mjs ===" -ForegroundColor Cyan
& $node --test "$root\tests\test_host_logic.mjs" | Select-Object -Last 8
if ($LASTEXITCODE -ne 0) { throw "test_host_logic.mjs failed" }

Write-Host "=== 5. Node: test_vision.mjs & test_bili_qr.mjs ===" -ForegroundColor Cyan
& $node --test "$root\tests\test_vision.mjs" "$root\tests\test_bili_qr.mjs" | Select-Object -Last 8
if ($LASTEXITCODE -ne 0) { throw "test_vision/test_bili_qr failed" }

Write-Host "=== ALL TESTS PASSED ===" -ForegroundColor Green
