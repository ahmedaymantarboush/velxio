#!/bin/bash
# Usage: . $IDF_PATH/export.sh ; ./build_pin_matrix.sh [esp32s3|esp32]
#   -> out/pin_matrix_<target>.{elf,app.bin,flash.bin}
set -e
cd "$(dirname "$0")"; mkdir -p out logs
TGT="${1:-esp32s3}"
rm -rf "pin_matrix/build-$TGT"
( cd pin_matrix && idf.py -B "build-$TGT" -DSDKCONFIG_DEFAULTS=sdkconfig.defaults set-target "$TGT" && idf.py -B "build-$TGT" build ) 2>&1 | tee "logs/pin_matrix_$TGT.compile.log"
cp "pin_matrix/build-$TGT/pin_matrix.elf" "out/pin_matrix_$TGT.elf"
cp "pin_matrix/build-$TGT/pin_matrix.bin" "out/pin_matrix_$TGT.app.bin"
( cd "pin_matrix/build-$TGT" && esptool.py --chip "$TGT" merge_bin --fill-flash-size 4MB -o "../../out/pin_matrix_$TGT.flash.bin" --flash_mode dio --flash_size 4MB @flash_args )
