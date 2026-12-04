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
# Patches: qemu-patches/ applied by default (QEMU_PATCHES="a b" overrides, QEMU_PATCHES=none = stock).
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
    DEFAULT_URL="https://github.com/ahmedaymantarboush/velxio/releases/download/qemu-1.2.12-i2c1-r4/qemu-src.tar.gz"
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
# Which patch set to apply.
#   release (default): exactly the eight patches the published release
#     qemu-1.2.12-i2c1-r4 applies (qemu-patches/README.md, and the same list the
#     release workflow builds). A source build made with this set gives the same
#     emulator the pinned prebuilt library is built from.
#   legacy: the earlier combined build: the series-B S3 I2C model plus the extra
#     S3 fixes (160 MHz CPU clock, LEDC pad edges, pad-edge opt-in, GPSPI/input/
#     RMT-touch). It does NOT match the release: it adds devices the release does
#     not have and it leaves 0009 out. Opt-in only.
# QEMU_PATCHES="a b" replaces the list; QEMU_PATCHES=none builds the stock source.
PD="$ROOT/qemu-patches"
case "${QEMU_PATCH_SET:-release}" in
  release)
    PATCHES_RELEASE="$PD/0005-esp32s3-spimem-psram-bounds.patch $PD/0009-esp32s3-i2c1-controller.patch $(ls "$PD"/i2s-device/0001-*.patch "$PD"/i2s-device/0002-*.patch) $PD/0001-esp32s3-i2s-wiring.patch $(ls "$PD"/lcd-cam/0001-*.patch "$PD"/lcd-cam/0002-*.patch) $PD/0010-esp32s3-wifi-mac.patch"
    OVERLAY_DIRS="lcd-cam i2s-device"
    DEFAULT_PATCHES="$PATCHES_RELEASE"
    DEFAULT_LATE_PATCHES=""
    ;;
  legacy)
    DEFAULT_PATCHES="$(ls "$PD"/i2s-device/0001-*.patch "$PD"/i2s-device/0002-*.patch) $PD/0001-esp32s3-i2s-wiring.patch $(ls "$PD"/lcd-cam/0001-*.patch "$PD"/lcd-cam/0002-*.patch) $(ls "$PD"/s3-i2c/0001-*.patch)"
    # Applied AFTER the src/ overlay below: 0004 edits esp32s3_i2c.c, which the s3-i2c/src overlay would overwrite.
    DEFAULT_LATE_PATCHES="$PD/0002-esp32s3-cpu-clock-160mhz.patch $PD/0003-ledc-pad-edges-opt-in.patch $PD/0004-s3-i2c-pad-edges-opt-in.patch $PD/0005-esp32s3-spimem-psram-bounds.patch"
    # 0006-0008 are later fixes (S3 SPI, input pulls, RMT/touch); apply in number order. Skip any that is absent.
    for p in "$PD"/0006-esp32s3-gpspi-trans-done-irq.patch "$PD"/0007-esp32-input-pull-reads.patch "$PD"/0008-esp32s3-rmt-touch.patch; do
      [ ! -f "$p" ] || DEFAULT_LATE_PATCHES="$DEFAULT_LATE_PATCHES $p"
    done
    OVERLAY_DIRS="lcd-cam s3-i2c i2s-device"
    ;;
  *) die "QEMU_PATCH_SET must be release or legacy (got '$QEMU_PATCH_SET')" ;;
esac
LATE_PATCHES="${QEMU_LATE_PATCHES:-$DEFAULT_LATE_PATCHES}"
[ "${QEMU_PATCHES:-}" != none ] || LATE_PATCHES=none
PATCHES="${QEMU_PATCHES:-$DEFAULT_PATCHES}"
if [ "$PATCHES" != none ] && [ ! -f "$SRC/.velxio-patched" ]; then
  say "Applying $(echo $PATCHES | wc -w | tr -d ' ') patches (set: ${QEMU_PATCH_SET:-release})"
  for p in $PATCHES; do
    ( cd "$SRC" && patch -p1 -s --no-backup-if-mismatch < "$p" ) || die "patch failed: $p (use a clean source tree or QEMU_PATCHES=none)"
  done
  # The patches are regenerated from their src/ trees, so copying src/ over the
  # result is a no-op that keeps src/ the truth.
  for d in $OVERLAY_DIRS; do [ -d "$PD/$d/src" ] && cp -R "$PD/$d/src/." "$SRC/"; done
  if [ "$LATE_PATCHES" != none ]; then
    for p in $LATE_PATCHES; do
      ( cd "$SRC" && patch -p1 -s --no-backup-if-mismatch < "$p" ) || die "patch failed: $p"
    done
  fi
  touch "$SRC/.velxio-patched"
fi

# 3. build
BUILD_START="$(mktemp "${TMPDIR:-/tmp}/velxio-build-start.XXXXXX")"
say "Building (this is the slow part)..."
( cd "$SRC" && bash build_libqemu-esp32.sh )

# 4. install into prebuilt/qemu
# Accept .so and .dylib (the Mac build may name it either way). A library that is missing or
# older than this build's start is an error: copying nothing would leave the previous
# (possibly pre-fix) library in place while the script looks successful.
case "$OS" in Darwin) EXT=dylib;; *) EXT=so;; esac
sha_of() { if command -v sha256sum >/dev/null; then sha256sum "$1" | cut -d' ' -f1; else shasum -a 256 "$1" | cut -d' ' -f1; fi; }
for n in xtensa riscv32; do
  f="$(find "$SRC" \( -name "libqemu-$n.so" -o -name "libqemu-$n.dylib" \) -type f -newer "$BUILD_START" -print -quit)"
  if [ -z "$f" ]; then
    if [ "$n" = xtensa ]; then
      rm -f "$BUILD_START"
      die "libqemu-xtensa was not produced by this build (no .so/.dylib newer than the build start under $SRC). The old library in $OUT was NOT replaced. Check the build output above."
    fi
    say "warning: libqemu-$n was not produced by this build; the old one (if any) is unchanged"; continue
  fi
  cp "$f" "$OUT/libqemu-$n.$EXT"
  say "installed libqemu-$n.$EXT  $(wc -c < "$OUT/libqemu-$n.$EXT" | tr -d ' ') bytes  sha256 $(sha_of "$OUT/libqemu-$n.$EXT")"
done
rm -f "$BUILD_START"
say "Done: $(ls "$OUT" | tr '\n' ' ')"
