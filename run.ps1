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

# QEMU: ROMs are fetched keylessly (sha256 checked). Windows has no prebuilt libqemu:
# build it in MSYS2 (docs/BUILD-QEMU.md, scripts/build-qemu.sh header) or run run.sh under WSL2.
$QDir = "$Root\prebuilt\qemu"; New-Item -ItemType Directory -Force $QDir | Out-Null
$Base = if ($env:QEMU_ASSET_BASE) { $env:QEMU_ASSET_BASE } else { 'https://github.com/ahmedaymantarboush/velxio/releases/download/qemu-assets-linux-x86_64-5574f436' }
$roms = @{ 'esp32-v3-rom.bin'='9115bbcd03da9f54d3baca5ad94d588a43da54ed332347137ba3dc9010df258b';
           'esp32-v3-rom-app.bin'='6d3240e7cdb1ec9c1d683515e0a8578e9fb8ece3e7736cb9a996512c656e8442';
           'esp32s3_rev0_rom.bin'='b5c7090cc22efce51c1323cef31ca96fcd673a5b1d1b1017e219d393f2659913' }
$qok = $true
foreach ($k in $roms.Keys) {
  $dst = Join-Path $QDir $k
  if (-not (Test-Path $dst)) {
    try { Invoke-WebRequest "$Base/$k" -OutFile "$dst.part"
          if ((Get-FileHash "$dst.part" -Algorithm SHA256).Hash.ToLower() -ne $roms[$k]) { throw 'checksum' }
          Move-Item "$dst.part" $dst } catch { $qok = $false; Remove-Item "$dst.part" -ErrorAction SilentlyContinue; Warn "could not fetch $k" }
  }
}
$lib = Join-Path $QDir 'libqemu-xtensa.dll'
if ($env:QEMU_ESP32_LIB -and (Test-Path $env:QEMU_ESP32_LIB)) { }
elseif (Test-Path $lib) { $env:QEMU_ESP32_LIB = $lib }
else { $qok = $false }
if ($qok) {
  if (-not $env:VELXIO_QEMU_PATH) { $env:VELXIO_QEMU_PATH = $QDir }
  $env:PATH = "$QDir;$env:PATH"
} else {
  Warn 'No libqemu-xtensa.dll: ESP32 simulation disabled (everything else works).'
  Warn 'Options: run ./run.sh inside WSL2 (uses the prebuilt Linux lib), or build in MSYS2 and put libqemu-xtensa.dll in prebuilt\qemu or set QEMU_ESP32_LIB. See docs/BUILD-QEMU.md. (Untested on Windows.)'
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
