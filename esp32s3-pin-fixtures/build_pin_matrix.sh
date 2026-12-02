#!/bin/bash
# Usage: . $IDF_PATH/export.sh ; ./build_pin_matrix.sh [esp32s3|esp32|esp32s3octal]
#   -> out/pin_matrix_<target>.{elf,app.bin,flash.bin}
set -e
cd "$(dirname "$0")"; mkdir -p out logs
VAR="${1:-esp32s3}"
case "$VAR" in
  esp32s3octal) TGT=esp32s3; DEFAULTS="sdkconfig.defaults;sdkconfig.defaults.s3octal";;
  *)           TGT="$VAR";   DEFAULTS="sdkconfig.defaults";;
esac
rm -rf "pin_matrix/build-$VAR"
rm -f pin_matrix/sdkconfig   # idf.py set-target drops this; it would leak octal config into the next plain build
( cd pin_matrix && idf.py -B "build-$VAR" -DSDKCONFIG_DEFAULTS="$DEFAULTS" set-target "$TGT" && idf.py -B "build-$VAR" build ) 2>&1 | tee "logs/pin_matrix_$VAR.compile.log"
cp "pin_matrix/build-$VAR/pin_matrix.elf" "out/pin_matrix_$VAR.elf"
cp "pin_matrix/build-$VAR/pin_matrix.bin" "out/pin_matrix_$VAR.app.bin"
( cd "pin_matrix/build-$VAR" && esptool.py --chip "$TGT" merge_bin --fill-flash-size 4MB -o "../../out/pin_matrix_$VAR.flash.bin" --flash_mode dio --flash_size 4MB @flash_args )
