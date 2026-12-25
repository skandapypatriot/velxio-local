/**
 * Velxio Local: original demo circuits for the unlocked (no paywall) build.
 *
 * Every circuit and sketch here is written for this fork. Each one wires a
 * part that upstream marks "available in the online editor" (the online-only
 * sensor ads) and shows it working on a real ESP32 simulation: the sketch is
 * plain Arduino C++ with no external libraries, so it compiles offline with
 * the bundled PlatformIO toolchain.
 *
 * The README GIFs (docs/gifs/*.gif) are recorded from these examples by
 * scripts/capture-gifs.cjs.
 */
import type { ExampleProject } from './examples';

/** Minimal HD44780 + PCF8574 (0x27) backpack driver for the 16x2 I2C LCD. */
const LCD_I2C_DRIVER = `#include <Wire.h>
static const uint8_t LCD_ADDR = 0x27;
void lcdRaw(uint8_t v) { Wire.beginTransmission(LCD_ADDR); Wire.write(v); Wire.endTransmission(); }
void lcdNibble(uint8_t nib, bool rs) {
  uint8_t b = (uint8_t)((nib << 4) | 0x08 | (rs ? 0x01 : 0x00));
  lcdRaw(b | 0x04);
  lcdRaw(b);
  delayMicroseconds(100);
}
void lcdCmd(uint8_t c) { lcdNibble(c >> 4, false); lcdNibble(c & 0x0F, false); delayMicroseconds(50); }
void lcdData(uint8_t d) { lcdNibble(d >> 4, true); lcdNibble(d & 0x0F, true); delayMicroseconds(50); }
void lcdBegin() {
  Wire.begin(21, 22);
  delay(60);
  lcdRaw(0x08);
  lcdNibble(0x03, false); delay(5);
  lcdNibble(0x03, false); delay(5);
  lcdNibble(0x03, false); delay(1);
  lcdNibble(0x02, false); delay(1);
  lcdCmd(0x28);
  lcdCmd(0x0C);
  lcdCmd(0x06);
  lcdCmd(0x01);
  delay(3);
}
void lcdRow(uint8_t row, const char* s) {
  lcdCmd(0x80 | (row ? 0x40 : 0x00));
  uint8_t n = 0;
  while (*s && n < 16) { lcdData((uint8_t)*s++); n++; }
  while (n < 16) { lcdData(' '); n++; }
}`;

const BME280_DRIVER = `#define BME_ADDR 0x76
int32_t bmeTfine;
uint16_t bmeT1; int16_t bmeT2, bmeT3;
uint16_t bmeP1; int16_t bmeP2, bmeP3, bmeP4, bmeP5, bmeP6, bmeP7, bmeP8, bmeP9;
float gTemp = 0, gHum = 0, gPress = 0;

uint8_t bmeRead8(uint8_t reg) {
  Wire.beginTransmission(BME_ADDR); Wire.write(reg); Wire.endTransmission(false);
  Wire.requestFrom(BME_ADDR, 1);
  return Wire.available() ? Wire.read() : 0;
}
void bmeRead(uint8_t reg, uint8_t* buf, uint8_t n) {
  Wire.beginTransmission(BME_ADDR); Wire.write(reg); Wire.endTransmission(false);
  Wire.requestFrom(BME_ADDR, n);
  for (uint8_t i = 0; i < n && Wire.available(); i++) buf[i] = Wire.read();
}
void bmeWrite(uint8_t reg, uint8_t val) {
  Wire.beginTransmission(BME_ADDR); Wire.write(reg); Wire.write(val); Wire.endTransmission();
}
uint16_t u16(const uint8_t* b) { return (uint16_t)b[0] | ((uint16_t)b[1] << 8); }
int16_t s16(const uint8_t* b) { return (int16_t)u16(b); }

bool bmeBegin() {
  if (bmeRead8(0xD0) != 0x60) return false;
  uint8_t c[26];
  bmeRead(0x88, c, 26);
  bmeT1 = u16(c + 0); bmeT2 = s16(c + 2); bmeT3 = s16(c + 4);
  bmeP1 = u16(c + 6); bmeP2 = s16(c + 8); bmeP3 = s16(c + 10); bmeP4 = s16(c + 12);
  bmeP5 = s16(c + 14); bmeP6 = s16(c + 16); bmeP7 = s16(c + 18); bmeP8 = s16(c + 20); bmeP9 = s16(c + 22);
  bmeWrite(0xF2, 0x01);  // ctrl_hum: humidity x1
  bmeWrite(0xF4, 0x27);  // ctrl_meas: temp x1, press x1, normal mode
  bmeWrite(0xF5, 0xA0);  // config: 1000 ms standby
  return true;
}

void bmeMeasure() {
  uint8_t d[8];
  bmeRead(0xF7, d, 8);
  int32_t adcP = ((int32_t)d[0] << 12) | ((int32_t)d[1] << 4) | (d[2] >> 4);
  int32_t adcT = ((int32_t)d[3] << 12) | ((int32_t)d[4] << 4) | (d[5] >> 4);
  int32_t adcH = ((int32_t)d[6] << 8) | d[7];

  double var1 = ((double)adcT / 16384.0 - (double)bmeT1 / 1024.0) * (double)bmeT2;
  double var2 = ((double)adcT / 131072.0 - (double)bmeT1 / 8192.0);
  var2 = var2 * var2 * (double)bmeT3;
  bmeTfine = (int32_t)(var1 + var2);
  gTemp = (float)((var1 + var2) / 5120.0);

  double p = ((double)bmeTfine / 2.0) - 64000.0;
  double q = p * p * (double)bmeP6 / 32768.0;
  q = q + p * (double)bmeP5 * 2.0;
  q = (q / 4.0) + ((double)bmeP4 * 65536.0);
  p = ((double)bmeP3 * p * p / 524288.0 + (double)bmeP2 * p) / 524288.0;
  p = (1.0 + p / 32768.0) * (double)bmeP1;
  double press = 1048576.0 - (double)adcP;
  press = (press - q / 4096.0) * 6250.0 / p;
  double v4 = (double)bmeP9 * press * press / 2147483648.0;
  double v5 = press * (double)bmeP8 / 32768.0;
  gPress = (float)((press + (v4 + v5 + (double)bmeP7) / 16.0) / 100.0);
  gHum = (float)(((double)adcH - 16384.0) * 100.0 / 40960.0);
}`;

const esp32Wire = (id: string, pin: string, part: string, pinName: string, color: string) => ({
  id,
  start: { componentId: 'esp32', pinName: pin },
  end: { componentId: part, pinName },
  color,
});

const powerWires = (prefix: string, part: string, vccPin = '3V3', gndPin = 'GND') => [
  esp32Wire(`${prefix}-vcc`, vccPin, part, 'VCC', '#ff4444'),
  esp32Wire(`${prefix}-gnd`, gndPin, part, 'GND', '#000000'),
];

export const unlockedLocalExamples: ExampleProject[] = [
  {
    id: 'unlocked-esp32-blink',
    title: 'ESP32 Blink LED (unlocked build)',
    description:
      'Press Run: the built-in LED (GPIO2) and an external red LED (GPIO4) blink, and the Serial Monitor prints LED ON / LED OFF. No account, no paywall.',
    category: 'basics',
    difficulty: 'beginner',
    boardType: 'esp32',
    tags: ['esp32', 'blink', 'led', 'unlocked', 'paywall free', 'series:unlocked'],
    code: `// ESP32 blink LED - built-in LED (GPIO2) + external red LED (GPIO4)
const int LED_BUILTIN_PIN = 2;
const int LED_EXT_PIN = 4;

void setup() {
  Serial.begin(115200);
  pinMode(LED_BUILTIN_PIN, OUTPUT);
  pinMode(LED_EXT_PIN, OUTPUT);
  Serial.println("ESP32 blink: ready (unlocked build)");
}

void loop() {
  digitalWrite(LED_BUILTIN_PIN, HIGH);
  digitalWrite(LED_EXT_PIN, HIGH);
  Serial.println("LED ON  - GPIO2 built-in + GPIO4 red");
  delay(700);
  digitalWrite(LED_BUILTIN_PIN, LOW);
  digitalWrite(LED_EXT_PIN, LOW);
  Serial.println("LED OFF - GPIO2 built-in + GPIO4 red");
  delay(700);
}`,
    components: [
      { type: 'wokwi-resistor', id: 'r-led', x: 440, y: 250, properties: { value: '220' } },
      { type: 'wokwi-led', id: 'led-ext', x: 580, y: 235, properties: { color: 'red' } },
    ],
    wires: [
      { id: 'w-gpio4-r', start: { componentId: 'esp32', pinName: '4' }, end: { componentId: 'r-led', pinName: '1' }, color: '#e74c3c' },
      { id: 'w-r-led', start: { componentId: 'r-led', pinName: '2' }, end: { componentId: 'led-ext', pinName: 'A' }, color: '#e74c3c' },
      { id: 'w-led-gnd', start: { componentId: 'led-ext', pinName: 'C' }, end: { componentId: 'esp32', pinName: 'GND' }, color: '#2c3e50' },
    ],
  },
  {
    id: 'unlocked-esp32-bme280-weather',
    title: 'ESP32 + BME280 temperature / humidity LCD (unlocked)',
    description:
      'The BME280 sensor (pro-bme280, online-only upstream) shows temperature, humidity and pressure on an I2C LCD1602 and in the Serial Monitor. Part of the paywall-free unlocked build.',
    category: 'sensors',
    difficulty: 'intermediate',
    boardType: 'esp32',
    tags: ['esp32', 'bme280', 'temperature', 'humidity', 'pressure', 'lcd', 'i2c', 'unlocked', 'paywall free', 'series:unlocked'],
    code: `// ESP32 + BME280 (unlocked: was online-only) + 16x2 I2C LCD
// Wiring: BME280 and LCD share I2C on GPIO21 (SDA) / GPIO22 (SCL)
${LCD_I2C_DRIVER}

${BME280_DRIVER}

void setup() {
  Serial.begin(115200);
  lcdBegin();
  lcdRow(0, "BME280 weather");
  lcdRow(1, "starting...");
  Serial.println("BME280 weather station (unlocked sensor: pro-bme280)");
  if (!bmeBegin()) {
    Serial.println("BME280 not found at 0x76");
    lcdRow(1, "BME280 missing!");
  }
}

void loop() {
  bmeMeasure();
  char l0[17], l1[17];
  snprintf(l0, sizeof(l0), "Temp %4.1f C", gTemp);
  snprintf(l1, sizeof(l1), "Hum %2.0f%%  %4.0fhPa", gHum, gPress);
  lcdRow(0, l0);
  lcdRow(1, l1);
  Serial.print("BME280  Temp: "); Serial.print(gTemp, 1);
  Serial.print(" C  Hum: "); Serial.print(gHum, 0);
  Serial.print(" %  Press: "); Serial.print(gPress, 0);
  Serial.println(" hPa");
  delay(1000);
}`,
    components: [
      { type: 'wokwi-lcd1602-i2c', id: 'lcd', x: 470, y: 40, properties: {} },
      { type: 'pro-bme280', id: 'bme', x: 440, y: 270, properties: { temperature: 24.5, humidity: 58, pressure: 1011 } },
    ],
    wires: [
      ...powerWires('lcd', 'lcd'),
      esp32Wire('w-lcd-sda', '21', 'lcd', 'SDA', '#22aaff'),
      esp32Wire('w-lcd-scl', '22', 'lcd', 'SCL', '#ff8800'),
      ...powerWires('bme', 'bme'),
      esp32Wire('w-bme-sda', '21', 'bme', 'SDA', '#22aaff'),
      esp32Wire('w-bme-scl', '22', 'bme', 'SCL', '#ff8800'),
    ],
  },
  {
    id: 'unlocked-esp32-soil-moisture',
    title: 'ESP32 + soil moisture sensor LCD (unlocked)',
    description:
      'The capacitive soil moisture probe (dfr-soil-moisture, online-only upstream) on ADC1 (GPIO34) drives an LCD1602 percentage readout and Serial Monitor log.',
    category: 'sensors',
    difficulty: 'beginner',
    boardType: 'esp32',
    tags: ['esp32', 'soil moisture', 'analog', 'adc', 'lcd', 'unlocked', 'paywall free', 'series:unlocked'],
    code: `// ESP32 + capacitive soil moisture sensor (unlocked: was online-only)
// AOUT -> GPIO34 (ADC1), VCC -> 3V3, GND -> GND. LCD on I2C GPIO21/22.
${LCD_I2C_DRIVER}

const int SOIL_PIN = 34;

void setup() {
  Serial.begin(115200);
  pinMode(SOIL_PIN, INPUT);
  analogReadResolution(12);
  lcdBegin();
  lcdRow(0, "Soil moisture");
  Serial.println("Soil moisture monitor (unlocked sensor: dfr-soil-moisture)");
}

void loop() {
  int raw = analogRead(SOIL_PIN);
  float volts = analogReadMilliVolts(SOIL_PIN) / 1000.0f;
  float pct = (1.0f - ((volts * 5.0f / 3.3f) - 1.2f) / 1.8f) * 100.0f;
  if (pct < 0) pct = 0;
  if (pct > 100) pct = 100;
  char line[17];
  snprintf(line, sizeof(line), "Moist %3.0f%% %4.2fV", pct, volts);
  lcdRow(1, line);
  Serial.print("Soil  ADC: "); Serial.print(raw);
  Serial.print("  "); Serial.print(volts, 2);
  Serial.print(" V  Moisture: "); Serial.print(pct, 0);
  Serial.println(" %");
  delay(800);
}`,
    components: [
      { type: 'wokwi-lcd1602-i2c', id: 'lcd', x: 470, y: 40, properties: {} },
      { type: 'dfr-soil-moisture', id: 'soil', x: 470, y: 320, properties: { moisture: 37 } },
    ],
    wires: [
      ...powerWires('lcd', 'lcd'),
      esp32Wire('w-lcd-sda', '21', 'lcd', 'SDA', '#22aaff'),
      esp32Wire('w-lcd-scl', '22', 'lcd', 'SCL', '#ff8800'),
      ...powerWires('soil', 'soil'),
      esp32Wire('w-soil-aout', '34', 'soil', 'AOUT', '#7ee2a8'),
    ],
  },
  {
    id: 'unlocked-esp32-mq7-co',
    title: 'ESP32 + MQ7 carbon monoxide sensor LCD (unlocked)',
    description:
      'The Gravity MQ7 CO sensor (dfr-mq7-co, online-only upstream) is read on ADC1 (GPIO34); the sketch converts volts to ppm and shows it on the LCD and serial log.',
    category: 'sensors',
    difficulty: 'beginner',
    boardType: 'esp32',
    tags: ['esp32', 'mq7', 'co', 'gas', 'analog', 'adc', 'lcd', 'unlocked', 'paywall free', 'series:unlocked'],
    code: `// ESP32 + MQ7 carbon monoxide sensor (unlocked: was online-only)
// AOUT -> GPIO34 (ADC1). LCD on I2C GPIO21/22.
${LCD_I2C_DRIVER}

const int MQ7_PIN = 34;

void setup() {
  Serial.begin(115200);
  pinMode(MQ7_PIN, INPUT);
  analogReadResolution(12);
  lcdBegin();
  lcdRow(0, "MQ7 CO sensor");
  Serial.println("MQ7 CO monitor (unlocked sensor: dfr-mq7-co)");
}

void loop() {
  int raw = analogRead(MQ7_PIN);
  float volts = analogReadMilliVolts(MQ7_PIN) / 1000.0f;
  float ratio = volts / 3.3f;
  float ppm = pow(10.0f, (ratio - 0.15f) / 0.42f + 1.0f);
  if (ppm < 10) ppm = 10;
  if (ppm > 10000) ppm = 10000;
  char line[17];
  snprintf(line, sizeof(line), "CO %4.0f ppm %s", ppm, ppm < 35 ? "OK" : "!");
  lcdRow(1, line);
  Serial.print("MQ7  ADC: "); Serial.print(raw);
  Serial.print("  "); Serial.print(volts, 2);
  Serial.print(" V  CO: "); Serial.print(ppm, 0);
  Serial.println(" ppm");
  delay(800);
}`,
    components: [
      { type: 'wokwi-lcd1602-i2c', id: 'lcd', x: 470, y: 40, properties: {} },
      { type: 'dfr-mq7-co', id: 'mq7', x: 470, y: 320, properties: { coPpm: 18 } },
    ],
    wires: [
      ...powerWires('lcd', 'lcd'),
      esp32Wire('w-lcd-sda', '21', 'lcd', 'SDA', '#22aaff'),
      esp32Wire('w-lcd-scl', '22', 'lcd', 'SCL', '#ff8800'),
      ...powerWires('mq7', 'mq7'),
      esp32Wire('w-mq7-aout', '34', 'mq7', 'AOUT', '#7ee2a8'),
    ],
  },
  {
    id: 'unlocked-esp32-ph',
    title: 'ESP32 + pH probe LCD (unlocked)',
    description:
      'The analog pH probe (pro-ph-4502c, online-only upstream) on ADC1 (GPIO34) gives a live pH reading on the LCD1602 and Serial Monitor.',
    category: 'sensors',
    difficulty: 'beginner',
    boardType: 'esp32',
    tags: ['esp32', 'ph', 'water', 'analog', 'adc', 'lcd', 'unlocked', 'paywall free', 'series:unlocked'],
    code: `// ESP32 + analog pH probe (unlocked: was online-only)
// PO -> GPIO34 (ADC1). LCD on I2C GPIO21/22.
${LCD_I2C_DRIVER}

const int PH_PIN = 34;

void setup() {
  Serial.begin(115200);
  pinMode(PH_PIN, INPUT);
  analogReadResolution(12);
  lcdBegin();
  lcdRow(0, "pH probe");
  Serial.println("pH meter (unlocked sensor: pro-ph-4502c)");
}

void loop() {
  int raw = analogRead(PH_PIN);
  float volts = analogReadMilliVolts(PH_PIN) / 1000.0f;
  float volts5 = volts * 5.0f / 3.3f;
  float ph = 7.0f + (2.5f - volts5) / 0.18f;
  if (ph < 0) ph = 0;
  if (ph > 14) ph = 14;
  char line[17];
  snprintf(line, sizeof(line), "pH %4.2f %s", ph, ph < 6.5f ? "Acid" : ph > 7.5f ? "Base" : "Neutral");
  lcdRow(1, line);
  Serial.print("pH  ADC: "); Serial.print(raw);
  Serial.print("  "); Serial.print(volts, 2);
  Serial.print(" V  pH: "); Serial.println(ph, 2);
  delay(800);
}`,
    components: [
      { type: 'wokwi-lcd1602-i2c', id: 'lcd', x: 470, y: 40, properties: {} },
      { type: 'pro-ph-4502c', id: 'ph', x: 470, y: 320, properties: { ph: 6.8 } },
    ],
    wires: [
      ...powerWires('lcd', 'lcd'),
      esp32Wire('w-lcd-sda', '21', 'lcd', 'SDA', '#22aaff'),
      esp32Wire('w-lcd-scl', '22', 'lcd', 'SCL', '#ff8800'),
      ...powerWires('ph', 'ph'),
      esp32Wire('w-ph-po', '34', 'ph', 'PO', '#7ee2a8'),
    ],
  },
  {
    id: 'unlocked-esp32-line-tracker',
    title: 'ESP32 + line tracking sensor LCD (unlocked)',
    description:
      'The digital line tracker (dfr-line-tracker, online-only upstream) reports BLACK tape as LOW and white floor as HIGH. The LCD and Serial Monitor show what D1 sees.',
    category: 'sensors',
    difficulty: 'beginner',
    boardType: 'esp32',
    tags: ['esp32', 'line tracker', 'ir', 'digital', 'lcd', 'unlocked', 'paywall free', 'series:unlocked'],
    code: `// ESP32 + digital line tracking sensor (unlocked: was online-only)
// D1 -> GPIO16. LOW = black tape, HIGH = white floor. LCD on I2C GPIO21/22.
${LCD_I2C_DRIVER}

const int LINE_PIN = 16;

void setup() {
  Serial.begin(115200);
  pinMode(LINE_PIN, INPUT_PULLUP);
  lcdBegin();
  lcdRow(0, "Line tracker");
  Serial.println("Line tracker (unlocked sensor: dfr-line-tracker)");
}

void loop() {
  bool black = digitalRead(LINE_PIN) == LOW;
  lcdRow(1, black ? "Line: BLACK" : "Line: WHITE");
  Serial.print("Line sensor D1: ");
  Serial.print(black ? "BLACK tape" : "WHITE floor");
  Serial.print("  (GPIO16 = ");
  Serial.print(black ? "LOW" : "HIGH");
  Serial.println(")");
  delay(700);
}`,
    components: [
      { type: 'wokwi-lcd1602-i2c', id: 'lcd', x: 470, y: 40, properties: {} },
      { type: 'dfr-line-tracker', id: 'line', x: 470, y: 320, properties: { blackMask: 0 } },
    ],
    wires: [
      ...powerWires('lcd', 'lcd'),
      esp32Wire('w-lcd-sda', '21', 'lcd', 'SDA', '#22aaff'),
      esp32Wire('w-lcd-scl', '22', 'lcd', 'SCL', '#ff8800'),
      ...powerWires('line', 'line'),
      esp32Wire('w-line-d1', '16', 'line', 'D1', '#7ee2a8'),
    ],
  },
  {
    id: 'unlocked-esp32-water-flow',
    title: 'ESP32 + YF-S201 water flow meter LCD (unlocked)',
    description:
      'The YF-S201 flow sensor (pro-yf-s201, online-only upstream) pulses on GPIO27; the sketch counts pulses and shows litres per minute on the LCD1602 and Serial Monitor.',
    category: 'sensors',
    difficulty: 'intermediate',
    boardType: 'esp32',
    tags: ['esp32', 'flow', 'water', 'yf-s201', 'pulse', 'lcd', 'unlocked', 'paywall free', 'series:unlocked'],
    code: `// ESP32 + YF-S201 water flow meter (unlocked: was online-only)
// SIG -> GPIO27. 7.5 pulses per second = 1 L/min (450 pulses per litre).
${LCD_I2C_DRIVER}

const int FLOW_PIN = 27;
volatile uint32_t pulses = 0;

void onPulse() { pulses = pulses + 1; }

void setup() {
  Serial.begin(115200);
  pinMode(FLOW_PIN, INPUT_PULLUP);
  attachInterrupt(digitalPinToInterrupt(FLOW_PIN), onPulse, FALLING);
  lcdBegin();
  lcdRow(0, "YF-S201 flow");
  lcdRow(1, "measuring...");
  Serial.println("Flow meter (unlocked sensor: pro-yf-s201)");
}

void loop() {
  pulses = 0;
  delay(1000);
  uint32_t count = pulses;
  float lpm = count / 7.5f;
  char line[17];
  snprintf(line, sizeof(line), "%4.1f L/min %3lu p", lpm, (unsigned long)count);
  lcdRow(1, line);
  Serial.print("Flow: "); Serial.print(lpm, 2);
  Serial.print(" L/min  pulses: "); Serial.println(count);
}`,
    components: [
      { type: 'wokwi-lcd1602-i2c', id: 'lcd', x: 470, y: 40, properties: {} },
      { type: 'pro-yf-s201', id: 'flow', x: 470, y: 320, properties: { flow: 3.5 } },
    ],
    wires: [
      ...powerWires('lcd', 'lcd'),
      esp32Wire('w-lcd-sda', '21', 'lcd', 'SDA', '#22aaff'),
      esp32Wire('w-lcd-scl', '22', 'lcd', 'SCL', '#ff8800'),
      ...powerWires('flow', 'flow'),
      esp32Wire('w-flow-sig', '27', 'flow', 'SIG', '#7ee2a8'),
    ],
  },
];
