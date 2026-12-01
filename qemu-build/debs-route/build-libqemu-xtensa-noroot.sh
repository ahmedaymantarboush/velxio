#!/bin/bash
# Rootless build of libqemu-xtensa.so from the Velxio QEMU source archive.
# No sudo, no pip meson/ninja, no source-built glib/pixman: dev packages are
# fetched as .deb (apt with private state dirs), extracted with dpkg -x into
# a prefix; QEMU's bundled meson wheel is used; ninja comes from a .deb.
# Needs: gcc, make, python3, perl, curl, dpkg, apt-get (no root needed), pip --user for tomli.
# Env: VELXIO_LICENSE_KEY, optional WORK (default ~/w), JOBS (default nproc)
set -euo pipefail
WORK=${WORK:-$HOME/w}; JOBS=${JOBS:-$(nproc)}
SRC_ID=31ac3334
SRC_SHA=3e539ff1101e4859220e5f684cb9b5be9eb48d6477f2ba0467d63e400043db56
P=$WORK/prefix; mkdir -p $WORK/debs $P; cd $WORK
t0=$(date +%s); lap(){ echo "[t+$(( $(date +%s)-t0 ))s] $*"; }

# 1. source
if [ ! -d src/velxio-qemu-$SRC_ID ]; then
  curl -sSf -o qemu-src.tgz "https://velxio.dev/api/pro/license/downloads/qemu-source-$SRC_ID?key=$VELXIO_LICENSE_KEY"
  echo "$SRC_SHA  qemu-src.tgz" | sha256sum -c -
  mkdir -p src && tar xzf qemu-src.tgz -C src
fi; lap source ok

# 2. dev packages as debs, no root
A=$WORK/apt; mkdir -p $A/state/lists/partial $A/cache/archives/partial
printf 'deb http://archive.ubuntu.com/ubuntu jammy main universe\ndeb http://archive.ubuntu.com/ubuntu jammy-updates main universe\n' > $A/sources.list
cat > $A/apt.conf <<C
Dir::State "$A/state"; Dir::State::status "/var/lib/dpkg/status"; Dir::Cache "$A/cache"; Dir::Etc::sourcelist "$A/sources.list"; Dir::Etc::sourceparts "/dev/null"; APT::Sandbox::User ""; Debug::NoLocking "true";
C
export APT_CONFIG=$A/apt.conf
apt-get update -qq
PK=$(apt-get install -s --no-install-recommends ninja-build libglib2.0-dev libpixman-1-dev libfdt-dev libslirp-dev libgcrypt20-dev flex bison | awk '/^Inst/{print $2}')
(cd debs && apt-get download -qq $PK)
for d in debs/*.deb; do dpkg -x $d $P; done
find $P -name '*.pc' | xargs sed -i "s|^prefix=/usr|prefix=$P/usr|;s|^libdir=/usr|libdir=$P/usr|;s|^includedir=/usr|includedir=$P/usr|;s|^exec_prefix=/usr|exec_prefix=$P/usr|;s|-I/usr/|-I$P/usr/|g"
M=$P/usr/lib/x86_64-linux-gnu
ar rcs $M/libiconv.a   # empty stub, QEMU configure adds -liconv
lap debs extracted

# 3. env
export PATH=$P/usr/bin:$PATH
export LD_LIBRARY_PATH=$M${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}
export PKG_CONFIG_PATH=$M/pkgconfig:$P/usr/share/pkgconfig
export PKG_CONFIG_SYSROOT_DIR=
export CPATH=$P/usr/include:$P/usr/include/x86_64-linux-gnu
export LIBRARY_PATH=$M
export PKG_CONFIG_LIBDIR=$M/pkgconfig:$P/usr/share/pkgconfig:/usr/lib/x86_64-linux-gnu/pkgconfig:/usr/share/pkgconfig
python3 -c 'import tomli' 2>/dev/null || python3 -m pip install -q --user tomli
python3 -c 'import distlib' 2>/dev/null || python3 -m pip install -q --user distlib

# Archives moved away by an interrupted earlier run: put them back, ninja needs them as link inputs.
[ -d $P/static-a ] && mv $P/static-a/* $M/ 2>/dev/null || true

# 4. configure + build (xtensa only; same flags as build_libqemu-esp32.sh minus riscv32 / debug-info)
cd src/velxio-qemu-$SRC_ID
for pf in ${PATCHES:-}; do patch -p1 < $pf; done
mkdir -p build; cd build
../configure --target-list=xtensa-softmmu --disable-pie \
  --extra-cflags="-fPIC -DESP32_PICSIMLAB_SOFT_CACHE=1 -I$P/usr/include -I$P/usr/include/x86_64-linux-gnu" \
  --extra-ldflags="-L$M -Wl,-rpath-link,$M" \
  --enable-tcg --enable-system --disable-werror --disable-alsa --enable-gcrypt --enable-slirp
# NOTE: --disable-pie is required: without it objects are -fPIE and the .so relink fails
# (R_X86_64_TPOFF32 against current_cpu). The vendor script's "--disable-*" loop yields an
# empty list on QEMU 9.2 (its perl regex matches nothing), so it never disables pie itself.
# Optional: apply patches before building, e.g. PATCHES="a.patch b.patch" (patch -p1).
lap configured
ninja -j$JOBS qemu-system-xtensa 2>&1 | tail -3
lap built qemu-system-xtensa

# 5. relink as .so (same technique as the vendor script, plus two fixes):
#  - the deb static archives (libpixman-1.a etc.) are not -fPIC: move them away so ld uses the .so
#  - dev .so symlinks whose runtime lib is not in the prefix dangle: point them at the system copy
#  - drop -pie (belt and braces; --disable-pie above already avoids PIE objects)
arch=xtensa; out=libqemu-$arch.so
rm -f qemu-system-$arch
ninja -v -d keeprsp qemu-system-$arch > ninja-link-$arch.log 2>&1
# Move the non-PIC static archives away only AFTER ninja has recorded the link line (ninja
# refuses to run once its input archives are gone); the relinked command uses -l<name> instead.
mkdir -p $P/static-a; for f in $M/*.a; do [ "$(basename $f)" = libiconv.a ] || mv $f $P/static-a/; done
for l in $M/*.so; do [ -e $l ] || { t=$(readlink $l); [ -e /usr/lib/x86_64-linux-gnu/$t ] && ln -sf /usr/lib/x86_64-linux-gnu/$t $M/$t; }; done
cmd=$(grep -E "^\[[0-9]+/[0-9]+\] .*-o qemu-system-$arch.*system_main" ninja-link-$arch.log | tail -1 | sed -E 's|^\[[0-9]+/[0-9]+\] *||')
cmd=$(echo "$cmd" | sed -E "s| qemu-system-$arch\.p/system_main\.c\.o||g; s| -pie | |; s|-o qemu-system-$arch([[:space:]])|-shared -o $out\1|; s|[^ ]*/prefix/usr/lib/x86_64-linux-gnu/lib([A-Za-z0-9_.+-]+)\.a|-l\1|g")
sh -c "$cmd -ggdb"
strip -o $out.stripped $out
ls -l $out $out.stripped; sha256sum $out.stripped; lap done
echo "RESULT: $PWD/$out.stripped (run with LD_LIBRARY_PATH=$M)"
