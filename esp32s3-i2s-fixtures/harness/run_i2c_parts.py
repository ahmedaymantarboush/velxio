"""Run an S3 firmware in libqemu-xtensa with the project's own backend I2C slaves on the picsimlab I2C callback.
usage: run_i2c_parts.py FLASH.bin SECONDS [sh1106|pn532]   (cwd holds libqemu-xtensa.so + esp32s3_rev0_rom.bin)
SLAVES_PY=path/to/esp32_i2c_slaves.py selects the module. Prints UART, an I2C event log summary, and slave state."""
import ctypes, sys, os, threading, time, json, importlib.util, collections
fw, secs = sys.argv[1], float(sys.argv[2]); mode = sys.argv[3] if len(sys.argv) > 3 else 'sh1106'
spec = importlib.util.spec_from_file_location('esp32_i2c_slaves', os.environ['SLAVES_PY'])
S = importlib.util.module_from_spec(spec); sys.modules['esp32_i2c_slaves'] = S; spec.loader.exec_module(S)
lib = ctypes.CDLL(os.path.abspath('libqemu-xtensa.so'))
W=ctypes.CFUNCTYPE(None,ctypes.c_int,ctypes.c_int); I2C=ctypes.CFUNCTYPE(ctypes.c_int,ctypes.c_uint8,ctypes.c_uint8,ctypes.c_uint16)
SPI=ctypes.CFUNCTYPE(ctypes.c_uint8,ctypes.c_uint8,ctypes.c_uint16); UT=ctypes.CFUNCTYPE(None,ctypes.c_uint8,ctypes.c_uint8)
RMT=ctypes.CFUNCTYPE(None,ctypes.c_uint8,ctypes.c_uint32,ctypes.c_uint32); GM=ctypes.CFUNCTYPE(None,ctypes.c_int,ctypes.c_int)
SB=ctypes.CFUNCTYPE(None,ctypes.c_uint8,ctypes.POINTER(ctypes.c_uint8),ctypes.c_int)
TX=ctypes.CFUNCTYPE(None,ctypes.c_uint8,ctypes.c_uint8,ctypes.c_uint8,ctypes.c_uint32,ctypes.POINTER(ctypes.c_int32),ctypes.c_int)
RX=ctypes.CFUNCTYPE(ctypes.c_int,ctypes.c_uint8,ctypes.c_uint8,ctypes.c_uint8,ctypes.c_uint32,ctypes.POINTER(ctypes.c_int32),ctypes.c_int)
class CB(ctypes.Structure):
    _fields_=[('wp',W),('dp',W),('i2c',I2C),('spi',SPI),('uart',UT),('pinmap',ctypes.c_void_p),('rmt',RMT),('gm',GM),('sb',SB),('i2s_tx',TX),('i2s_rx',RX)]
uart=bytearray(); emitted=[]; evlog=collections.Counter(); first=[]
def on_uart(i,b):
    uart.append(b)
    if b==10: sys.stdout.write(bytes(uart).decode('latin1').splitlines()[-1]+'\n'); sys.stdout.flush()
tag=bytes.fromhex('04A1B29FD4E5F6C748000000E1103F000300FE00')
pages=['04A1B29F','D4E5F6C7','48000000','E1103F00','0300FE00']+['00000000']*130
card={'uid':'04A1B2C3D4E5F6','atqa':'4400','sak':'00','pages':pages}
sink=S.I2CWriteSink.from_record('sh1106',{'addr':0x3C},emitted.append) if mode=='sh1106' else None
pn=S.pn532_slave({'addr':0x24,'cards':[card]},emitted.append)
def on_i2c(bus,addr,ev):
    op=ev&0xFF
    evlog[(bus,addr,op)]+=1
    if len(first)<80: first.append('bus=%d addr=%#x ev=%#x'%(bus,addr,ev))
    if addr==0x3C and sink: return sink.handle_event(ev)
    if addr==0x24: return pn.handle_event(ev)
    return 1 if op in (0,1) else 0
pm=(ctypes.c_int16*65)(64,*range(64))
cb=CB(W(lambda a,b:None),W(lambda a,b:None),I2C(on_i2c),SPI(lambda a,b:0),UT(on_uart),ctypes.cast(pm,ctypes.c_void_p).value,RMT(lambda a,b,c:None),GM(lambda a,b:None),SB(lambda a,b,c:None),TX(lambda *a:None),RX(lambda *a:0))
lib.qemu_picsimlab_register_callbacks(ctypes.byref(cb))
args=[b'qemu',b'-M',b'esp32s3-picsimlab',b'-nographic',b'-L',os.getcwd().encode(),b'-drive',f'file={fw},if=mtd,format=raw'.encode()]
argv=(ctypes.c_char_p*len(args))(*args)
done=threading.Event()
def t(): lib.qemu_init(len(args),argv,None); done.set(); lib.qemu_main_loop()
threading.Thread(target=t,daemon=True).start(); done.wait(30); time.sleep(secs)
sys.stdout.write('--- I2C events (bus,addr,op)=count\n')
for k,v in sorted(evlog.items()): sys.stdout.write('%s=%d\n'%(k,v))
sys.stdout.write('--- first events\n'+'\n'.join(first[:40])+'\n--- emitted msgs: %d\n'%len(emitted))
for m in emitted[:12]:
    d=dict(m); 
    if 'data' in d and isinstance(d['data'],list): d['data']=d['data'][:12]+(['...%d bytes'%len(m['data'])] if len(m['data'])>12 else [])
    sys.stdout.write(json.dumps(d)+'\n')
sys.stdout.flush(); os._exit(0)
