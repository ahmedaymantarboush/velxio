/**
 * OV3660 register model and host-frame path, held to esp32-camera's own OV3660
 * driver (sensors/ov3660.c, sensors/private_include/ov3660_regs.h and
 * ov3660_settings.h), which is the only public description of the part's
 * register map.
 */
import { describe, it, expect } from 'vitest';
import {
  Ov3660,
  OV3660_ADDRESS,
  PID_HIGH,
  PID_LOW,
  REG_SYSTEM_CTROL0,
} from '../simulation/ov3660/Ov3660Model';
import {
  injectFrame,
  hasCameraSink,
  OV3660_MAX_FRAME_BYTES,
  sensorFrameSize,
} from '../simulation/ov3660/Ov3660Camera';

/** SCCB_Write16: [addr_hi, addr_lo, value] in one write phase. */
function wr(d: Ov3660, reg: number, v: number) {
  d.start(false);
  d.writeByte((reg >> 8) & 0xff);
  d.writeByte(reg & 0xff);
  d.writeByte(v);
  d.stop();
}

/** SCCB_Read16: address phase, STOP, then a separate read phase. */
function rd(d: Ov3660, reg: number): number {
  d.start(false);
  d.writeByte((reg >> 8) & 0xff);
  d.writeByte(reg & 0xff);
  d.stop();
  d.start(true);
  const v = d.readByte();
  d.stop();
  return v;
}

describe('OV3660 model', () => {
  it('has SCCB address 0x3C (0x78 write / 0x79 read)', () => {
    expect(new Ov3660().address).toBe(OV3660_ADDRESS);
    expect(OV3660_ADDRESS).toBe(0x3c);
  });

  it('powers on with the OV3660 ID at 0x300A/0x300B and nothing else set', () => {
    const d = new Ov3660();
    expect([rd(d, 0x300a), rd(d, 0x300b)]).toEqual([PID_HIGH, PID_LOW]);
    expect([PID_HIGH, PID_LOW]).toEqual([0x36, 0x60]);
    expect(rd(d, 0x3808)).toBe(0);
    expect([d.outputWidth, d.outputHeight]).toEqual([0, 0]);
  });

  it('takes a 16-bit register address, not the OV2640 one-byte one', () => {
    const d = new Ov3660();
    // A write of 0x38 alone leaves the address phase half done: the next byte
    // is the low half, not the value.
    d.start(false);
    d.writeByte(0x38);
    d.writeByte(0x08);
    d.writeByte(0x02);
    d.stop();
    expect(d.peek(0x3808)).toBe(0x02);
    expect(d.peek(0x38)).toBe(0x00);
  });

  it('keeps the ID read-only', () => {
    const d = new Ov3660();
    wr(d, 0x300a, 0x99);
    wr(d, 0x300b, 0x99);
    expect([rd(d, 0x300a), rd(d, 0x300b)]).toEqual([0x36, 0x60]);
  });

  it('SRST (0x3008 bit 7) returns every register to its power-on value', () => {
    const d = new Ov3660();
    let resets = 0;
    d.onReset = () => resets++;
    wr(d, 0x3808, 0x02);
    wr(d, 0x4300, 0x30);
    wr(d, REG_SYSTEM_CTROL0, 0x82);
    expect([rd(d, 0x3808), rd(d, 0x4300), rd(d, REG_SYSTEM_CTROL0)]).toEqual([0x00, 0x00, 0x00]);
    expect(resets).toBe(1);
    // RESETB low does the same and keeps the ID.
    d.hardwareReset();
    expect([rd(d, 0x300a), rd(d, 0x300b)]).toEqual([0x36, 0x60]);
    expect(resets).toBe(2);
  });

  it('decodes the output size the driver programs (X_OUTPUT_SIZE 0x3808-0x380B)', () => {
    const d = new Ov3660();
    // QXGA 2048x1536: 0x800 / 0x600
    wr(d, 0x3808, 0x08);
    wr(d, 0x3809, 0x00);
    wr(d, 0x380a, 0x06);
    wr(d, 0x380b, 0x00);
    expect([d.outputWidth, d.outputHeight]).toEqual([2048, 1536]);
    // SVGA 800x600: 0x320 / 0x258
    wr(d, 0x3808, 0x03);
    wr(d, 0x3809, 0x20);
    wr(d, 0x380a, 0x02);
    wr(d, 0x380b, 0x58);
    expect([d.outputWidth, d.outputHeight]).toEqual([800, 600]);
    // VGA 640x480: 0x280 / 0x1E0
    wr(d, 0x3808, 0x02);
    wr(d, 0x3809, 0x80);
    wr(d, 0x380a, 0x01);
    wr(d, 0x380b, 0xe0);
    expect([d.outputWidth, d.outputHeight]).toEqual([640, 480]);
  });

  it('decodes the DVP format, the JPEG setup and the quality', () => {
    const d = new Ov3660();
    wr(d, 0x4300, 0x30);
    expect(d.outputFormat).toBe('yuv422'); // sensor_fmt_yuv422 / sensor_fmt_jpeg
    wr(d, 0x4300, 0x10);
    expect(d.outputFormat).toBe('y8'); // sensor_fmt_grayscale
    wr(d, 0x4300, 0x61);
    expect(d.outputFormat).toBe('rgb565'); // sensor_fmt_rgb565
    wr(d, 0x4300, 0x00);
    expect(d.outputFormat).toBe('raw'); // sensor_fmt_raw
    expect(d.jpeg).toBe(false);
    // The JPEG table: 0x3002 = 0x00, 0x3006 = 0xFF, then the quality register.
    wr(d, 0x3002, 0x00);
    wr(d, 0x3006, 0xff);
    wr(d, 0x4407, 0x0c);
    expect([d.jpeg, d.jpegQuality]).toEqual([true, 0x0c]);
  });

  it('decodes the scale, colour bar and flip bits the driver sets', () => {
    const d = new Ov3660();
    expect([d.scaleEnabled, d.colorBar, d.hmirror, d.vflip]).toEqual([false, false, false, false]);
    wr(d, 0x5001, 0x20);
    wr(d, 0x503d, 0x80);
    wr(d, 0x3821, 0x06);
    wr(d, 0x3820, 0x06);
    expect([d.scaleEnabled, d.colorBar, d.hmirror, d.vflip]).toEqual([true, true, true, true]);
  });

  it('walks a read burst on and restarts it at every read phase', () => {
    const d = new Ov3660();
    wr(d, 0x300a, 0x00); // read-only, so the ID stays
    d.start(false);
    d.writeByte(0x30);
    d.writeByte(0x0a);
    d.stop();
    d.start(true);
    expect([d.readByte(), d.readByte()]).toEqual([0x36, 0x60]);
    d.stop();
    d.start(true);
    expect(d.readByte()).toBe(0x36);
  });
});

describe('OV3660 host frame path', () => {
  const jpeg = new Uint8Array([0xff, 0xd8, 1, 2, 3, 0xff, 0xd9]);

  it('captures at the size the guest programmed and reaches the board sink', () => {
    const d = new Ov3660();
    wr(d, 0x3808, 0x02);
    wr(d, 0x3809, 0x80);
    wr(d, 0x380a, 0x01);
    wr(d, 0x380b, 0xe0);
    const size = sensorFrameSize(d);
    expect(size).toEqual({ width: 640, height: 480 });
    const sent: Array<{ n: number; w: number; h: number }> = [];
    const sink = {
      sendCameraAttach() {},
      sendCameraDetach() {},
      sendCameraFrame(b: ArrayBuffer | Uint8Array, w?: number, h?: number) {
        sent.push({ n: (b as Uint8Array).byteLength, w: w!, h: h! });
      },
    };
    expect(hasCameraSink(sink)).toBe(true);
    expect(injectFrame(d, sink, jpeg, size.width, size.height)).toBe(true);
    expect(d.frame?.data).toBe(jpeg);
    expect(sent).toEqual([{ n: 7, w: 640, h: 480 }]);
  });

  it('clamps QXGA to the capture ladder and falls back to QVGA before programming', () => {
    const d = new Ov3660();
    expect(sensorFrameSize(d)).toEqual({ width: 320, height: 240 });
    wr(d, 0x3808, 0x08);
    wr(d, 0x3809, 0x00);
    wr(d, 0x380a, 0x06);
    wr(d, 0x380b, 0x00);
    expect([d.outputWidth, d.outputHeight]).toEqual([2048, 1536]);
    expect(sensorFrameSize(d)).toEqual({ width: 1600, height: 1200 });
  });

  it('a board without a sink keeps the frame in the part only', () => {
    const d = new Ov3660();
    expect(hasCameraSink({})).toBe(false);
    expect(injectFrame(d, null, jpeg)).toBe(true);
    expect(d.frame?.width).toBe(320);
  });

  it('refuses an empty or oversized frame (a truncated EOI corrupts the guest buffer)', () => {
    const d = new Ov3660();
    expect(injectFrame(d, null, new Uint8Array(0))).toBe(false);
    expect(injectFrame(d, null, new Uint8Array(OV3660_MAX_FRAME_BYTES + 1))).toBe(false);
    expect(d.frame).toBeNull();
  });
});
