#!/bin/bash
# Usage: . $IDF_PATH/export.sh ; ./build_ledc_motor.sh   -> out/ledc_motor.{elf,app.bin,flash.bin}, logs/ledc_motor.compile.log
set -e
cd "$(dirname "$0")"; mkdir -p out logs
rm -rf ledc_motor/build ledc_motor/sdkconfig
( cd ledc_motor && idf.py -B build set-target esp32s3 && idf.py -B build build ) 2>&1 | tee logs/ledc_motor.compile.log
cp ledc_motor/build/ledc_motor.elf out/ledc_motor.elf
cp ledc_motor/build/ledc_motor.bin out/ledc_motor.app.bin
( cd ledc_motor/build && esptool.py --chip esp32s3 merge_bin --fill-flash-size 4MB -o ../../out/ledc_motor.flash.bin --flash_mode dio --flash_size 4MB @flash_args )
