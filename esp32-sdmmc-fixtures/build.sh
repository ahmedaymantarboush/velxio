#!/usr/bin/env bash
# Build sdmmc_fat for esp32 and esp32s3 (ESP-IDF v5.3.6). Output in out/.
set -e
here=$(cd "$(dirname "$0")" && pwd)
mkdir -p "$here/out"
for t in esp32 esp32s3; do
  d=/tmp/sdf_build_$t
  rm -rf $d; mkdir -p $d
  cp -r "$here/sdmmc_fat" $d/p
  (cd $d/p && idf.py set-target $t >/dev/null && idf.py build > "$here/out/$t.compile.log" 2>&1)
  (cd $d/p/build && esptool.py --chip $t merge_bin --fill-flash-size 4MB -o "$here/out/sdmmc_fat_$t.flash.bin" @flash_args >/dev/null)
  cp $d/p/build/sdmmc_fat.elf "$here/out/sdmmc_fat_$t.elf"
  echo "built $t"
done
