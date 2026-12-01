#!/usr/bin/env python3
"""Boot a fixture flash image through esp32_worker.py; print events. Usage: run_fw.py FLASH [seconds] [stdin-cmd-json ...]"""
import sys, json, base64, subprocess, time, os, threading
flash, secs = sys.argv[1], float(sys.argv[2]) if len(sys.argv) > 2 else 20
cmds = sys.argv[3:]
here = os.path.dirname(os.path.abspath(__file__))
repo = os.path.expanduser('~/w/velxio/backend')
cfg = {'lib_path': here + '/libqemu-xtensa.so', 'machine': 'esp32s3-picsimlab',
       'firmware_b64': base64.b64encode(open(flash, 'rb').read()).decode()}
env = dict(os.environ, PYTHONPATH=repo)
p = subprocess.Popen([sys.executable, repo + '/app/services/' + os.environ.get('WORKER','esp32_worker.py') + ''], stdin=subprocess.PIPE,
                     stdout=subprocess.PIPE, stderr=subprocess.STDOUT, env=env, text=True, bufsize=1)
p.stdin.write(json.dumps(cfg) + '\n'); p.stdin.flush()
out = []
import math, struct
phase=[0]
def feed(j):
    n=int(j['frames']); ch=int(j['channels']); vals=[]
    for i in range(n):
        v=int(0x300000*math.sin(2*math.pi*1000*(phase[0]+i)/j['rate']))<<8   # 24-bit sample left-justified in int32
        vals += [v]*ch
    phase[0]+=n
    raw=struct.pack('<%di'%len(vals),*vals)
    try:
        p.stdin.write(json.dumps({'cmd':'i2s_rx','port':j['port'],'rate':j['rate'],'channels':ch,'pcm':base64.b64encode(raw).decode()})+'\n'); p.stdin.flush()
    except Exception: pass
def rd():
    for l in p.stdout:
        out.append((time.time(), l.rstrip()))
        if os.environ.get('FEED_RX') and '"i2s_rx_request"' in l:
            try: feed(json.loads(l))
            except Exception as e: out.append((time.time(), 'feed err %s'%e))
t = threading.Thread(target=rd, daemon=True); t.start()
t0 = time.time()
for c in cmds:
    time.sleep(0 if os.environ.get('EARLY') else secs / 3); p.stdin.write(c + '\n'); p.stdin.flush()
while time.time() - t0 < secs and p.poll() is None: time.sleep(0.2)
try: p.stdin.write('{"cmd":"stop"}\n'); p.stdin.flush()
except Exception: pass
time.sleep(1); p.kill()
uart = b''
for ts, l in out:
    try: j = json.loads(l)
    except Exception: print(f'{ts-t0:6.1f} RAW {l[:200]}'); continue
    if j.get('type') == 'uart_tx': uart += bytes([j['byte']]); continue
    if j.get('type') in ('gpio_change','gpio_dir','gpio_pull'): continue
    if 'pcm' in j: j['pcm']=j['pcm'][:24]+'...'
    s = json.dumps(j); print(f'{ts-t0:6.1f} {s[:220]}')
print('--- UART0 ---'); print(uart.decode('latin1'))
