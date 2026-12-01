# Hand-assembled ATmega328P programs (no avr-gcc in the sandbox). Opcodes are encoded by hand, see comments.
def ihex(words, name):
    data = b''.join(w.to_bytes(2, 'little') for w in words)
    out = []
    for i in range(0, len(data), 16):
        c = data[i:i+16]; rec = [len(c), (i >> 8) & 255, i & 255, 0] + list(c)
        out.append(':' + ''.join(f'{b:02X}' for b in rec) + f'{(-sum(rec)) & 255:02X}')
    out.append(':00000001FF')
    open(f'projects/{name}.hex', 'w').write('\n'.join(out) + '\n')
SBI = lambda a, b: 0x9A00 | (a << 3) | b   # SBI A,b
CBI = lambda a, b: 0x9800 | (a << 3) | b   # CBI A,b
DDRB, PORTB = 0x04, 0x05
# 1) D8 (PB0) goes high once and stays: RC step input
ihex([SBI(DDRB, 0), SBI(PORTB, 0), 0xCFFF], 'avr-d8-high')   # RJMP .-2
# 2) D8 square wave, each half = 65536 * (SBIW 2 + BRNE 2) cycles, ~32.768 ms period
LDI24, LDI25, SBIW, BRNE = 0xE080, 0xE090, 0x9701, 0xF7F1     # LDI r24,0 / LDI r25,0 / SBIW r24,1 / BRNE .-2
ihex([SBI(DDRB, 0), SBI(PORTB, 0), LDI24, LDI25, SBIW, BRNE, CBI(PORTB, 0), LDI24, LDI25, SBIW, BRNE, 0xCFF5], 'avr-d8-toggle')
