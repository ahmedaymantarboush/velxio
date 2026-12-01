/**
 * OV2640 register model and host-frame path against the datasheet
 * (OV2640 Advanced Information Preliminary Datasheet, Tables 12 and 13).
 */
import { describe, it, expect } from 'vitest';
import { Ov2640, BANK_SEL } from '../simulation/ov2640/Ov2640Model';
import { injectFrame, hasCameraSink, OV2640_MAX_FRAME_BYTES } from '../simulation/ov2640/Ov2640Camera';

function wr(d: Ov2640, reg: number, v: number) {
  d.start(false);
  d.writeByte(reg);
  d.writeByte(v);
  d.stop();
}
function rd(d: Ov2640, reg: number): number {
  d.start(false);
  d.writeByte(reg);
  d.stop();
  d.start(true);
  const v = d.readByte();
  d.stop();
  return v;
}

describe('OV2640 model', () => {
  it('has SCCB address 0x30 (0x60 write / 0x61 read)', () => {
    expect(new Ov2640().address).toBe(0x30);
  });

  it('powers on with the sensor bank selected (RA_DLMT 0x7F) and the datasheet ID', () => {
    const d = new Ov2640();
    expect(rd(d, BANK_SEL)).toBe(0x7f);
    expect([rd(d, 0x0a), rd(d, 0x0b), rd(d, 0x1c), rd(d, 0x1d)]).toEqual([0x26, 0x42, 0x7f, 0xa2]);
    expect(new Ov2640({ pidLow: 0x41 }).peek(1, 0x0b)).toBe(0x41);
  });

  it('keeps DSP and sensor registers apart', () => {
    const d = new Ov2640();
    wr(d, BANK_SEL, 0);
    expect(rd(d, 0x05)).toBe(0x01); // R_BYPASS default
    expect(rd(d, 0xd3)).toBe(0x82); // R_DVP_SP default
    wr(d, BANK_SEL, 1);
    expect(rd(d, 0x13)).toBe(0xc7); // COM8 default
    expect(rd(d, 0x05)).toBe(0x00); // reserved in the sensor bank
  });

  it('decodes output size, format, colour bar and standby', () => {
    const d = new Ov2640();
    wr(d, BANK_SEL, 0);
    expect([d.outputWidth, d.outputHeight, d.outputFormat]).toEqual([352, 288, 'yuv422']);
    // 640x480 (QVGA/VGA setup of esp32-camera): ZMOW=0xA0 ZMOH=0x78 ZMHH=0
    wr(d, 0x5a, 0xa0);
    wr(d, 0x5b, 0x78);
    expect([d.outputWidth, d.outputHeight]).toEqual([640, 480]);
    // 1600x1200: 400 = 0x190 -> ZMOW 0x90 + ZMHH[1:0]=1, 300 = 0x12C -> ZMOH 0x2C + ZMHH[2]=1
    wr(d, 0x5a, 0x90);
    wr(d, 0x5b, 0x2c);
    wr(d, 0x5c, 0x05);
    expect([d.outputWidth, d.outputHeight]).toEqual([1600, 1200]);
    wr(d, 0xda, 0x08);
    expect(d.outputFormat).toBe('rgb565');
    wr(d, 0xda, 0x04);
    expect(d.outputFormat).toBe('raw10');
    wr(d, 0xda, 0x10);
    expect(d.outputFormat).toBe('jpeg');
    wr(d, BANK_SEL, 1);
    wr(d, 0x12, 0x02);
    expect(d.colorBar).toBe(true);
    wr(d, 0x09, 0x10);
    expect(d.standby).toBe(true);
  });

  it('SRST and RESETB return every register to its default', () => {
    const d = new Ov2640();
    let resets = 0;
    d.onReset = () => resets++;
    wr(d, 0x11, 0x3f);
    wr(d, 0x12, 0x80);
    expect([rd(d, 0x12), rd(d, 0x11)]).toEqual([0x00, 0x00]);
    wr(d, 0x11, 0x07);
    d.hardwareReset();
    expect(rd(d, 0x11)).toBe(0x00);
    expect(resets).toBe(2);
  });

  it('does not auto-increment the register pointer (SCCB is single-register)', () => {
    const d = new Ov2640();
    d.start(false);
    d.writeByte(0x0a);
    d.stop();
    d.start(true);
    expect([d.readByte(), d.readByte()]).toEqual([0x26, 0x26]);
  });
});

describe('OV2640 host frame injection', () => {
  const jpeg = new Uint8Array([0xff, 0xd8, 1, 2, 3, 0xff, 0xd9]);

  it('reaches the part and the board sink (the ESP32-CAM path)', () => {
    const d = new Ov2640();
    const sent: Array<{ n: number; w: number; h: number }> = [];
    const sink = {
      sendCameraAttach() {},
      sendCameraDetach() {},
      sendCameraFrame(b: ArrayBuffer | Uint8Array, w?: number, h?: number) {
        sent.push({ n: (b as Uint8Array).byteLength, w: w!, h: h! });
      },
    };
    expect(hasCameraSink(sink)).toBe(true);
    expect(injectFrame(d, sink, jpeg, 320, 240)).toBe(true);
    expect(d.frame?.data).toBe(jpeg);
    expect(sent).toEqual([{ n: 7, w: 320, h: 240 }]);
  });

  it('a board without a sink keeps the frame in the part only', () => {
    const d = new Ov2640();
    expect(hasCameraSink({})).toBe(false);
    expect(injectFrame(d, null, jpeg)).toBe(true);
    expect(d.frame?.width).toBe(320);
  });

  it('refuses an empty or oversized frame (a truncated EOI corrupts the guest buffer)', () => {
    const d = new Ov2640();
    expect(injectFrame(d, null, new Uint8Array(0))).toBe(false);
    expect(injectFrame(d, null, new Uint8Array(OV2640_MAX_FRAME_BYTES + 1))).toBe(false);
    expect(d.frame).toBeNull();
  });
});
