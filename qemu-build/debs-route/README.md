# No-root build via .deb extraction (alternative to build_deps.sh)

`build-libqemu-xtensa-noroot.sh` builds `libqemu-xtensa.so` from the Velxio QEMU
source archive without root, pip meson/ninja, or building glib/pixman from source.
It fetches dev packages with apt using private state dirs, unpacks them with
`dpkg -x` into `$WORK/prefix`, and uses the meson wheel bundled in the QEMU tree.

    VELXIO_LICENSE_KEY=... ./build-libqemu-xtensa-noroot.sh
    PATCHES="/path/0001.patch /path/0002.patch" ...   # optional, applied with patch -p1

Timings (1 vCPU, 2 GB, ninja -j1): source 4 s, debs 6 s, configure 23 s,
ninja ~5 min for 1279 steps, relink 2 s.

Gotchas found: `--disable-pie` is needed (the vendor script's `--disable-*` loop is empty on
QEMU 9.2, so objects are PIE and the .so relink fails with R_X86_64_TPOFF32); the deb static
archives are not -fPIC so the relink uses the shared libs; the resulting .so needs glib,
pixman, fdt, slirp, gcrypt at runtime (LD_LIBRARY_PATH to the prefix, or system packages).
