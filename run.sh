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
  # temp file instead of `. <(...)`: macOS ships bash 3.2, where that is unreliable
  _envtmp="$(mktemp)"
  sed -e 's/\r$//' .env | grep -E '^[A-Za-z_][A-Za-z0-9_]*=' | awk -F= '{k=$1; v=substr($0,length(k)+2); gsub(/^[ \t]*"|"[ \t]*$/,"",v); if (v!="") { gsub(/\047/,"\047\\\047\047",v); print k"=\047"v"\047" }}' > "$_envtmp"
  set -a; . "$_envtmp"; set +a; rm -f "$_envtmp"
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
# Linux x86_64: prebuilt, keyless, from this fork's GitHub release (sha256 checked).
# Other OS/arch: built from source by scripts/build-qemu.sh (offered, see docs/BUILD-QEMU.md).
QDIR="$ROOT/prebuilt/qemu"; mkdir -p "$QDIR"
case "$OS" in Darwin) SOEXT=dylib;; *) SOEXT=so;; esac
ARCH="$(uname -m)"
QEMU_ASSET_BASE="${QEMU_ASSET_BASE:-https://github.com/ahmedaymantarboush/velxio/releases/download/qemu-assets-linux-x86_64-e20fb51f}"
sha_of() { if need_cmd sha256sum; then sha256sum "$1" | cut -d' ' -f1; else shasum -a 256 "$1" | cut -d' ' -f1; fi; }
get_verified() { # name expected-sha256 dest [gz]
  local name="$1" want="$2" dest="$3" gz="${4:-}" tmp="$3.part"
  curl -fsSL "$QEMU_ASSET_BASE/$name" -o "$tmp" || { rm -f "$tmp"; return 1; }
  if [ -n "$gz" ]; then gunzip -c "$tmp" > "$tmp.u" && mv "$tmp.u" "$tmp"; fi
  [ "$(sha_of "$tmp")" = "$want" ] || { rm -f "$tmp"; warn "checksum mismatch for $name"; return 1; }
  mv "$tmp" "$dest"
}
# ROMs are architecture independent: fetch everywhere.
get_rom() { [ -s "$QDIR/$1" ] || get_verified "$1" "$2" "$QDIR/$1" || return 1; }
ROMS_OK=1
need_cmd curl || { warn "curl missing, cannot fetch QEMU assets"; ROMS_OK=0; }
if [ "$ROMS_OK" = 1 ]; then
  get_rom esp32-v3-rom.bin 9115bbcd03da9f54d3baca5ad94d588a43da54ed332347137ba3dc9010df258b || ROMS_OK=0
  get_rom esp32-v3-rom-app.bin 6d3240e7cdb1ec9c1d683515e0a8578e9fb8ece3e7736cb9a996512c656e8442 || ROMS_OK=0
  get_rom esp32s3_rev0_rom.bin b5c7090cc22efce51c1323cef31ca96fcd673a5b1d1b1017e219d393f2659913 || ROMS_OK=0
fi
LIB="$QDIR/libqemu-xtensa.$SOEXT"
LIBSHA=e20fb51ff57eb0b6e4af85fb5bc2a1e4fc8eb9a8d96e1ebd509d54387d8bae43
# A library we downloaded earlier (stamp present) but whose sha is no longer the pinned one: refresh it.
if [ -s "$LIB" ] && [ -f "$QDIR/.prebuilt-sha" ] && [ "$(cat "$QDIR/.prebuilt-sha")" != "$LIBSHA" ]; then rm -f "$LIB"; fi
if [ -n "${QEMU_ESP32_LIB:-}" ] && [ -f "$QEMU_ESP32_LIB" ]; then :
elif [ ! -s "$LIB" ]; then
  if [ "$OS" = Linux ] && [ "$ARCH" = x86_64 ] && [ "$ROMS_OK" = 1 ]; then
    say "Downloading prebuilt QEMU (Linux x86_64, ~5 MB)"
    get_verified libqemu-xtensa-linux-x86_64.so.gz e20fb51ff57eb0b6e4af85fb5bc2a1e4fc8eb9a8d96e1ebd509d54387d8bae43 "$LIB" gz \
      && echo "$LIBSHA" > "$QDIR/.prebuilt-sha" || warn "prebuilt QEMU download failed"
  elif [ "$OS" != Linux ] || [ "$ARCH" != x86_64 ]; then
    say "No prebuilt QEMU for $OS/$ARCH. It can be built from source (scripts/build-qemu.sh):"
    say "  about 15-40 min, ~3 GB disk, needs Homebrew on macOS; source is fetched keylessly from the fork release."
    ans="${VELXIO_BUILD_QEMU:-}"
    if [ -z "$ans" ] && [ -t 0 ]; then read -r -p "[velxio] Build it now? [y/N] " ans || ans=n; fi
    case "$ans" in 1|y|Y|yes) bash "$ROOT/scripts/build-qemu.sh" || warn "QEMU build failed";;
      *) say "Skipped. Set VELXIO_BUILD_QEMU=1 to build automatically.";; esac
  fi
fi
QEMU_OK=0
if [ -n "${QEMU_ESP32_LIB:-}" ] && [ -f "$QEMU_ESP32_LIB" ]; then QEMU_OK=1
elif [ -s "$LIB" ] && [ "$ROMS_OK" = 1 ]; then QEMU_OK=1; export QEMU_ESP32_LIB="$LIB"; fi
if [ "$QEMU_OK" = 1 ]; then
  _L="${QEMU_ESP32_LIB:-$LIB}"
  _m="$( (stat -c '%y' "$_L" 2>/dev/null || stat -f '%Sm' "$_L" 2>/dev/null) | cut -d. -f1)"
  say "QEMU library: $_L  modified: ${_m:-?}  sha256: $(sha_of "$_L" | cut -c1-16)..."
  [ -f "$QDIR/libqemu-riscv32.$SOEXT" ] && export QEMU_RISCV32_LIB="${QEMU_RISCV32_LIB:-$QDIR/libqemu-riscv32.$SOEXT}"
  export VELXIO_QEMU_PATH="${VELXIO_QEMU_PATH:-$QDIR}"
  export LD_LIBRARY_PATH="$QDIR:${LD_LIBRARY_PATH:-}"
  export DYLD_FALLBACK_LIBRARY_PATH="$QDIR:$(command -v brew >/dev/null && echo "$(brew --prefix)/lib:")${DYLD_FALLBACK_LIBRARY_PATH:-}"
  if [ "$OS" = Linux ]; then
    for so in libfdt.so.1 libslirp.so.0; do
      ldconfig -p 2>/dev/null | grep -q "$so" || warn "$so not found. Debian/Ubuntu: sudo apt install libfdt1 libslirp0 libglib2.0-0 libpixman-1-0 libgcrypt20"
    done
  fi
  [ -f "$QDIR/libqemu-riscv32.$SOEXT" ] || warn "ESP32-C3 (RISC-V) library not available: only ESP32 / ESP32-S3 simulation."
else
  warn "QEMU not available: ESP32 simulation is disabled (everything else works)."
fi

# ── ESP-IDF ─────────────────────────────────────────────────────────────────
# Ask first: nothing is downloaded or installed unless the user says yes.
# The interactive setup offers to use an existing ESP-IDF, asks before any
# tool install or submodule update, and remembers the answers
# ($VELXIO_STATE_DIR/idf-settings.json, default ~/.velxio). Skipped without a
# terminal; in that case nothing is downloaded either (compile will report
# what is missing and how to allow it).
if [ -t 0 ]; then
  ( cd "$ROOT/backend" && "$VENV_PY" -m app.services.idf_discovery --setup ) || true
fi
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
  TC_MISSING="$(idf_probe --check-toolchain)"
  if [ -n "$TC_MISSING" ]; then
    warn "$(echo "$TC_MISSING" | head -1)"
    if [ "${VELXIO_INSTALL_IDF:-0}" != 0 ]; then
      say "Installing the missing toolchains (VELXIO_INSTALL_IDF is set)"
      ( cd "$IDF_PATH" && ./install.sh esp32,esp32s3,esp32c3 ) || warn "install.sh failed; run it by hand."
      IDF_EXPORT="$(idf_probe --export-sh)"; eval "$IDF_EXPORT"
    else
      warn "Set VELXIO_INSTALL_IDF=1 in .env to install them automatically on the next run."
    fi
  fi
else
  warn "No ESP-IDF found; ESP32 compile unavailable. Install v5.x or v6.x, set VELXIO_IDF_PATH in .env, or rerun with VELXIO_INSTALL_IDF=5 (or 6)."
fi

[ "$MODE" = setup ] && { say "Setup done."; exit 0; }

# ── build dir ───────────────────────────────────────────────────────────────
# The backend defaults to /var/lib/velxio-build (the Docker volume). Outside Docker that
# is usually not writable (macOS: "Permission denied"), so use a per-user dir instead.
# Override with VELXIO_BUILD_ROOT in .env.
if [ -z "${VELXIO_BUILD_ROOT:-}" ]; then
  if ! { mkdir -p /var/lib/velxio-build 2>/dev/null && [ -w /var/lib/velxio-build ]; }; then
    export VELXIO_BUILD_ROOT="${HOME}/.velxio/build"
    say "Build dir: $VELXIO_BUILD_ROOT (/var/lib/velxio-build is not writable)"
  fi
fi
if [ -n "${VELXIO_BUILD_ROOT:-}" ]; then
  mkdir -p "$VELXIO_BUILD_ROOT" || die "cannot create VELXIO_BUILD_ROOT=$VELXIO_BUILD_ROOT"
  export VELXIO_ARTIFACT_CACHE="${VELXIO_ARTIFACT_CACHE:-$VELXIO_BUILD_ROOT/artifacts}"
  export VELXIO_LDGEN_CACHE="${VELXIO_LDGEN_CACHE:-$VELXIO_BUILD_ROOT/.ldgen-cache}"
fi

# ── start ───────────────────────────────────────────────────────────────────
export FRONTEND_URL="${FRONTEND_URL:-http://localhost:$FRONTEND_PORT}"
mkdir -p "$ROOT/.run"
PIDS=()
cleanup() { trap - INT TERM EXIT; say "Stopping..."; for p in "${PIDS[@]:-}"; do [ -n "$p" ] && kill "$p" 2>/dev/null || true; done; wait 2>/dev/null || true; }
trap cleanup INT TERM EXIT

say "Starting backend on :$BACKEND_PORT"
case "$(printf '%s' "${VELXIO_IDF_DOCKER:-}" | tr '[:upper:]' '[:lower:]')" in
  1|true|yes|on) say "Docker compile mode ON (image ${VELXIO_IDF_DOCKER_IMAGE:-espressif/idf:v6.1}). Unset VELXIO_IDF_DOCKER to use a local ESP-IDF." ;;
esac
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
