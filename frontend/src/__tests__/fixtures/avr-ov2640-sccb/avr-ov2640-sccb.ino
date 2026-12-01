// OV2640 SCCB bring-up as a camera driver does it (esp32-camera ov2640 probe):
// select the sensor bank, read PID/VER/MID, then exercise bank select, a
// read/write round trip, a read-only write, and the COM7 soft reset.
#include <Wire.h>

#define ADDR 0x30  // SCCB 0x60 write / 0x61 read

static int rd(uint8_t reg) {
  Wire.beginTransmission(ADDR);
  Wire.write(reg);
  if (Wire.endTransmission() != 0) return -1;
  if (Wire.requestFrom(ADDR, 1) != 1) return -2;
  return Wire.read();
}

static int wr(uint8_t reg, uint8_t val) {
  Wire.beginTransmission(ADDR);
  Wire.write(reg);
  Wire.write(val);
  return Wire.endTransmission();
}

static void hex2(const char* name, int v) {
  Serial.print(name);
  Serial.print('=');
  if (v < 0) { Serial.println(v); return; }
  if (v < 16) Serial.print('0');
  Serial.println(v, HEX);
}

void setup() {
  Serial.begin(9600);
  Wire.begin();
  delay(20);

  int rc = wr(0xFF, 0x01);              // BANK_SENSOR
  if (rc != 0) {
    Serial.println("NO_CAMERA");
    return;
  }
  hex2("PIDH", rd(0x0A));
  hex2("PIDL", rd(0x0B));
  hex2("MIDH", rd(0x1C));
  hex2("MIDL", rd(0x1D));

  // Read-only: a write to PIDH must not stick.
  wr(0x0A, 0x55);
  hex2("PIDH_AFTER_WRITE", rd(0x0A));

  // Read/write round trip in the sensor bank (CLKRC).
  hex2("CLKRC_DEFAULT", rd(0x11));
  wr(0x11, 0x05);
  hex2("CLKRC_SET", rd(0x11));

  // The same register number in the DSP bank is another register.
  wr(0xFF, 0x00);
  hex2("DSP_REG11", rd(0x11));
  hex2("ZMOW_DEFAULT", rd(0x5A));
  wr(0x5A, 0x50);
  hex2("ZMOW_SET", rd(0x5A));
  wr(0xFF, 0x01);
  hex2("CLKRC_STILL", rd(0x11));

  // COM7 SRST: every register returns to its default, the bit reads 0.
  wr(0x12, 0x80);
  hex2("COM7_AFTER_SRST", rd(0x12));
  hex2("CLKRC_AFTER_SRST", rd(0x11));
  wr(0xFF, 0x00);
  hex2("ZMOW_AFTER_SRST", rd(0x5A));

  Serial.println("DONE");
}

void loop() {}
