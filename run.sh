#!/usr/bin/env bash
# Velxio: one command to run everything locally, no Docker.
#   ./run.sh            install what is missing, start backend + frontend
#   ./run.sh --setup    install only
#   ./run.sh --check    print what is found / missing, change nothing
# Config: copy .env.example to .env (all keys optional).
set -euo pipefail
cd "$(dirname "$0")"
ROOT="$PWD"
MODE=run
case "${1:-}" in --setup) MODE=setup;; --check) MODE=check;; -h|--help) sed -n 2,7p "$0"; exit 0;; esac

say()  { printf '\033[1;36m[velxio]\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33m[velxio] warn:\033[0m %s\n' "$*" >&2; }
die()  { printf '\033[1;31m[velxio] error:\033[0m %s\n' "$*" >&2; exit 1; }

# ── .env ────────────────────────────────────────────────────────────────────
if [ -f .env ]; then
  set -a; # shellcheck disable=SC1091
  . <(sed -e 's/\r$//' .env | grep -E '^[A-Za-z_][A-Za-z0-9_]*=' | sed -E 's/^([A-Za-z_0-9]+)=(.*)$/\1=\2/' | awk -F= '{k=$1; v=substr($0,length(k)+2); if (v!="") { gsub(/\047/,"\047\\\047\047",v); print k"=\047"v"\047" }}')
  set +a
fi
BACKEND_PORT="${BACKEND_PORT:-8001}"
FRONTEND_PORT="${FRONTEND_PORT:-5173}"
OS="$(uname -s)"

# ── prerequisites ───────────────────────────────────────────────────────────
need_cmd() { command -v "$1" >/dev/null 2>&1; }
PY="${PYTHON:-}"
if [ -z "$PY" ]; then
  for c in python3.12 python3.11 python3.10 python3 python; do need_cmd $c && { PY=$c; break; }; done
fi
[ -n "$PY" ] || die "Python 3.10+ not found. Install it (macOS: brew install python; Debian/Ubuntu: apt install python3 python3-venv)."
"$PY" -c 'import sys; sys.exit(0 if sys.version_info>=(3,10) else 1)' || die "Python 3.10+ required (found $($PY -V))."
need_cmd node || die "Node.js 20+ not found (macOS: brew install node; or https://nodejs.org)."
NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]')"
[ "$NODE_MAJOR" -ge 20 ] || die "Node.js 20+ required (found $(node -v))."
need_cmd npm || die "npm not found."
need_cmd git || warn "git not found (only needed to install ESP-IDF)."

# ── ESP-IDF discovery (shares backend/app/services/idf_discovery.py) ────────
idf_probe() {
  ( cd "$ROOT/backend" && "${VENV_PY:-$PY}" -m app.services.idf_discovery "$@" ) 2>/dev/null || true
}
if [ "$MODE" = check ]; then
  say "python: $($PY -V)  node: $(node -v)  npm: $(npm -v)"
  say "ESP-IDF discovery:"; idf_probe --json | head -40
  need_cmd arduino-cli && say "arduino-cli: $(arduino-cli version | head -1)" || warn "arduino-cli missing (run.sh installs it to .tools/bin)"
  ls prebuilt/qemu 2>/dev/null | head -20 || true
  exit 0
fi

# ── python venv + backend deps ──────────────────────────────────────────────
VENV="$ROOT/.venv"
if [ ! -x "$VENV/bin/python" ]; then
  say "Creating Python venv (.venv)"
  "$PY" -m venv "$VENV" || die "venv failed. On Debian/Ubuntu: apt install python3-venv"
fi
VENV_PY="$VENV/bin/python"
STAMP="$VENV/.req-stamp"
if [ ! -f "$STAMP" ] || [ backend/requirements.txt -nt "$STAMP" ]; then
  say "Installing backend dependencies"
  "$VENV_PY" -m pip install -q --upgrade pip
  "$VENV_PY" -m pip install -q -r backend/requirements.txt
  touch "$STAMP"
fi

# ── frontend deps ───────────────────────────────────────────────────────────
if [ ! -d frontend/node_modules ] || [ frontend/package.json -nt frontend/node_modules/.velxio-stamp ]; then
  say "Installing frontend dependencies (npm --legacy-peer-deps --ignore-scripts)"
  ( cd frontend && npm install --legacy-peer-deps --ignore-scripts --no-audit --no-fund )
  [ -f frontend/scripts/copy-monaco.mjs ] && ( cd frontend && node scripts/copy-monaco.mjs ) || true
  touch frontend/node_modules/.velxio-stamp
fi

if [ ! -d node_modules/tsx ]; then
  say "Installing root dev tools (tsx, used by the metadata generator)"
  npm install --legacy-peer-deps --ignore-scripts --no-audit --no-fund
fi

# ── arduino-cli ─────────────────────────────────────────────────────────────
mkdir -p "$ROOT/.tools/bin"
export PATH="$ROOT/.tools/bin:$PATH"
if [ -z "${ARDUINO_CLI_BIN:-}" ] && ! need_cmd arduino-cli; then
  say "Installing arduino-cli into .tools/bin"
  if need_cmd brew && [ "$OS" = Darwin ] && brew install arduino-cli >/dev/null 2>&1; then :
  elif need_cmd curl; then
    curl -fsSL https://raw.githubusercontent.com/arduino/arduino-cli/master/install.sh | BINDIR="$ROOT/.tools/bin" sh >/dev/null 2>&1 \
      || warn "arduino-cli install failed; Arduino/AVR compile will be unavailable"
  else warn "curl missing, skipping arduino-cli"; fi
fi
if need_cmd arduino-cli && [ "${VELXIO_INSTALL_CORES:-0}" = 1 ]; then
  arduino-cli core update-index >/dev/null 2>&1 || true
  arduino-cli core install arduino:avr || warn "core install failed"
fi

# ── QEMU libraries + ROMs ───────────────────────────────────────────────────
QDIR="$ROOT/prebuilt/qemu"; mkdir -p "$QDIR"
case "$OS" in Darwin) SOEXT=dylib;; *) SOEXT=so;; esac
ASSETS="libqemu-xtensa.so libqemu-riscv32.so esp32-v3-rom.bin esp32-v3-rom-app.bin esp32c3-rom.bin esp32s3_rev0_rom.bin"
fetch_asset() {
  local a="$1" url=""
  if [ -n "${QEMU_RELEASE_URL:-}" ]; then url="${QEMU_RELEASE_URL%/}/$a"
  elif [ -n "${VELXIO_LICENSE_KEY:-}" ]; then url="https://velxio.dev/api/pro/license/downloads/$a?key=$VELXIO_LICENSE_KEY"
  else return 1; fi
  curl -fsSL "$url" -o "$QDIR/$a.part" && mv "$QDIR/$a.part" "$QDIR/$a" || { rm -f "$QDIR/$a.part"; return 1; }
}
QEMU_OK=1
if [ -n "${QEMU_ESP32_LIB:-}" ] && [ -f "$QEMU_ESP32_LIB" ]; then :
else
  for a in $ASSETS; do
    [ -s "$QDIR/$a" ] && continue
    need_cmd curl && fetch_asset "$a" || { QEMU_OK=0; }
  done
fi
if [ "$QEMU_OK" = 1 ]; then
  [ -n "${QEMU_ESP32_LIB:-}" ] || { [ -f "$QDIR/libqemu-xtensa.so" ] && export QEMU_ESP32_LIB="$QDIR/libqemu-xtensa.so"; }
  [ -f "$QDIR/libqemu-riscv32.so" ] && export QEMU_RISCV32_LIB="${QEMU_RISCV32_LIB:-$QDIR/libqemu-riscv32.so}"
  export VELXIO_QEMU_PATH="${VELXIO_QEMU_PATH:-$QDIR}"
  export LD_LIBRARY_PATH="$QDIR:${LD_LIBRARY_PATH:-}"
  if [ "$OS" = Linux ]; then
    for so in libfdt.so.1 libslirp.so.0; do
      ldconfig -p 2>/dev/null | grep -q "$so" || warn "$so not found. Debian/Ubuntu: sudo apt install libfdt1 libslirp0 libglib2.0-0 libpixman-1-0 libgcrypt20"
    done
  elif [ "$OS" = Darwin ]; then
    warn "The patched QEMU libs are Linux builds; on macOS ESP32 simulation needs a macOS build via QEMU_ESP32_LIB (see docs/BUILD-QEMU.md)."
  fi
else
  warn "QEMU libs/ROMs missing: ESP32 simulation is disabled (everything else works)."
  warn "Set VELXIO_LICENSE_KEY in .env (free: https://velxio.dev/license/signup), or drop the files in prebuilt/qemu/, or set QEMU_ESP32_LIB."
fi

# ── ESP-IDF ─────────────────────────────────────────────────────────────────
IDF_EXPORT="$(idf_probe --export-sh)"
if [ -z "$IDF_EXPORT" ] && [ "${VELXIO_INSTALL_IDF:-0}" != 0 ]; then
  case "$VELXIO_INSTALL_IDF" in 6) TAG=v6.0;; *) TAG=v5.3.6;; esac
  need_cmd git || die "git is required to install ESP-IDF"
  say "Installing ESP-IDF $TAG into ~/esp (large download, 10+ min)"
  mkdir -p "$HOME/esp"
  git clone -q --depth 1 --branch "$TAG" --recursive --shallow-submodules https://github.com/espressif/esp-idf.git "$HOME/esp/esp-idf-$TAG"
  ( cd "$HOME/esp/esp-idf-$TAG" && ./install.sh esp32,esp32s3,esp32c3 )
  IDF_EXPORT="$(idf_probe --export-sh)"
fi
if [ -n "$IDF_EXPORT" ]; then
  eval "$IDF_EXPORT"
  say "ESP-IDF: ${IDF_PATH:-?}"
else
  warn "No ESP-IDF found; ESP32 compile unavailable. Install v5.x or v6.x, set VELXIO_IDF_PATH in .env, or rerun with VELXIO_INSTALL_IDF=5 (or 6)."
fi

[ "$MODE" = setup ] && { say "Setup done."; exit 0; }

# ── start ───────────────────────────────────────────────────────────────────
export FRONTEND_URL="${FRONTEND_URL:-http://localhost:$FRONTEND_PORT}"
mkdir -p "$ROOT/.run"
PIDS=()
cleanup() { trap - INT TERM EXIT; say "Stopping..."; for p in "${PIDS[@]:-}"; do [ -n "$p" ] && kill "$p" 2>/dev/null || true; done; wait 2>/dev/null || true; }
trap cleanup INT TERM EXIT

say "Starting backend on :$BACKEND_PORT"
( cd backend && exec "$VENV_PY" -m uvicorn app.main:app --host 127.0.0.1 --port "$BACKEND_PORT" ) >"$ROOT/.run/backend.log" 2>&1 &
PIDS+=($!)
for i in $(seq 1 60); do
  curl -fsS "http://127.0.0.1:$BACKEND_PORT/health" >/dev/null 2>&1 && break
  kill -0 "${PIDS[0]}" 2>/dev/null || { tail -20 "$ROOT/.run/backend.log"; die "backend exited"; }
  sleep 1
done
say "Backend ready (log: .run/backend.log)"

( cd frontend && exec npm run dev -- --host 127.0.0.1 --port "$FRONTEND_PORT" ) >"$ROOT/.run/frontend.log" 2>&1 &
PIDS+=($!)
for i in $(seq 1 120); do
  curl -fsS "http://127.0.0.1:$FRONTEND_PORT/" >/dev/null 2>&1 && break
  kill -0 "${PIDS[1]}" 2>/dev/null || { tail -20 "$ROOT/.run/frontend.log"; die "frontend exited"; }
  sleep 1
done
say "Velxio is running:  http://localhost:$FRONTEND_PORT   (Ctrl-C to stop)"
wait
