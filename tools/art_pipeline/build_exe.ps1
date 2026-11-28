# CoinDuel Art Checker - build a standalone Windows .exe
#
# Produces a single file the recipient can double-click. No Python, no pip, no
# terminal on their machine.
#
#   powershell -ExecutionPolicy Bypass -File tools/art_pipeline/build_exe.ps1
#
# Output: tools/art_pipeline/dist/CoinDuelArtChecker.exe

$ErrorActionPreference = "Stop"
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$root = Split-Path -Parent (Split-Path -Parent $here)

Write-Host ""
Write-Host "  Building CoinDuelArtChecker.exe" -ForegroundColor Cyan
Write-Host "  -------------------------------" -ForegroundColor DarkGray
Write-Host ""

# --- deps ------------------------------------------------------------------
Write-Host "  [1/3] Checking build dependencies..." -ForegroundColor Green
try {
    $v = & python -c "import PIL, numpy, PyInstaller; print('ok')" 2>&1
    if ($v -notmatch "ok") { throw "missing" }
} catch {
    Write-Host "  Need Pillow, numpy and PyInstaller. Run:" -ForegroundColor Yellow
    Write-Host "    python -m pip install -r tools/art_pipeline/requirements.txt pyinstaller"
    exit 1
}
Write-Host "        dependencies present" -ForegroundColor DarkGray

# --- clean -----------------------------------------------------------------
Write-Host "  [2/3] Cleaning previous build..." -ForegroundColor Green
foreach ($d in @("$here\build", "$here\dist")) {
    if (Test-Path $d) { Remove-Item $d -Recurse -Force -ErrorAction SilentlyContinue }
}

# --- build -----------------------------------------------------------------
Write-Host "  [3/3] Compiling (this takes 1-3 minutes)..." -ForegroundColor Green

$args = @(
    "-m", "PyInstaller",
    "--noconfirm",
    "--clean",
    "--onefile",
    "--windowed",
    "--name", "CoinDuelArtChecker",
    "--distpath", "$here\dist",
    "--workpath", "$here\build",
    "--specpath", "$here\build",
    # gui.py imports the engine from the same folder
    "--paths", $here,
    # tkinter drag/drop uses ctypes; make sure these are bundled
    "--hidden-import", "PIL._tkinter_finder",
    "$here\gui.py"
)

& python @args
if ($LASTEXITCODE -ne 0) {
    Write-Host ""
    Write-Host "  Build failed. See the output above." -ForegroundColor Red
    exit 1
}

$exe = "$here\dist\CoinDuelArtChecker.exe"
if (-not (Test-Path $exe)) {
    Write-Host "  Build reported success but the .exe is missing." -ForegroundColor Red
    exit 1
}

$mb = [math]::Round((Get-Item $exe).Length / 1MB, 1)

Write-Host ""
Write-Host "  ============================================================" -ForegroundColor Cyan
Write-Host "   Built: $exe" -ForegroundColor White
Write-Host "   Size : $mb MB" -ForegroundColor White
Write-Host "  ============================================================" -ForegroundColor Cyan
Write-Host ""
Write-Host "  Send that single .exe to your friend. They double-click it -" -ForegroundColor DarkGray
Write-Host "  no Python, no pip, no terminal." -ForegroundColor DarkGray
Write-Host ""
Write-Host "  Windows SmartScreen will warn on an unsigned exe." -ForegroundColor Yellow
Write-Host "  They click 'More info' -> 'Run anyway'." -ForegroundColor Yellow
