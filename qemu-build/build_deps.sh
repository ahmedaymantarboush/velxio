#!/bin/bash
set -ex
export PATH=$HOME/.local/bin:$PATH
P=$HOME/qdeps
mkdir -p $P && cd /downloads/deps
date
[ -f $P/lib/x86_64-linux-gnu/libpixman-1.a ] || { tar xf pixman-0.43.4.tar.gz; (cd pixman-0.43.4 && meson setup build --prefix=$P --default-library=static -Dtests=disabled -Ddemos=disabled -Dgtk=disabled -Dlibpng=disabled -Dopenmp=disabled -Dloongson-mmi=disabled -Da64-neon=disabled -Dmips-dspr2=disabled && ninja -C build install); }
date
tar xf glib-2.78.6.tar.xz
(cd glib-2.78.6 && meson setup build --prefix=$P --libdir=lib --default-library=static -Dtests=false -Dlibmount=disabled -Dselinux=disabled -Dnls=disabled -Dman=false -Dglib_debug=disabled -Dsysprof=disabled -Dxattr=false -Dlibelf=disabled && ninja -C build install)
date
for u in https://gnupg.org/ftp/gcrypt/libgpg-error/libgpg-error-1.47.tar.bz2 https://gnupg.org/ftp/gcrypt/libgcrypt/libgcrypt-1.10.3.tar.bz2; do [ -f $(basename $u) ] || curl -sSL -m 120 -O $u; done
tar xf libgpg-error-1.47.tar.bz2 && (cd libgpg-error-1.47 && ./configure --prefix=$P --disable-shared --enable-static --with-pic --disable-doc --disable-tests --disable-nls --disable-languages && make -j2 && make install)
tar xf libgcrypt-1.10.3.tar.bz2 && (cd libgcrypt-1.10.3 && ./configure --prefix=$P --disable-shared --enable-static --with-pic --disable-doc --with-libgpg-error-prefix=$P && make -j2 && make install)
date
echo DEPS_DONE
