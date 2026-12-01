# Velxio: one command to run everything locally on Windows, no Docker.
#   .\run.ps1            install what is missing, start backend + frontend
#   .\run.ps1 -Setup     install only
#   .\run.ps1 -Check     show what is found, change nothing
# Config: copy .env.example to .env (all keys optional).
param([switch]$Setup, [switch]$Check)
$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot
$Root = $PSScriptRoot
function Say($m)  { Write-Host "[velxio] $m" -ForegroundColor Cyan }
function Warn($m) { Write-Host "[velxio] warn: $m" -ForegroundColor Yellow }
function Die($m)  { Write-Host "[velxio] error: $m" -ForegroundColor Red; exit 1 }
function Has($c)  { [bool](Get-Command $c -ErrorAction SilentlyContinue) }

if (Test-Path .env) {
  Get-Content .env | ForEach-Object {
    if ($_ -match '^\s*([A-Za-z_][A-Za-z0-9_]*)=(.+)$') {
      $v = $Matches[2].Trim().Trim('"').Trim("'")
      if ($v) { Set-Item -Path "Env:$($Matches[1])" -Value $v }
    }
  }
}
$BackendPort  = if ($env:BACKEND_PORT)  { $env:BACKEND_PORT }  else { '8001' }
$FrontendPort = if ($env:FRONTEND_PORT) { $env:FRONTEND_PORT } else { '5173' }

$Py = $env:PYTHON
if (-not $Py) { foreach ($c in 'py','python3','python') { if (Has $c) { $Py = $c; break } } }
if (-not $Py) { Die 'Python 3.10+ not found (winget install Python.Python.3.12).' }
if (-not (Has node)) { Die 'Node.js 20+ not found (winget install OpenJS.NodeJS.LTS).' }
if ([int](node -p 'process.versions.node.split(".")[0]') -lt 20) { Die 'Node.js 20+ required.' }

$Venv = Join-Path $Root '.venv'
$VenvPy = Join-Path $Venv 'Scripts\python.exe'
function Idf-Probe { param([string[]]$a)
  Push-Location "$Root\backend"
  try { $py = if (Test-Path $VenvPy) { $VenvPy } else { $Py }
        & $py -m app.services.idf_discovery @a 2>$null } catch {} finally { Pop-Location } }

if ($Check) {
  Say "ESP-IDF discovery:"; Idf-Probe @('--json')
  exit 0
}

if (-not (Test-Path $VenvPy)) { Say 'Creating Python venv (.venv)'; & $Py -m venv $Venv }
$Stamp = Join-Path $Venv '.req-stamp'
if (-not (Test-Path $Stamp) -or (Get-Item backend\requirements.txt).LastWriteTime -gt (Get-Item $Stamp).LastWriteTime) {
  Say 'Installing backend dependencies'
  & $VenvPy -m pip install -q --upgrade pip
  & $VenvPy -m pip install -q -r backend\requirements.txt
  New-Item -ItemType File -Force $Stamp | Out-Null
}

if (-not (Test-Path node_modules\tsx)) { Say 'Installing root dev tools'; npm install --legacy-peer-deps --ignore-scripts --no-audit --no-fund }
if (-not (Test-Path frontend\node_modules)) {
  Say 'Installing frontend dependencies'
  Push-Location frontend
  npm install --legacy-peer-deps --ignore-scripts --no-audit --no-fund
  if (Test-Path scripts\copy-monaco.mjs) { node scripts\copy-monaco.mjs }
  Pop-Location
}

# arduino-cli
New-Item -ItemType Directory -Force "$Root\.tools\bin" | Out-Null
$env:PATH = "$Root\.tools\bin;$env:PATH"
if (-not $env:ARDUINO_CLI_BIN -and -not (Has arduino-cli)) {
  Say 'Installing arduino-cli into .tools\bin'
  try {
    $zip = "$env:TEMP\arduino-cli.zip"
    Invoke-WebRequest 'https://downloads.arduino.cc/arduino-cli/arduino-cli_latest_Windows_64bit.zip' -OutFile $zip
    Expand-Archive $zip "$Root\.tools\bin" -Force
  } catch { Warn 'arduino-cli install failed; Arduino compile unavailable.' }
}

# QEMU libs + ROMs
$QDir = "$Root\prebuilt\qemu"; New-Item -ItemType Directory -Force $QDir | Out-Null
$assets = 'libqemu-xtensa.dll','libqemu-riscv32.dll','esp32-v3-rom.bin','esp32-v3-rom-app.bin','esp32c3-rom.bin','esp32s3_rev0_rom.bin'
$qok = $true
if (-not ($env:QEMU_ESP32_LIB -and (Test-Path $env:QEMU_ESP32_LIB))) {
  foreach ($a in $assets) {
    $dst = Join-Path $QDir $a
    if (Test-Path $dst) { continue }
    $url = if ($env:QEMU_RELEASE_URL) { "$($env:QEMU_RELEASE_URL.TrimEnd('/'))/$a" }
           elseif ($env:VELXIO_LICENSE_KEY) { "https://velxio.dev/api/pro/license/downloads/$a`?key=$($env:VELXIO_LICENSE_KEY)" }
           else { $null }
    if (-not $url) { $qok = $false; continue }
    try { Invoke-WebRequest $url -OutFile $dst } catch { $qok = $false; Remove-Item $dst -ErrorAction SilentlyContinue }
  }
}
if ($qok) {
  if (-not $env:VELXIO_QEMU_PATH) { $env:VELXIO_QEMU_PATH = $QDir }
  $env:PATH = "$QDir;$env:PATH"
} else {
  Warn 'QEMU libs/ROMs missing: ESP32 simulation disabled (everything else works).'
  Warn 'Set VELXIO_LICENSE_KEY in .env (free: https://velxio.dev/license/signup) or put Windows builds in prebuilt\qemu or set QEMU_ESP32_LIB.'
  Warn 'The Windows lib names above are a guess; the release may only ship Linux builds. Use WSL2 with run.sh if so.'
}

# ESP-IDF (Windows: use the Espressif installer, then IDF_PATH / auto-discovery)
$sel = (Idf-Probe @('--json')) -join "`n"
try { $j = $sel | ConvertFrom-Json; if ($j.selected) { $env:IDF_PATH = $j.selected.path; Say "ESP-IDF: $($j.selected.path) (v$($j.selected.version))" } else { throw } }
catch { Warn 'No ESP-IDF found. Install v5.x or v6.x with the Espressif installer (https://dl.espressif.com/dl/esp-idf/) or set VELXIO_IDF_PATH in .env.' }

if ($Setup) { Say 'Setup done.'; exit 0 }

$env:FRONTEND_URL = if ($env:FRONTEND_URL) { $env:FRONTEND_URL } else { "http://localhost:$FrontendPort" }
New-Item -ItemType Directory -Force "$Root\.run" | Out-Null
Say "Starting backend on :$BackendPort"
$be = Start-Process $VenvPy -ArgumentList '-m','uvicorn','app.main:app','--host','127.0.0.1','--port',$BackendPort `
  -WorkingDirectory "$Root\backend" -PassThru -NoNewWindow -RedirectStandardOutput "$Root\.run\backend.log" -RedirectStandardError "$Root\.run\backend.err.log"
$fe = $null
try {
  for ($i=0; $i -lt 60; $i++) {
    try { Invoke-WebRequest "http://127.0.0.1:$BackendPort/health" -UseBasicParsing | Out-Null; break } catch { Start-Sleep 1 }
  }
  Say 'Starting frontend'
  $fe = Start-Process cmd -ArgumentList '/c','npm run dev -- --host 127.0.0.1 --port',$FrontendPort `
    -WorkingDirectory "$Root\frontend" -PassThru -NoNewWindow -RedirectStandardOutput "$Root\.run\frontend.log" -RedirectStandardError "$Root\.run\frontend.err.log"
  Say "Velxio: http://localhost:$FrontendPort  (Ctrl-C to stop)"
  Wait-Process -Id $fe.Id
} finally {
  foreach ($p in $fe,$be) { if ($p -and -not $p.HasExited) { taskkill /T /F /PID $p.Id | Out-Null } }
}
