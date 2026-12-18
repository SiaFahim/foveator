/**
 * One-Euro Filter (Casiez, Roussel & Vogel, CHI 2012)
 * Adaptive low-pass filter ideal for human eye gaze:
 * - Strong smoothing during steady fixations (low speed -> eliminates webcam iris jitter)
 * - Fast, low-latency response during saccades (high speed -> snaps instantly to new fixation)
 */
export class OneEuroFilter {
  private readonly minCutoff: number;
  private readonly beta: number;
  private readonly dCutoff: number;

  private xPrev: number | null = null;
  private dxPrev = 0;
  private tPrevMs: number | null = null;

  constructor(minCutoff = 1.15, beta = 0.045, dCutoff = 1.0) {
    this.minCutoff = minCutoff;
    this.beta = beta;
    this.dCutoff = dCutoff;
  }

  private alpha(cutoff: number, dtSec: number): number {
    const tau = 1 / (2 * Math.PI * Math.max(0.0001, cutoff));
    return 1 / (1 + tau / Math.max(1e-5, dtSec));
  }

  filter(value: number, timestampMs: number): number {
    if (this.xPrev === null || this.tPrevMs === null) {
      this.xPrev = value;
      this.dxPrev = 0;
      this.tPrevMs = timestampMs;
      return value;
    }

    const dtSec = Math.max(1 / 240, Math.min(0.25, (timestampMs - this.tPrevMs) / 1000));
    this.tPrevMs = timestampMs;

    const dx = (value - this.xPrev) / dtSec;
    const alphaD = this.alpha(this.dCutoff, dtSec);
    const edx = alphaD * dx + (1 - alphaD) * this.dxPrev;
    this.dxPrev = edx;

    const cutoff = this.minCutoff + this.beta * Math.abs(edx);
    const alphaX = this.alpha(cutoff, dtSec);
    const filtered = alphaX * value + (1 - alphaX) * this.xPrev;
    this.xPrev = filtered;
    return filtered;
  }

  reset(): void {
    this.xPrev = null;
    this.dxPrev = 0;
    this.tPrevMs = null;
  }
}

export class OneEuroFilter2D {
  private readonly fx: OneEuroFilter;
  private readonly fy: OneEuroFilter;

  constructor(minCutoff = 1.15, beta = 0.045, dCutoff = 1.0) {
    this.fx = new OneEuroFilter(minCutoff, beta, dCutoff);
    this.fy = new OneEuroFilter(minCutoff, beta, dCutoff);
  }

  filter(x: number, y: number, timestampMs: number): { x: number; y: number } {
    return {
      x: this.fx.filter(x, timestampMs),
      y: this.fy.filter(y, timestampMs),
    };
  }

  reset(): void {
    this.fx.reset();
    this.fy.reset();
  }
}
