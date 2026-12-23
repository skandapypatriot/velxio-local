/**
 * Deterministic PRNG and fault-injection helpers for the unlocked sensor models.
 * Same seed -> same noise/drift sequence, so tests are reproducible.
 */
export class Prng {
  private state: number;
  constructor(seed = 0x12345678) {
    this.state = seed >>> 0 || 1;
  }
  next(): number {
    // mulberry32
    this.state = (this.state + 0x6d2b79f5) >>> 0;
    let t = this.state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  /** Uniform in [-1, 1]. */
  signed(): number {
    return this.next() * 2 - 1;
  }
  /** Approximate Gaussian, sigma = 1 (sum of 6 uniforms). */
  gaussian(): number {
    let s = 0;
    for (let i = 0; i < 6; i++) s += this.next();
    return s - 3;
  }
}

export type FaultMode =
  | 'none'
  | 'stuck-at-zero'
  | 'stuck-at-max'
  | 'nack'
  | 'bad-crc'
  | 'open-circuit'
  | 'short-circuit'
  | 'saturated'
  | 'disconnected';

export function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}
