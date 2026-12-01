#!/usr/bin/env bash
# End-to-end through the real esp32_worker.py (the code path the app uses).
# usage: run_worker.sh LIBDIR MACHINE TARGET   (from repo root; LIBDIR holds libqemu-xtensa.so + ROMs)
set -e
LIBDIR=$1; M=$2; T=$3
cd "$(dirname "$0")/../../backend"
export LD_LIBRARY_PATH=$LIBDIR
python3 - "$LIBDIR" "$M" "$T" > /tmp/cfg_$T.json <<'PY'
import base64, json, sys
lib, m, t = sys.argv[1:4]
fw = base64.b64encode(open(f'../esp32-sdmmc-fixtures/out/sdmmc_fat_{t}.flash.bin', 'rb').read()).decode()
import os
sd = open(os.environ['SEED_B64']).read() if os.environ.get('SEED_B64') else base64.b64encode(bytes(16 * 1024 * 1024)).decode()
print(json.dumps({'lib_path': lib + '/libqemu-xtensa.so', 'firmware_b64': fw, 'machine': m, 'sensors': [],
                  'wifi_enabled': False, 'wifi_hostfwd_port': 0, 'sd_image_b64': sd}))
PY
(cat /tmp/cfg_$T.json; sleep ${4:-40}) | timeout $((${4:-40}+20)) python3 app/services/esp32_worker.py 2>&1 | python3 -c '
import sys, json
s = ""
for l in sys.stdin:
    try: j = json.loads(l)
    except Exception: continue
    if j.get("type") == "uart_tx": s += chr(j["byte"])
    elif j.get("type") == "sd_image":
        import base64
        d = base64.b64decode(j["b64"])
        open("/tmp/readback_%s.img" % sys.argv[1], "wb").write(d)
        s += "\nSDF_READBACK_EVENT bytes=%d has_file=%s\n" % (len(d), b"hello from velxio sd 42" in d)
print("\n".join(x for x in s.splitlines() if "SDF_" in x))' "$T"
