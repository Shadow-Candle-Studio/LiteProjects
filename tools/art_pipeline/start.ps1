# CoinDuel pipeline — start service + PERMANENT tunnel
#
# Uses your ngrok reserved/static domain, so the public URL never changes.
# Once you have pasted that URL into n8n's Config.pipelineUrl, you never have
# to touch it again - no matter how many times you restart.
#
#   .\tools\art_pipeline\start.ps1
#
# Stop it: close the two windows, or run .\tools\art_pipeline\stop.ps1

$ErrorActionPreference = "Stop"
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$root = Split-Path -Parent (Split-Path -Parent $here)

# Must match Config.pipelineToken in the n8n workflow.
$token = "m8Hu0AGdSDAdGxKuaxdemLE5ku_IaG4IwnR7K2yo92U"
$port  = 8787

# Static ngrok domain for this account. This does NOT change between runs.
$domain = "easeful-choosy-daintily.ngrok-free.dev"
$ngrok  = Join-Path $env:LOCALAPPDATA "ngrok-bin\ngrok.exe"

Write-Host ""
Write-Host "  CoinDuel art pipeline" -ForegroundColor Cyan
Write-Host "  ---------------------" -ForegroundColor DarkGray
Write-Host ""

# --- sanity: python + deps ------------------------------------------------
try {
    $v = & python -c "import PIL, numpy; print('ok')" 2>&1
    if ($v -notmatch "ok") { throw "deps missing" }
} catch {
    Write-Host "  Pillow/numpy not installed. Run first:" -ForegroundColor Yellow
    Write-Host "    python -m pip install -r tools/art_pipeline/requirements.txt"
    exit 1
}

# --- sanity: ngrok present and authed -------------------------------------
if (-not (Test-Path $ngrok)) {
    Write-Host "  ngrok not found at $ngrok" -ForegroundColor Yellow
    Write-Host "  Reinstall it, or tell me and I will re-download."
    exit 1
}

# --- free the port if something is already listening ----------------------
$busy = Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue
if ($busy) {
    Write-Host "  Port $port is in use - stopping the old process." -ForegroundColor Yellow
    $busy | ForEach-Object { Stop-Process -Id $_.OwningProcess -Force -ErrorAction SilentlyContinue }
    Start-Sleep -Seconds 2
}

# --- 1. the service -------------------------------------------------------
Write-Host "  [1/2] Starting the pipeline service on port $port..." -ForegroundColor Green
Start-Process -FilePath "python" `
    -ArgumentList "`"$root\tools\art_pipeline\serve.py`"", "--port", $port, "--token", $token `
    -WorkingDirectory $root `
    -WindowStyle Minimized

$up = $false
for ($i = 0; $i -lt 20; $i++) {
    Start-Sleep -Milliseconds 700
    try {
        $r = Invoke-WebRequest "http://127.0.0.1:$port/health" -TimeoutSec 2 -UseBasicParsing
        if ($r.StatusCode -eq 200) { $up = $true; break }
    } catch { }
}
if (-not $up) {
    Write-Host "  Service did not come up. Run it by hand to see the error:" -ForegroundColor Red
    Write-Host "    python tools/art_pipeline/serve.py --port $port --token `"$token`""
    exit 1
}
Write-Host "        service is healthy" -ForegroundColor DarkGray

# --- 2. the permanent tunnel ---------------------------------------------
Write-Host "  [2/2] Starting the permanent tunnel ($domain)..." -ForegroundColor Green

$log = Join-Path $env:TEMP "coinduel_ngrok.log"
$err = "$log.err"
Remove-Item $log, $err -Force -ErrorAction SilentlyContinue

$tunnel = Start-Process -FilePath $ngrok `
    -ArgumentList "http", $port, "--url", $domain, "--log", "stdout", "--log-format", "json" `
    -WorkingDirectory $root `
    -WindowStyle Minimized -PassThru `
    -RedirectStandardOutput $log -RedirectStandardError $err

# wait for the tunnel to report its URL
$url = $null
for ($i = 0; $i -lt 40; $i++) {
    Start-Sleep -Milliseconds 700
    if (-not (Test-Path $log)) { continue }
    $txt = Get-Content $log -Raw -ErrorAction SilentlyContinue
    if (-not $txt) { continue }
    foreach ($line in ($txt -split "`n")) {
        if ($line -match '"msg":"started tunnel"') {
            try { $url = ($line | ConvertFrom-Json).url } catch { }
            if ($url) { break }
        }
    }
    if ($url) { break }
    if ($tunnel.HasExited) { break }
}

Write-Host ""
if ($url) {
    Write-Host "  ============================================================" -ForegroundColor Cyan
    Write-Host "   Permanent address - paste ONCE into n8n:" -ForegroundColor Cyan
    Write-Host ""
    Write-Host "   $url/run" -ForegroundColor White
    Write-Host ""
    Write-Host "  ============================================================" -ForegroundColor Cyan
    Set-Clipboard -Value "$url/run"
    Write-Host "   (already copied to your clipboard)" -ForegroundColor DarkGray
    Write-Host ""
    Write-Host "   This address survives restarts. You will not need to" -ForegroundColor DarkGray
    Write-Host "   change pipelineUrl again." -ForegroundColor DarkGray
} else {
    Write-Host "  Could not read the tunnel URL. Check the log:" -ForegroundColor Yellow
    Write-Host "    $log"
    Write-Host "    $err"
}

Write-Host ""
Write-Host "  Leave both windows running. Closing them stops the pipeline."
Write-Host "  Press any key to close this window (the pipeline keeps running)."
$null = $Host.UI.RawUI.ReadKey("NoEcho,IncludeKeyDown")
