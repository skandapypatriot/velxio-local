/**
 * Analog and simple-digital behavioural models for paywalled parts:
 * soil moisture, pH, MQ-7 CO, AD8232 ECG waveform, YF-S201 flow meter,
 * line tracker, URM ultrasonic and a generic ratiometric analog source.
 * Formulas follow the library conventions (DFRobot_PH, MQ7 curve lookup).
 */
import { clamp } from './prng';

/** Capacitive soil moisture sensor: dry (0 %) -> 3.0 V, wet (100 %) -> 1.2 V. */
export function soilMoistureVoltage(percent: number, vcc = 5): number {
  const p = clamp(percent, 0, 100);
  return vcc * (1.2 + (3.0 - 1.2) * (1 - p / 100)) / 5;
}

/** DFRobot industrial analog pH: pH 7 -> 2.5 V, 0.18 V per pH (inverse slope). */
export function phVoltage(ph: number, vcc = 5): number {
  const v = 2.5 - (clamp(ph, 0, 14) - 7) * 0.18;
  return clamp((v * vcc) / 5, 0, vcc);
}
export function voltageToPh(volts: number, vcc = 5): number {
  const v = (volts * 5) / vcc;
  return clamp(7 + (2.5 - v) / 0.18, 0, 14);
}

/** MQ-7 CO sensor response curve: log3 approximation of the datasheet graph. */
export function mq7Voltage(ppm: number, vcc = 5): number {
  const p = clamp(ppm, 10, 10000);
  // Rs/R0 ≈ 4.4 * ppm^-0.34 (clean-air R0), output across RL rises with gas.
  const ratio = clamp(0.15 + 0.42 * (Math.log10(p) - 1), 0.05, 1);
  return vcc * ratio;
}

/** One cardiac cycle PQRST control points; phase 0..1, level 0..1. */
const ECG_POINTS: ReadonlyArray<readonly [number, number]> = [
  [0.0, 0.0], [0.12, 0.0], [0.16, 0.12], [0.2, 0.0],
  [0.28, 0.0], [0.3, -0.1], [0.33, 1.0], [0.36, 0.0],
  [0.42, 0.0], [0.55, 0.22], [0.66, 0.0], [1.0, 0.0],
];
export function ecgLevel(phase: number): number {
  const p = phase - Math.floor(phase);
  for (let i = 1; i < ECG_POINTS.length; i++) {
    const [p1, v1] = ECG_POINTS[i];
    if (p <= p1) {
      const [p0, v0] = ECG_POINTS[i - 1];
      const t = (p - p0) / (p1 - p0 || 1);
      return v0 + (v1 - v0) * t;
    }
  }
  return 0;
}
/** ECG module analog voltage (centred at mid-rail, 0.4 V swing, 3.3 V board). */
export function ecgVoltage(phase: number, vcc = 3.3): number {
  return clamp(vcc / 2 + ecgLevel(phase) * 0.4 * vcc, 0, vcc);
}

/** YF-S201 flow sensor: 7.5 pulses per litre, frequency = 7.5 * L/min. */
export function yfs201PulseHz(litresPerMinute: number): number {
  return Math.max(0, litresPerMinute) * 7.5;
}

/** Digital line tracker: LOW over black tape, HIGH over the white floor. */
export function lineTrackerLevel(black: boolean): boolean {
  return !black;
}

/** HC-SR04 / URM distance echo pulse length in microseconds (58 us per cm + 600 us overhead). */
export function ultrasonicEchoUs(distanceCm: number): number {
  return 600 + clamp(distanceCm, 2, 500) * 58;
}

/** Generic 3.3 V/5 V ratiometric sensor output for a 0..1 measured quantity. */
export function ratiometricVoltage(fraction: number, vcc = 5): number {
  return clamp(fraction, 0, 1) * vcc;
}
