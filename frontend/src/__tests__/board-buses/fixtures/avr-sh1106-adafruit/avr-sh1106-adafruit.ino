// Uno + SH1106 1.3" I2C OLED through Adafruit_SH110X (Adafruit_SH1106G, Wire).
//
// begin(0x3C) probes the address first and returns false on a NAK, so the
// sketch reports BEGIN:1 or BEGIN:0. Then the same picture as the U8g2 fixture:
// a 1 px frame around the glass and a 20x20 box at (10,10), 780 lit pixels.
//
// Serial (115200): BEGIN:<0|1>, then DONE once display() returned.
//
// Rebuild (Adafruit SH110X 2.1.15, GFX 2.0.0, BusIO 1.17.4):
//   arduino-cli compile --fqbn arduino:avr:uno \
//     --libraries "Adafruit SH110X,Adafruit GFX Library,Adafruit BusIO" \
//     --output-dir <this dir> <this dir>/avr-sh1106-adafruit.ino
#include <Wire.h>
#include <Adafruit_GFX.h>
#include <Adafruit_SH110X.h>

Adafruit_SH1106G display(128, 64, &Wire, -1);

void setup() {
  Serial.begin(115200);
  bool ok = display.begin(0x3C, true);
  Serial.print(F("BEGIN:"));
  Serial.println(ok ? 1 : 0);
  display.clearDisplay();
  display.drawRect(0, 0, 128, 64, SH110X_WHITE);
  display.fillRect(10, 10, 20, 20, SH110X_WHITE);
  display.display();
  Serial.println(F("DONE"));
}

void loop() {}
