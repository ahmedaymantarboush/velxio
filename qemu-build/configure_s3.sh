#!/bin/bash
# Reproducible QEMU xtensa configure used for the Velxio I2S work (no root).
# Needs: ~/qdeps from build_deps.sh (static glib 2.78.6, pixman 0.43.4, libgcrypt 1.10.3), pip meson+ninja.
cd "$1/build" || exit 1
export PATH=$HOME/.local/bin:$PATH
export PKG_CONFIG_PATH=$HOME/qdeps/lib/pkgconfig:$HOME/qdeps/lib/x86_64-linux-gnu/pkgconfig
FLAGS=$(../configure --help | perl -ne 'print if s/^  ([a-z][\w-]*) .*/\1/' | tail -n +2 | awk '{print "--disable-"$1}' ORS=' ' | sed 's/--disable-slirp //')
../configure --target-list=xtensa-softmmu \
  --extra-cflags="-fPIC -DESP32_PICSIMLAB_SOFT_CACHE=1 -I$HOME/qdeps/include" \
  --extra-ldflags="-L$HOME/qdeps/lib" $FLAGS \
  --enable-tcg --enable-system --disable-werror --enable-gcrypt --enable-slirp \
  --disable-docs --disable-tools --disable-guest-agent --disable-debug-info
