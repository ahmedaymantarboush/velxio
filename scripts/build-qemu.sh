#!/usr/bin/env bash
# Build the patched libqemu (Xtensa + RISC-V) from source into prebuilt/qemu/.
# Used by run.sh on macOS and non-x86_64 Linux, where no prebuilt asset exists.
# Follows docs/BUILD-QEMU.md; the build itself is the script shipped inside the
# QEMU source archive (build_libqemu-esp32.sh), not a hand-written configure line.
#
# QEMU source, first match wins:
#   QEMU_SRC_DIR=/path/to/velxio-qemu-<commit>   an unpacked source tree
#   QEMU_SRC_URL=https://.../qemu-source.tar.gz  a tarball you host (QEMU_SRC_SHA256 optional)
#   (default, keyless)                            this fork's release asset qemu-source-31ac3334.tar.gz (sha256 checked)
#   VELXIO_LICENSE_KEY=...                        velxio.dev source archive qemu-source-31ac3334 (alternative)
# Optional: QEMU_PATCHES="a.patch b.patch" (git apply, e.g. qemu-patches/*.patch)
#
# Time: roughly 15-40 min on a recent Mac (1279 build steps; 5 min per vCPU-hour
# on the 1-CPU Linux sandbox that verified the Linux recipe). Needs ~3 GB disk.
# STATUS: the macOS path follows the documented recipe but is UNTESTED.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OUT="$ROOT/prebuilt/qemu"; WORK="${QEMU_BUILD_DIR:-$ROOT/.qemu-build}"
SRC_ID=31ac3334
SRC_SHA=3e539ff1101e4859220e5f684cb9b5be9eb48d6477f2ba0467d63e400043db56
OS="$(uname -s)"
say() { printf '[build-qemu] %s\n' "$*"; }
die() { printf '[build-qemu] error: %s\n' "$*" >&2; exit 1; }
mkdir -p "$OUT" "$WORK"

# 1. dependencies
case "$OS" in
  Darwin)
    command -v brew >/dev/null || die "Homebrew is required (https://brew.sh)."
    say "Installing build deps with Homebrew"
    brew install gnu-sed coreutils ninja pkg-config meson glib pixman libgcrypt libslirp dtc wget
    python3 -m pip install --user --break-system-packages distlib tomli 2>/dev/null || python3 -m pip install --user distlib tomli
    export PYTHONPATH="$(python3 -c 'import site; print(site.getusersitepackages())')${PYTHONPATH:+:$PYTHONPATH}"
    export PATH="$(brew --prefix gnu-sed)/libexec/gnubin:$(brew --prefix coreutils)/libexec/gnubin:$PATH"
    export OBJC=clang OBJCXX=clang++ ;;
  Linux)
    if command -v apt-get >/dev/null; then
      say "Installing build deps (sudo apt-get)"
      sudo apt-get update && sudo apt-get install -y --no-install-recommends build-essential git wget curl python3-pip python3-setuptools ninja-build pkg-config flex bison libglib2.0-dev libgcrypt-dev libslirp-dev libpixman-1-dev libfdt-dev zlib1g-dev
      python3 -m pip install --user meson==1.2.3 tomli distlib
      LIBDIR=$(dpkg-architecture -q DEB_HOST_MULTIARCH); [ -f /usr/lib/$LIBDIR/libiconv.a ] || sudo ar rcs /usr/lib/$LIBDIR/libiconv.a
    else say "Non-apt Linux: install glib, pixman, libgcrypt, libslirp, libfdt, ninja, meson (docs/BUILD-QEMU.md) first."; fi ;;
  *) die "On Windows build inside MSYS2 MINGW64 with build_libqemu-esp32-win.sh from the source archive (docs/BUILD-QEMU.md)." ;;
esac

# 2. source
if [ -n "${QEMU_SRC_DIR:-}" ]; then SRC="$QEMU_SRC_DIR"
else
  SRC="$WORK/src"; 
  if [ ! -d "$SRC" ]; then
    mkdir -p "$SRC"; tgz="$WORK/qemu-src.tgz"
    DEFAULT_URL="https://github.com/ahmedaymantarboush/velxio/releases/download/qemu-assets-linux-x86_64-5574f436/qemu-source-$SRC_ID.tar.gz"
    if [ -n "${QEMU_SRC_URL:-}" ]; then
      curl -fL "$QEMU_SRC_URL" -o "$tgz"
      [ -z "${QEMU_SRC_SHA256:-}" ] || echo "$QEMU_SRC_SHA256  $tgz" | shasum -a 256 -c -
    else
      if ! curl -fL "$DEFAULT_URL" -o "$tgz"; then
        [ -n "${VELXIO_LICENSE_KEY:-}" ] || die "Could not download the QEMU source. Set QEMU_SRC_URL or QEMU_SRC_DIR."
        curl -fL "https://velxio.dev/api/pro/license/downloads/qemu-source-$SRC_ID?key=$VELXIO_LICENSE_KEY" -o "$tgz"
      fi
      echo "$SRC_SHA  $tgz" | shasum -a 256 -c -
    fi
    tar xzf "$tgz" -C "$SRC"
  fi
  SRC="$(find "$SRC" -maxdepth 2 -name build_libqemu-esp32.sh -exec dirname {} \; | head -1)"
fi
[ -f "$SRC/build_libqemu-esp32.sh" ] || die "build_libqemu-esp32.sh not found in the QEMU source."
if [ -n "${QEMU_PATCHES:-}" ]; then for p in $QEMU_PATCHES; do ( cd "$SRC" && git apply "$p" 2>/dev/null || patch -p1 < "$p" ); done; fi

# 3. build
say "Building (this is the slow part)..."
( cd "$SRC" && bash build_libqemu-esp32.sh )

# 4. install into prebuilt/qemu
case "$OS" in Darwin) EXT=dylib;; *) EXT=so;; esac
for n in xtensa riscv32; do
  f="$(find "$SRC" -name "libqemu-$n.so" -print -quit)"
  [ -n "$f" ] || { say "warning: libqemu-$n.so was not produced"; continue; }
  cp "$f" "$OUT/libqemu-$n.$EXT"
done
say "Done: $(ls "$OUT" | tr '\n' ' ')"
