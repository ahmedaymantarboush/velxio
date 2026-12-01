# Building libqemu-xtensa without root (1 vCPU / 2 GB sandbox)

Verified recipe (Ubuntu 22.04, gcc 11, python 3.10, no root, no docker). QEMU is GPL-2.0;
the source is the `qemu-source-<commit>` archive from velxio.dev (see docs/BUILD-QEMU.md).

1. `pip install --user meson ninja`
2. Put the source archive contents in `<src>/` (e.g. velxio-qemu-31ac3334).
3. Download `glib-2.78.6.tar.xz` (download.gnome.org) and `pixman-0.43.4.tar.gz`
   (cairographics.org) into `/downloads/deps`, then run `build_deps.sh`
   (static glib, pixman, libgpg-error 1.47, libgcrypt 1.10.3 into `~/qdeps`; about 4 min).
   Run long jobs with `setsid nohup ... < /dev/null &`, plain `&` is killed when the shell call returns.
4. `mkdir <src>/build && ./configure_s3.sh <src>`  (xtensa-softmmu only, everything optional off,
   gcrypt and slirp ON: the ESP AES/RSA models need gcrypt and net/slirp.c needs libslirp, which
   meson fetches as a subproject). Do not use `--disable-slirp`.
5. `cd <src>/build && ninja -j2 qemu-system-xtensa`, then relink the shared library like
   `build_libqemu-esp32.sh` does (copy the link line from `ninja -v`, drop system_main.c.o,
   `-shared -o libqemu-xtensa.so`).

QEMU 9.2: a device sets its reset with `device_class_set_legacy_reset(dc, fn)`, not `dc->reset`.

## Link step: `-lgpg-error`

Building against a self-built static glib/libgcrypt, the final link fails with
`undefined reference to gpg_err_code_from_errno`: meson caches libgcrypt's
pkg-config result, so `-lgpg-error` never reaches the link line (patching
`libgcrypt.pc` after configure does not help; the cache wins).

Add it to the generated response file and link directly:

```
ninja -j2 qemu-system-xtensa        # compiles everything, fails at the link
sed -i 's#libgcrypt.a -lrt#libgcrypt.a -lgpg-error -lrt#' qemu-system-xtensa.rsp
cc -m64 @qemu-system-xtensa.rsp     # -> qemu-system-xtensa
```

The library the worker loads is the same objects without `main.c.o`, linked
shared:

```
sed -e 's#^ -o qemu-system-xtensa # -o libqemu-xtensa.so -shared #' \
    -e 's#qemu-system-xtensa.p/system_main.c.o ##' \
    qemu-system-xtensa.rsp > libqemu.rsp
cc -m64 @libqemu.rsp
```

`link_qemu.sh` in this directory does both steps.
