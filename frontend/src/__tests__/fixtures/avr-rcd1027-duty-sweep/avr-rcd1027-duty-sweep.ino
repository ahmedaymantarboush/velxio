// RCD1027 coin motor behind an IRF540 gate on pin 9 (Timer1 PWM).
// Steps the duty through 0, 25, 50, 75 and 100 % and holds each step,
// printing the step on Serial so a test knows which one is live.
const uint8_t DUTY[] = {0, 64, 128, 191, 255};
void setup() {
  Serial.begin(9600);
  pinMode(9, OUTPUT);
}
void loop() {
  for (uint8_t i = 0; i < 5; i++) {
    analogWrite(9, DUTY[i]);
    Serial.print("STEP ");
    Serial.println(i);
    delay(600);
  }
}
