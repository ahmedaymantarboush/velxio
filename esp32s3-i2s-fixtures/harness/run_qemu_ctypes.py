import ctypes, sys, os, threading, time, math, tempfile, shutil
fw, secs = sys.argv[1], float(sys.argv[2])
lib = ctypes.CDLL(os.path.abspath('libqemu-xtensa.so'))
W=ctypes.CFUNCTYPE(None,ctypes.c_int,ctypes.c_int); I2C=ctypes.CFUNCTYPE(ctypes.c_int,ctypes.c_uint8,ctypes.c_uint8,ctypes.c_uint16)
SPI=ctypes.CFUNCTYPE(ctypes.c_uint8,ctypes.c_uint8,ctypes.c_uint16); UT=ctypes.CFUNCTYPE(None,ctypes.c_uint8,ctypes.c_uint8)
RMT=ctypes.CFUNCTYPE(None,ctypes.c_uint8,ctypes.c_uint32,ctypes.c_uint32); GM=ctypes.CFUNCTYPE(None,ctypes.c_int,ctypes.c_int)
SB=ctypes.CFUNCTYPE(None,ctypes.c_uint8,ctypes.POINTER(ctypes.c_uint8),ctypes.c_int)
TX=ctypes.CFUNCTYPE(None,ctypes.c_uint8,ctypes.c_uint8,ctypes.c_uint8,ctypes.c_uint32,ctypes.POINTER(ctypes.c_int32),ctypes.c_int)
RX=ctypes.CFUNCTYPE(ctypes.c_int,ctypes.c_uint8,ctypes.c_uint8,ctypes.c_uint8,ctypes.c_uint32,ctypes.POINTER(ctypes.c_int32),ctypes.c_int)
class CB(ctypes.Structure):
    _fields_=[('wp',W),('dp',W),('i2c',I2C),('spi',SPI),('uart',UT),('pinmap',ctypes.c_void_p),('rmt',RMT),('gm',GM),('sb',SB),('i2s_tx',TX),('i2s_rx',RX)]
uart=bytearray(); st={'tx_calls':0,'tx_frames':0,'rx_calls':0,'rx_frames':0,'first_tx':None,'fmt':set(),'pos':0}
def on_uart(i,b): uart.append(b)
def on_tx(port,bits,ch,rate,data,n):
    if len(st.setdefault('L',[]))<48000:
        for i in range(n):
            st['L'].append(data[i*ch]); st.setdefault('R',[]).append(data[i*ch+1] if ch>1 else 0)
    st['tx_calls']+=1; st['tx_frames']+=n; st['fmt'].add((port,bits,ch,rate))
    if st['first_tx'] is None and n>=2: st['first_tx']=[data[i] for i in range(min(2*ch,8))]
    if st.get('last') is None or st['tx_calls']%200==0: st['last']=[data[i] for i in range(min(n*ch,8))]
def on_rx(port,bits,ch,rate,out,n):
    st['rx_calls']+=1; st['rx_frames']+=n; st['fmt'].add(('rx',port,bits,ch,rate))
    for i in range(n*ch):
        out[i]=int(3000000*math.sin(2*math.pi*1000*st['pos']/rate))<<(0)  # 24-bit amplitude, left-justified at `bits` handled by QEMU contract
        if i%ch==ch-1: st['pos']+=1
    return n
ov={'bank':0,'ptr':0,'n':0,'regs':{(1,0x0A):0x26,(1,0x0B):0x42,(1,0x1C):0x7F,(1,0x1D):0xA2}}
def on_i2c(bus,addr,ev):
    if ov.setdefault('cnt',0)<60: ov['cnt']+=1; sys.stderr.write('I2C bus=%d addr=%#x ev=%#x\n'%(bus,addr,ev))
    if addr!=0x30: return 1 if (ev&0xFF) in (0,1) else 0
    op=ev&0xFF; d=(ev>>8)&0xFF
    if op==1: ov['n']=0; return 0
    if op==5:
        if ov['n']==0: ov['ptr']=d
        else:
            if ov['ptr']==0xFF: ov['bank']=d&1
            else: ov['regs'][(ov['bank'],ov['ptr'])]=d
        ov['n']+=1; return 0
    if op==6: return ov['regs'].get((ov['bank'],ov['ptr']),0)
    return 0
pm=(ctypes.c_int16*65)(64,*range(64))
cb=CB(W(lambda a,b:None),W(lambda a,b:None),I2C(on_i2c),SPI(lambda a,b:0),UT(on_uart),ctypes.cast(pm,ctypes.c_void_p).value,RMT(lambda a,b,c:None),GM(lambda a,b:None),SB(lambda a,b,c:None),TX(on_tx),RX(on_rx))
lib.qemu_picsimlab_register_callbacks(ctypes.byref(cb))
args=[b'qemu',b'-M',b'esp32s3-picsimlab',b'-nographic',b'-L',os.getcwd().encode(),b'-drive',f'file={fw},if=mtd,format=raw'.encode()]
argv=(ctypes.c_char_p*len(args))(*args)
done=threading.Event()
def t():
    lib.qemu_init(len(args),argv,None); done.set(); lib.qemu_main_loop()
threading.Thread(target=t,daemon=True).start()
done.wait(30)
lock=lib.bql_lock_impl
unl=lib.bql_unlock
if os.environ.get('JPEG'):
    jp=open(os.environ['JPEG'],'rb').read()
    lib.velxio_push_camera_frame.argtypes=[ctypes.c_char_p,ctypes.c_size_t]
    t0=time.time()
    while time.time()-t0<secs:
        time.sleep(1.0)
        try:
            if lock: lock.argtypes=[ctypes.c_char_p,ctypes.c_int]; lock(b'h',0)
            lib.velxio_push_camera_frame(jp,len(jp))
        finally:
            if unl: unl()
else: time.sleep(secs)
def ana(x):
    if len(x)<100: return None
    mx=max(x); mn=min(x); zc=sum(1 for a,b in zip(x,x[1:]) if a<0<=b)
    return dict(n=len(x),min=mn,max=mx,pos_zero_cross=zc)
sys.stderr.write('ANALYSIS L=%r R=%r\n'%(ana(st.get('L',[])),ana(st.get('R',[]))))
sys.stderr.write('UART>>>\n'+bytes(uart).decode('latin1')[-3500:]+'\n<<<\n')
import json; json.dump({'L':st.get('L',[]),'R':st.get('R',[])},open('dump.json','w')); st.pop('L',None); st.pop('R',None)
sys.stderr.write(repr({k:(sorted(v,key=str) if isinstance(v,set) else v) for k,v in st.items()})+'\n')
os._exit(0)
