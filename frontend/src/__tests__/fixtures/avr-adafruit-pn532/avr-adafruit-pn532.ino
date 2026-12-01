// Real Adafruit_PN532 1.3.4 on an Uno, I2C (PN532 at 0x24), reading an NTAG.
// Rebuild: arduino-cli core install arduino:avr; arduino-cli lib install "Adafruit PN532" "Adafruit BusIO";
//   arduino-cli compile --fqbn arduino:avr:uno --output-dir . avr-adafruit-pn532.ino
#include <Wire.h>
#include <Adafruit_PN532.h>

Adafruit_PN532 nfc(2, 3);

void setup() {
  Serial.begin(115200);
  nfc.begin();
  uint32_t v = nfc.getFirmwareVersion();
  if (!v) { Serial.println(F("NO PN532")); while (1); }
  Serial.print(F("FW ")); Serial.print((v >> 16) & 0xFF, HEX); Serial.print('.'); Serial.println((v >> 8) & 0xFF, HEX);
  nfc.SAMConfig();
  Serial.println(F("READY"));
}

void loop() {
  uint8_t uid[7], len = 0;
  if (nfc.readPassiveTargetID(PN532_MIFARE_ISO14443A, uid, &len, 200)) {
    Serial.print(F("UID "));
    for (uint8_t i = 0; i < len; i++) { if (uid[i] < 16) Serial.print('0'); Serial.print(uid[i], HEX); }
    Serial.println();
    uint8_t page[4] = {0xCA, 0xFE, 0xBA, 0xBE};
    uint8_t back[4];
    bool w = nfc.ntag2xx_WritePage(4, page);
    bool r = nfc.ntag2xx_ReadPage(4, back);
    Serial.print(F("WRITE ")); Serial.println(w ? F("ok") : F("fail"));
    Serial.print(F("PAGE4 "));
    if (r) for (uint8_t i = 0; i < 4; i++) { if (back[i] < 16) Serial.print('0'); Serial.print(back[i], HEX); }
    else Serial.print(F("fail"));
    Serial.println();
    while (1);
  } else {
    Serial.println(F("NO TAG"));
    delay(500);
  }
}
