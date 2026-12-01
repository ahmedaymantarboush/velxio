// Uno + SH1106 1.3" I2C OLED (0x3C) through U8g2 (hardware I2C, SDA A4, SCL A5).
//
// U8G2_SH1106_128X64_NONAME_F_HW_I2C: full frame buffer, init sequence and the
// 2-column offset are the library's own. The picture is a 1 px frame around the
// whole glass plus a 20x20 filled box at (10,10): 380 + 400 = 780 lit pixels,
// and the frame only reads 380 when the 2-column offset is honoured.
//
// Serial (115200): READY after the frame is sent, DONE once sendBuffer returned.
//
// Rebuild (U8g2 2.36.19):
//   arduino-cli compile --fqbn arduino:avr:uno --libraries U8g2 \
//     --output-dir <this dir> <this dir>/avr-sh1106-u8g2.ino
#include <U8g2lib.h>
#include <Wire.h>

U8G2_SH1106_128X64_NONAME_F_HW_I2C u8g2(U8G2_R0, U8X8_PIN_NONE);

void setup() {
  Serial.begin(115200);
  u8g2.begin();
  u8g2.clearBuffer();
  u8g2.drawFrame(0, 0, 128, 64);
  u8g2.drawBox(10, 10, 20, 20);
  u8g2.sendBuffer();
  Serial.println(F("READY"));
  Serial.println(F("DONE"));
}

void loop() {}
