#!/bin/bash
# Link qemu-system-xtensa and libqemu-xtensa.so in the build tree.
# Meson caches the libgcrypt pkg-config result, so -lgpg-error has to be added
# to the generated response file each time ninja regenerates it.
set -u
BUILD=${BUILD:-build}
export PATH=$HOME/.local/bin:$PATH
cd "$BUILD" || exit 1
ninja -j2 qemu-system-xtensa >/tmp/link_ninja.log 2>&1
if [ ! -x qemu-system-xtensa ]; then
  sed -i 's#libgcrypt.a -lrt#libgcrypt.a -lgpg-error -lrt#' qemu-system-xtensa.rsp
  cc -m64 @qemu-system-xtensa.rsp || exit 1
fi
sed -e 's#^ -o qemu-system-xtensa # -o libqemu-xtensa.so -shared #' \
    -e 's#qemu-system-xtensa.p/system_main.c.o ##' qemu-system-xtensa.rsp > libqemu.rsp
cc -m64 @libqemu.rsp || exit 1
ls -l qemu-system-xtensa libqemu-xtensa.so
