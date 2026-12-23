# Build frontend + single-file Windows executable: dist\velxio.exe
# Usage:  powershell -ExecutionPolicy Bypass -File .\build-exe.ps1 [-SkipFrontend] [-SkipInstall]
param(
    [switch]$SkipFrontend,
    [switch]$SkipInstall
)
$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $Root

if (-not $SkipFrontend) {
    Write-Host "==> Building frontend (VITE_LOCAL_BUILD=true)"
    Push-Location "$Root\frontend"
    if (-not $SkipInstall) { npm ci }
    $env:VITE_LOCAL_BUILD = "true"
    npm run build:docker
    if ($LASTEXITCODE -ne 0) { throw "Frontend build failed" }
    Pop-Location
}

$Venv = Join-Path $Root "backend\.venv"
if (-not (Test-Path $Venv)) {
    Write-Host "==> Creating Python virtualenv"
    py -3 -m venv $Venv
}
$Py = Join-Path $Venv "Scripts\python.exe"
$PyInstaller = Join-Path $Venv "Scripts\pyinstaller.exe"
if (-not $SkipInstall) {
    Write-Host "==> Installing backend build requirements"
    & $Py -m pip install --upgrade pip
    & $Py -m pip install -r "$Root\backend\requirements.txt" -r "$Root\backend\requirements-build.txt"
    if ($LASTEXITCODE -ne 0) { throw "pip install failed" }
}

Write-Host "==> Running PyInstaller"
& $PyInstaller --noconfirm --clean (Join-Path $Root "packaging\velxio.spec")
if ($LASTEXITCODE -ne 0) { throw "PyInstaller failed" }

$Exe = Join-Path $Root "dist\velxio.exe"
if (-not (Test-Path $Exe)) { throw "Build finished but dist\velxio.exe is missing" }
$Size = [math]::Round((Get-Item $Exe).Length / 1MB, 1)
Write-Host "==> Built $Exe ($Size MB)"
Write-Host "    Run: `"$Exe`" serve --headless --port 3080"
