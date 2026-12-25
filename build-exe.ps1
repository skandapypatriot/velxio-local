# Build frontend + bundled toolchains + single-file Windows executable: dist\velxio.exe
# Usage:  powershell -ExecutionPolicy Bypass -File .\build-exe.ps1 [-SkipFrontend] [-SkipInstall] [-SkipToolchains]
param(
    [switch]$SkipFrontend,
    [switch]$SkipInstall,
    [switch]$SkipToolchains
)
$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $Root

if (-not $SkipFrontend) {
    Write-Host "==> Building frontend (VITE_LOCAL_BUILD=true)"
    Push-Location "$Root\frontend"
    if (-not $SkipInstall) { npm install --no-audit --no-fund --include=optional }
    $env:VITE_LOCAL_BUILD = "true"
    npm run build:docker
    if ($LASTEXITCODE -ne 0) { throw "Frontend build failed" }
    Pop-Location
}

$Bundle = Join-Path $Root "runtime\toolchains\toolchains.zip"
if (-not $SkipToolchains) {
    Write-Host "==> Building bundled toolchains (PlatformIO Core + atmelavr, espressif32, raspberrypi platforms)"
    python "$Root\packaging\build_toolchains.py" --out $Bundle
    if ($LASTEXITCODE -ne 0) { throw "Toolchain bundle build failed" }
} elseif (-not (Test-Path $Bundle)) {
    Write-Warning "runtime\toolchains\toolchains.zip not found: the exe will not include compilers."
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
Write-Host "    Run: `"$Exe`"   (starts server + opens browser on http://127.0.0.1:3080/editor)"
