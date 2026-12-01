#!/bin/bash
# usage: build2.sh <name> <dir>   (IDF exported). Output out/<name>.{elf,app.bin,flash.bin}
set -e
cd "$(dirname "$0")"; mkdir -p out logs
n=$1; d=$2; proj=$(basename $d)
rm -rf $d/build $d/sdkconfig
if [ -n "$3" ]; then echo "$3" > /tmp/ov_$n.defaults; else : > /tmp/ov_$n.defaults; fi
( cd $d && idf.py -B build -DSDKCONFIG_DEFAULTS="sdkconfig.defaults;/tmp/ov_$n.defaults" set-target esp32s3 && idf.py -B build build ) 2>&1 | tee logs/$n.compile.log | tail -5
cp $d/build/$proj.elf out/$n.elf; cp $d/build/$proj.bin out/$n.app.bin
( cd $d/build && esptool.py --chip esp32s3 merge_bin --fill-flash-size 4MB -o ../../out/$n.flash.bin --flash_mode dio --flash_size 4MB @flash_args )
