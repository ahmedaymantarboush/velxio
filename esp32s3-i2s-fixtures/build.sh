#!/bin/bash
# Usage: IDF_PATH=... . $IDF_PATH/export.sh ; ./build.sh   -> out/*.bin, out/*.elf, logs/*.log
set -e
cd "$(dirname "$0")"; mkdir -p out logs
build() { # name dir [extra sdkconfig line]
  rm -rf "$2/build" "$2/sdkconfig"
  [ -n "$3" ] && echo "$3" > /tmp/ov.defaults || : > /tmp/ov.defaults
  ( cd "$2" && idf.py -B build -DSDKCONFIG_DEFAULTS="sdkconfig.defaults;/tmp/ov.defaults" set-target esp32s3 && idf.py -B build build ) 2>&1 | tee logs/$1.compile.log
  cp "$2/build/$(ls $2/build | grep -m1 -E '^(i2s_tx_sine|i2s_rx_mic)\.elf$')" out/$1.elf
  cp "$2/build/$(ls $2/build | grep -m1 -E '^(i2s_tx_sine|i2s_rx_mic)\.bin$')" out/$1.app.bin
  ( cd "$2/build" && esptool.py --chip esp32s3 merge_bin --fill-flash-size 4MB -o ../../out/$1.flash.bin --flash_mode dio --flash_size 4MB @flash_args )
}
build tx_sine_16 i2s_tx_sine "CONFIG_TX_BITS_16=y"
build tx_sine_24 i2s_tx_sine "CONFIG_TX_BITS_24=y"
build tx_sine_32 i2s_tx_sine "CONFIG_TX_BITS_32=y"
build rx_mic i2s_rx_mic ""
