param(
    [string]$Python = ""
)
$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot

# 测试隔离：UTF-8 子进程输出 + 独立临时 DSH_HOME（绝不读写真实 ~\.dsh 私人 profile）。
$env:PYTHONUTF8 = "1"
$env:PYTHONIOENCODING = "utf-8"
$testHome = Join-Path $env:TEMP ("wxbridge-test-home-" + $PID + "-" + [guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Force -Path $testHome | Out-Null
$env:DSH_HOME = $testHome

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
$pyFiles = Get-ChildItem -Path "$root\bridge" -Recurse -Filter "*.py" -File | Where-Object {
    $_.FullName -notmatch '[\\/]__pycache__[\\/]'
} | Sort-Object FullName
if ($pyFiles.Count -gt 0) {
    & $Python -m py_compile @($pyFiles.FullName)
    if ($LASTEXITCODE -ne 0) { throw "py_compile failed" }
}
$jsFiles = Get-ChildItem -Path "$root\lib" -Recurse -Include "*.js","*.mjs" -File | Where-Object {
    $_.FullName -notmatch '[\\/]client_src[\\/]'
} | Sort-Object FullName
foreach ($jf in $jsFiles) {
    & $node --check $jf.FullName
    if ($LASTEXITCODE -ne 0) { throw "node --check failed: $($jf.FullName)" }
}
$buildClientScript = Join-Path $root "scripts\build-client.mjs"
if (Test-Path -LiteralPath $buildClientScript -PathType Leaf) {
    & $node $buildClientScript --check
    if ($LASTEXITCODE -ne 0) { throw "build-client.mjs --check failed" }
}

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

Write-Host "=== 3c2. Python: test_wx_wxgf.py ===" -ForegroundColor Cyan
& $Python "$root\tests\test_wx_wxgf.py" | Select-Object -Last 6
if ($LASTEXITCODE -ne 0) { throw "test_wx_wxgf.py failed" }

Write-Host "=== 3d. Python: test_wx_agy_usage.py ===" -ForegroundColor Cyan
& $Python "$root\tests\test_wx_agy_usage.py" | Select-Object -Last 6
if ($LASTEXITCODE -ne 0) { throw "test_wx_agy_usage.py failed" }

Write-Host "=== 3d2. Python: test_emoji_appmsg_type8.py ===" -ForegroundColor Cyan
& $Python "$root\tests\test_emoji_appmsg_type8.py" | Select-Object -Last 4
if ($LASTEXITCODE -ne 0) { throw "test_emoji_appmsg_type8.py failed" }

Write-Host "=== 3d3. Python: logging & trace tests ===" -ForegroundColor Cyan
& $Python "$root\tests\test_wx_logger.py" | Select-Object -Last 6
if ($LASTEXITCODE -ne 0) { throw "test_wx_logger.py failed" }
& $Python "$root\tests\test_trace_and_media_logging.py" | Select-Object -Last 6
if ($LASTEXITCODE -ne 0) { throw "test_trace_and_media_logging.py failed" }

Write-Host "=== 3e. Python: arch guard tests ===" -ForegroundColor Cyan
& $Python "$root\tests\test_arch_wx_win.py" | Select-Object -Last 6
if ($LASTEXITCODE -ne 0) { throw "test_arch_wx_win.py failed" }
& $Python "$root\tests\test_arch_wechat_bridge.py" | Select-Object -Last 6
if ($LASTEXITCODE -ne 0) { throw "test_arch_wechat_bridge.py failed" }

Write-Host "=== 3f. Python: audit 2026-12-18 regression tests ===" -ForegroundColor Cyan
& $Python "$root\tests\test_audit_20261218.py" | Select-Object -Last 12
if ($LASTEXITCODE -ne 0) { throw "test_audit_20261218.py failed" }

Write-Host "=== 3g. Python: deep audit regression tests ===" -ForegroundColor Cyan
& $Python "$root\tests\test_deep_audit_py_outbox.py" | Select-Object -Last 8
if ($LASTEXITCODE -ne 0) { throw "test_deep_audit_py_outbox.py failed" }
& $Python "$root\tests\test_deep_audit_py_inbound.py" | Select-Object -Last 8
if ($LASTEXITCODE -ne 0) { throw "test_deep_audit_py_inbound.py failed" }
& $Python "$root\tests\test_deep_audit_r45_py_doc_batch.py" | Select-Object -Last 8
if ($LASTEXITCODE -ne 0) { throw "test_deep_audit_r45_py_doc_batch.py failed" }
& $Python "$root\tests\test_deep_audit_r45_py_win.py" | Select-Object -Last 8
if ($LASTEXITCODE -ne 0) { throw "test_deep_audit_r45_py_win.py failed" }

Write-Host "=== 3h. Python: park & typing guard 2026-12-19 regression tests ===" -ForegroundColor Cyan
& $Python "$root\tests\test_park_typing_guard_20261219.py" | Select-Object -Last 12
if ($LASTEXITCODE -ne 0) { throw "test_park_typing_guard_20261219.py failed" }

Write-Host "=== 4. Node: test_host_logic.mjs ===" -ForegroundColor Cyan
& $node --test "$root\tests\test_host_logic.mjs" | Select-Object -Last 8
if ($LASTEXITCODE -ne 0) { throw "test_host_logic.mjs failed" }

Write-Host "=== 5. Node: test_vision.mjs & test_bili_qr.mjs ===" -ForegroundColor Cyan
& $node --test "$root\tests\test_vision.mjs" "$root\tests\test_bili_qr.mjs" | Select-Object -Last 8
if ($LASTEXITCODE -ne 0) { throw "test_vision/test_bili_qr failed" }

Write-Host "=== 5b. Node: test_agy_acp.mjs & test_agy_host_wiring.mjs ===" -ForegroundColor Cyan
& $node --test "$root\tests\test_agy_acp.mjs" "$root\tests\test_agy_host_wiring.mjs" | Select-Object -Last 8
if ($LASTEXITCODE -ne 0) { throw "test_agy_acp/test_agy_host_wiring failed" }

Write-Host "=== 5c. Node: test_draw_web.mjs & test_token_opt_20261201.mjs ===" -ForegroundColor Cyan
& $node --test "$root\tests\test_draw_web.mjs" "$root\tests\test_token_opt_20261201.mjs" | Select-Object -Last 8
if ($LASTEXITCODE -ne 0) { throw "test_draw_web/test_token_opt_20261201 failed" }

Write-Host "=== 5d. Node: arch guard tests ===" -ForegroundColor Cyan
& $node --test "$root\tests\test_arch_host_logic.mjs" "$root\tests\test_arch_client_build.mjs" "$root\tests\test_arch_host.mjs" | Select-Object -Last 8
if ($LASTEXITCODE -ne 0) { throw "Node arch guard tests failed" }

Write-Host "=== 5e. Node: logging & diagnostics tests ===" -ForegroundColor Cyan
& $node --test "$root\tests\test_host_logger.mjs" "$root\tests\test_trace_propagation.mjs" "$root\tests\test_logs_api_diagnostics.mjs" | Select-Object -Last 8
if ($LASTEXITCODE -ne 0) { throw "Node logging/diagnostics tests failed" }

Write-Host "=== 5f. Node: meme workbench tests ===" -ForegroundColor Cyan
& $node --test "$root\tests\test_meme_workbench_logic.mjs" "$root\tests\test_meme_workbench_migration.mjs" "$root\tests\test_meme_workbench_draw_isolation.mjs" "$root\tests\test_meme_workbench_routes.mjs" | Select-Object -Last 8
if ($LASTEXITCODE -ne 0) { throw "Node meme workbench tests failed" }

Write-Host "=== 5g. Node: audit 2026-12-18 regression tests ===" -ForegroundColor Cyan
& $node --test "$root\tests\test_audit_20261218.mjs" "$root\tests\test_audit_20261218_workbench.mjs" | Select-Object -Last 10
if ($LASTEXITCODE -ne 0) { throw "Node audit 2026-12-18 regression tests failed" }

Write-Host "=== 5h. Node: bridge longevity 2026-12-18 regression tests ===" -ForegroundColor Cyan
& $node --test "$root\tests\test_bridge_longevity_20261218.mjs" | Select-Object -Last 10
if ($LASTEXITCODE -ne 0) { throw "Node bridge longevity 2026-12-18 regression tests failed" }

Write-Host "=== 5i. Node: deep audit regression tests ===" -ForegroundColor Cyan
& $node --test "$root\tests\test_deep_audit_w1a.mjs" "$root\tests\test_deep_audit_w2a.mjs" "$root\tests\test_deep_audit_w2b.mjs" "$root\tests\test_deep_audit_w3a.mjs" "$root\tests\test_deep_audit_w3b.mjs" "$root\tests\test_deep_audit_r45_node_core.mjs" "$root\tests\test_deep_audit_r45_fe_state.mjs" "$root\tests\test_deep_audit_r45_fe_wb.mjs" | Select-Object -Last 10
if ($LASTEXITCODE -ne 0) { throw "Node deep audit regression tests failed" }

Write-Host "=== 5j. Node: meme dedup hardening tests ===" -ForegroundColor Cyan
& $node --test "$root\tests\test_meme_dedup_hardening.mjs" | Select-Object -Last 10
if ($LASTEXITCODE -ne 0) { throw "test_meme_dedup_hardening.mjs failed" }

Write-Host "=== 5k. Node: web console & slim client tests ===" -ForegroundColor Cyan
& $node --test "$root\tests\test_web_console_and_slim_client.mjs" | Select-Object -Last 10
if ($LASTEXITCODE -ne 0) { throw "test_web_console_and_slim_client.mjs failed" }

Write-Host "=== 5l. Node: rotate model isolation 2026-12-19 tests ===" -ForegroundColor Cyan
& $node --test "$root\tests\test_rotate_model_isolation_20261219.mjs" | Select-Object -Last 10
if ($LASTEXITCODE -ne 0) { throw "test_rotate_model_isolation_20261219.mjs failed" }

Write-Host "=== 5m. Node: bili native 2026-12-20 tests ===" -ForegroundColor Cyan
& $node --test "$root\tests\test_bili_native_20261220.mjs" | Select-Object -Last 12
if ($LASTEXITCODE -ne 0) { throw "test_bili_native_20261220.mjs failed" }

Write-Host "=== ALL TESTS PASSED ===" -ForegroundColor Green

$gitDir = Join-Path $root ".git"
if (Test-Path -LiteralPath $gitDir) {
    $pyTestCount = @(Get-ChildItem -Path "$root\tests" -Filter "*.py" -File -ErrorAction SilentlyContinue).Count
    $mjsTestCount = @(Get-ChildItem -Path "$root\tests" -Filter "*.mjs" -File -ErrorAction SilentlyContinue).Count
    $testStamp = Get-Date -Format "yyyy-MM-dd HH:mm:ss"
    $headShort = ""
    try { $headShort = (git -C $root rev-parse --short HEAD 2>$null).Trim() } catch {}
    $statusLine = "PASS | $testStamp | HEAD=$headShort | Python=$pyTestCount suites, Node=$mjsTestCount suites | ALL TESTS PASSED"
    [System.IO.File]::WriteAllText((Join-Path $gitDir "last-test-status.txt"), "$statusLine`n", (New-Object System.Text.UTF8Encoding($false)))

    $postTestHook = Join-Path $gitDir "hooks\post-test.ps1"
    if (($env:WXBRIDGE_SKIP_POST_TEST -ne "1") -and (Test-Path -LiteralPath $postTestHook -PathType Leaf)) {
        try {
            & $postTestHook
        } catch {
            Write-Warning "post-test hook failed: $_"
        }
    }
}
