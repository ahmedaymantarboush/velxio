#!/bin/bash
set -e

# retry <tries> <cmd...>: run cmd, retrying with linear backoff, and return
# the command's last exit status. Board-index downloads and core installs on
# a slow link fail transiently ("context deadline exceeded", "context
# canceled"); one attempt is not enough, and a silently skipped step surfaces
# much later as a missing board.
retry() {
    local tries="$1"; shift
    local n=1
    until "$@"; do
        if [ "$n" -ge "$tries" ]; then
            return 1
        fi
        echo "⏳ attempt $n/$tries failed: $* — retrying in $((n * 15))s"
        sleep $((n * 15))
        n=$((n + 1))
    done
}

# Auto-generate SECRET_KEY if not provided so the app boots out-of-the-box
# without requiring the user to create backend/.env first. Persists in the
# data volume so JWTs survive container restarts.
if [ -z "$SECRET_KEY" ]; then
    SECRET_FILE="${DATA_DIR:-/app/data}/.secret_key"
    mkdir -p "$(dirname "$SECRET_FILE")"
    if [ ! -f "$SECRET_FILE" ]; then
        echo "🔑 No SECRET_KEY provided — generating one (saved to $SECRET_FILE)"
        head -c 48 /dev/urandom | base64 | tr -d '\n' > "$SECRET_FILE"
    fi
    export SECRET_KEY="$(cat "$SECRET_FILE")"
fi

# Ensure arduino-cli config and board manager URLs are set up
if [ ! -f /root/.arduino15/arduino-cli.yaml ]; then
    echo "📦 Initializing arduino-cli config..."
    arduino-cli config init 2>/dev/null || true
    arduino-cli config add board_manager.additional_urls \
        https://github.com/earlephilhower/arduino-pico/releases/download/global/package_rp2040_index.json 2>/dev/null || true
    arduino-cli config add board_manager.additional_urls \
        https://raw.githubusercontent.com/espressif/arduino-esp32/gh-pages/package_esp32_index.json 2>/dev/null || true
    # ATTinyCore (Spence Konde) — needed for ATtiny85 FQBNs.
    # Without this URL `core install ATTinyCore:avr` fails with
    #   "Platform 'ATTinyCore:avr' not found: platform not installed".
    # See https://github.com/SpenceKonde/ATTinyCore
    arduino-cli config add board_manager.additional_urls \
        http://drazzy.com/package_drazzy.com_index.json 2>/dev/null || true
    # STM32duino (STMicroelectronics:stm32) — needed for STM32 Blue/Black Pill
    # FQBNs. Without this URL `core install STMicroelectronics:stm32` fails with
    #   "Platform 'STMicroelectronics:stm32' not found: platform not installed".
    # Registered only where STM32 can actually run: STM32 emulation is a paid
    # feature of velxio.dev and Velxio Desktop, and the self-hosted image has no
    # libqemu-arm, so the ~350 MB toolchain would only ever be downloaded to
    # compile sketches nothing can execute. See install_stm32_core below.
    if [ "${ENABLE_PRO:-}" = "true" ] || [ "${VELXIO_INSTALL_STM32:-}" = "1" ]; then
        arduino-cli config add board_manager.additional_urls \
            https://github.com/stm32duino/BoardManagerFiles/raw/main/package_stmicroelectronics_index.json 2>/dev/null || true
    fi
fi

# Slow links need more than arduino-cli's default inactivity timeout or index
# downloads die with "context deadline exceeded while awaiting headers".
# Idempotent, and set on every boot (not only on config init) so volumes
# created by older images pick it up too.
arduino-cli config set network.connection_timeout 180s 2>/dev/null || true

# Seed board-manager indexes vendored into the image (issue #254).
# A /root/.arduino15 volume created by an older image — or a first boot whose
# `core update-index` downloads all failed — can lack an index file that the
# config references; arduino-cli then fails instance init outright, which
# breaks EVERY compile — not just the boards from that index. A stale index
# is harmless, a missing one is fatal, so copy any vendored index the volume
# does not already have. `core update-index` below still refreshes whatever
# is reachable.
if [ -d /opt/arduino15-seed ]; then
    for seed in /opt/arduino15-seed/package_*.json; do
        [ -f "$seed" ] || continue
        dest="/root/.arduino15/$(basename "$seed")"
        if [ ! -f "$dest" ]; then
            echo "Seeding board index $(basename "$seed") (missing from volume)"
            cp "$seed" "$dest"
        fi
    done
fi

# Install missing cores.
# ESP32 builds use ESP-IDF (the image ships v6.1; ESP32 Arduino sketches need
# ESP-IDF 5.5 + arduino-esp32 and are refused there, see
# docs/DOCKER-IDF5-ARDUINO.md); the arduino-cli esp32 core below is only the
# fallback when ESP-IDF is absent.
# Every network step gets bounded retries and a loud warning: these used to
# run once with output discarded, so a flaky first boot left boards silently
# uninstalled until the container happened to be restarted.
if ! retry 4 arduino-cli core update-index; then
    echo "⚠️  'arduino-cli core update-index' failed after 4 attempts — continuing with the index files already present (vendored seeds or previous downloads)"
fi
retry 3 arduino-cli core install arduino:avr || echo "⚠️  arduino:avr failed to install after 3 attempts — Uno/Nano/Mega compiles will fail until a restart retries it"
retry 3 arduino-cli core install rp2040:rp2040 || echo "⚠️  rp2040:rp2040 failed to install after 3 attempts — Raspberry Pi Pico compiles will fail until a restart retries it"
retry 3 arduino-cli core install ATTinyCore:avr@1.4.1 || echo "⚠️  ATTinyCore:avr failed to install after 3 attempts — ATtiny compiles will fail until a restart retries it"
# STM32 (STMicroelectronics:stm32) is paid-only (velxio.dev + Velxio Desktop),
# and the OSS image cannot emulate it at all, so its toolchain (xpack gcc
# 271 MiB + core + SVD, ~350 MiB from GitHub releases) is not pulled here.
# The pro image sets ENABLE_PRO=true; a self-hoster who really wants the
# compiler can opt in with VELXIO_INSTALL_STM32=1 (compile only, no run).
if [ "${ENABLE_PRO:-}" = "true" ] || [ "${VELXIO_INSTALL_STM32:-}" = "1" ]; then
    retry 3 arduino-cli core install STMicroelectronics:stm32 || echo "⚠️  STMicroelectronics:stm32 failed to install after 3 attempts — STM32 compiles will fail until a restart retries it"
fi

# ESP32 compilation now uses ESP-IDF instead of arduino-cli.
# arduino-cli ESP32 core is no longer needed for QEMU-compatible builds.
# If ESP-IDF is not available, fall back to arduino-cli ESP32 core.
if [ -f /opt/esp-idf/export.sh ]; then
    echo "🔧 Sourcing ESP-IDF environment..."
    . /opt/esp-idf/export.sh || true
    echo "✅ ESP-IDF $(cat /opt/esp-idf/version.txt 2>/dev/null || echo 'unknown') ready"
else
    echo "⚠️  ESP-IDF not found — falling back to arduino-cli for ESP32"
    # 3.x core (IDF 5.5 based), matching the arduino-esp32 3.3.10 the image
    # builds with under ESP-IDF; 3.3.9 is the newest 3.3.x the board manager
    # index carries. Sketches written on velxio.dev use 3.x-only APIs.
    ESP32_CORE_VERSION=3.3.9
    ESP32_VER=$(arduino-cli core list 2>/dev/null | grep esp32:esp32 | awk '{print $2}')
    # These installs must not abort the entrypoint: under `set -e` a failed
    # install would kill the script before uvicorn/nginx ever start, leaving
    # the container in a crash loop instead of serving with one board missing.
    if [ -z "$ESP32_VER" ]; then
        echo "Installing ESP32 core ${ESP32_CORE_VERSION}..."
        retry 3 arduino-cli core install esp32:esp32@${ESP32_CORE_VERSION} || echo "⚠️  esp32:esp32 failed to install after 3 attempts — ESP32 fallback compiles will fail until a restart retries it"
    elif [[ "$ESP32_VER" != ${ESP32_CORE_VERSION} ]]; then
        echo "ESP32 core is $ESP32_VER, need ${ESP32_CORE_VERSION} - reinstalling..."
        retry 3 arduino-cli core install esp32:esp32@${ESP32_CORE_VERSION} || echo "⚠️  esp32:esp32 failed to reinstall after 3 attempts — ESP32 fallback compiles will use $ESP32_VER"
    fi
fi

# Verify the expected cores actually landed. A silent miss here used to
# surface much later as a confusing "platform not installed" compile error.
MISSING_CORES=""
for core in arduino:avr rp2040:rp2040 ATTinyCore:avr; do
    arduino-cli core list 2>/dev/null | grep -q "^${core}[[:space:]]" || MISSING_CORES="$MISSING_CORES $core"
done
if [ -n "$MISSING_CORES" ]; then
    echo "⚠️  Missing Arduino cores after setup:$MISSING_CORES"
    echo "⚠️  Boards from these cores will fail to compile. This is almost always a network problem during setup; restarting the container retries the installs."
fi

# Start FastAPI backend in the background on port 8001
echo "🚀 Starting Velxio Backend..."
uvicorn app.main:app --host 127.0.0.1 --port 8001 &
UVICORN_PID=$!

# Wait for backend to be healthy before starting nginx
sleep 2

# Start Nginx in the background (not exec — we need to monitor both)
echo "🌐 Starting Nginx Web Server on port 80..."
nginx -g "daemon off;" &
NGINX_PID=$!

# Exit as soon as either process dies so Docker can restart the container.
# wait -n requires bash 4.3+ (standard on Debian Bullseye / Ubuntu 20.04+).
wait -n $UVICORN_PID $NGINX_PID
EXIT_CODE=$?

echo "⚠️  A process exited (code $EXIT_CODE) — shutting down container"
kill $UVICORN_PID $NGINX_PID 2>/dev/null || true
wait $UVICORN_PID $NGINX_PID 2>/dev/null || true
exit $EXIT_CODE
