#!/bin/bash
# Usage: . $IDF_PATH/export.sh ; ./build_gpio_toggle.sh   -> out/gpio_toggle.{elf,app.bin,flash.bin}, logs/gpio_toggle.compile.log
set -e
cd "$(dirname "$0")"; mkdir -p out logs
rm -rf gpio_toggle/build gpio_toggle/sdkconfig
( cd gpio_toggle && idf.py -B build set-target esp32s3 && idf.py -B build build ) 2>&1 | tee logs/gpio_toggle.compile.log
cp gpio_toggle/build/gpio_toggle.elf out/gpio_toggle.elf
cp gpio_toggle/build/gpio_toggle.bin out/gpio_toggle.app.bin
( cd gpio_toggle/build && esptool.py --chip esp32s3 merge_bin --fill-flash-size 4MB -o ../../out/gpio_toggle.flash.bin --flash_mode dio --flash_size 4MB @flash_args )
