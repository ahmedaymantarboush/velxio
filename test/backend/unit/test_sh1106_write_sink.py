"""
test_sh1106_write_sink.py: the QEMU-side twin of the SH1106 part.

The part (frontend/src/simulation/parts/Sh1106Part.ts) files an
`i2c-write-sink` record, so on an ESP32-S3 the worker's I2CWriteSink is the
SH1106 on the bus: it ACKs the address (0x3C, or 0x3D with SA0 high) and every
byte of a write phase, echoes each phase as an i2c_transaction carrying the
control bytes and data untouched, and has nothing to say on a read. The tab
draws from the echo.

Driven directly, as test_i2c_write_sink.py does, with the byte stream an
Adafruit_SH1106G / U8g2 begin() and display() send.
"""
from __future__ import annotations

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent.parent.parent.parent / 'backend'))

from app.services.esp32_i2c_slaves import (  # noqa: E402
    I2C_FINISH,
    I2C_READ,
    I2C_START_RECV,
    I2C_START_SEND,
    I2C_WRITE,
    I2CWriteSink,
)

# Adafruit_SH110X init for the 128x64 SH1106G, as sent by begin(): every
# command is its own transaction behind control byte 0x00.
INIT = [0xAE, 0xD5, 0x80, 0xA8, 0x3F, 0xD3, 0x00, 0x40, 0xAD, 0x8B, 0xA1, 0xC8,
        0xDA, 0x12, 0x81, 0x80, 0xD9, 0x22, 0xDB, 0x35, 0xA4, 0xA6, 0xAF]


def w(byte: int) -> int:
    return ((byte & 0xFF) << 8) | I2C_WRITE


def write(sink: I2CWriteSink, *data: int) -> None:
    sink.handle_event(I2C_START_SEND)
    for b in data:
        assert sink.handle_event(w(b)) == 0  # every byte ACKed
    sink.handle_event(I2C_FINISH)


def sh1106(emitted: list, owner: str = 'oled1', addr: int = 0x3C) -> I2CWriteSink:
    return I2CWriteSink.from_record(
        'i2c-write-sink', {'addr': addr, 'owner': owner}, emitted.append)


class TestSh1106Sink:
    def test_the_record_places_it_at_the_address_the_part_filed(self):
        out: list = []
        assert sh1106(out).addr == 0x3C
        assert sh1106(out, addr=0x3D).addr == 0x3D

    def test_each_init_command_is_echoed_whole_with_its_control_byte_and_owner(self):
        out: list = []
        sink = sh1106(out)
        for c in INIT:
            write(sink, 0x00, c)
        assert [m['data'] for m in out] == [[0x00, c] for c in INIT]
        assert all(m['type'] == 'i2c_transaction' and m['addr'] == 0x3C and m['owner'] == 'oled1' for m in out)

    def test_a_page_of_pixels_arrives_in_order_in_chunks(self):
        out: list = []
        sink = sh1106(out)
        write(sink, 0x00, 0xB1)
        write(sink, 0x00, 0x02)  # the 2 column offset: lower nibble
        write(sink, 0x00, 0x10)
        page = list(range(128))
        for i in range(0, 128, 16):
            write(sink, 0x40, *page[i:i + 16])
        data = [b for m in out[3:] for b in m['data'][1:]]
        assert data == page
        assert all(m['data'][0] == 0x40 for m in out[3:])

    def test_a_read_has_no_answer_and_leaves_the_stream_alone(self):
        out: list = []
        sink = sh1106(out)
        sink.handle_event(I2C_START_RECV)
        assert sink.handle_event(I2C_READ) == 0xFF  # write-only on QEMU
        sink.handle_event(I2C_FINISH)
        assert out == []

    def test_two_panels_keep_their_own_stream(self):
        out: list = []
        a, b = sh1106(out, 'a', 0x3C), sh1106(out, 'b', 0x3D)
        write(a, 0x00, 0xAF)
        write(b, 0x00, 0xAE)
        assert [(m['owner'], m['addr'], m['data']) for m in out] == [
            ('a', 0x3C, [0x00, 0xAF]), ('b', 0x3D, [0x00, 0xAE])]
