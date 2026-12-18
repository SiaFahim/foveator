import type { LiveGazeSampleState } from './GazeTracker';
import {
  fitGazeRidgeModel,
  type CalibrationPoint,
  type GazeCalibrationModel,
} from './RidgeRegression';

export const COVERAGE_COLS = 6;
export const COVERAGE_ROWS = 4;
const MAX_SAMPLES_PER_BIN = 16;
const MIN_SAMPLES_PER_BIN_FOR_FIT = 3;
const MIN_BINS_FOR_FIT = 5;

export interface CoTrainStats {
  /** 24-element array (row-major 6x4) of fill progress [0..1] per viewport zone */
  binFill: number[];
  /** Number of zones with enough samples to anchor calibration */
  populatedBins: number;
  totalBins: number;
  totalSamples: number;
  /** Currently active zone index (-1 if not actively capturing) */
  activeBinIndex: number;
  isCapturing: boolean;
  /** Live Leave-One-Zone-Out cross-validated error (null until >= 5 zones populated) */
  cvErrorPx: number | null;
  cvErrorDeg: number | null;
  rbfActive: boolean;
}

/**
 * Free-flow Pointer + Eye-Gaze Co-Calibration Trainer.
 * While the user naturally scans the scene with their pointer and follows it with their eyes,
 * velocity-gated fixation/slow-pursuit samples are collected into a balanced 6×4 spatial grid
 * and continuously fit with our LOTO-CV Ridge + RBF solver.
 */
export class PointerGazeTrainer {
  private readonly bins: CalibrationPoint[][] = Array.from(
    { length: COVERAGE_COLS * COVERAGE_ROWS },
    () => []
  );

  private pointerX = 0.5;
  private pointerY = 0.5;
  private prevPointerX = 0.5;
  private prevPointerY = 0.5;
  private pointerInside = false;
  private lastPointerMoveMs = 0;
  private lastFastJumpMs = 0;
  private smoothedSpeed = 0;

  private lastCaptureMs = 0;
  private lastFitMs = 0;
  private samplesSinceFit = 0;
  private lastPopulatedBins = 0;
  private activeBinIndex = -1;
  private isCapturing = false;

  private latestModel: GazeCalibrationModel | null = null;
  private cvErrorPx: number | null = null;
  private cvErrorDeg: number | null = null;

  reset(): void {
    for (const bin of this.bins) bin.length = 0;
    this.smoothedSpeed = 0;
    this.samplesSinceFit = 0;
    this.lastPopulatedBins = 0;
    this.activeBinIndex = -1;
    this.isCapturing = false;
    this.latestModel = null;
    this.cvErrorPx = null;
    this.cvErrorDeg = null;
  }

  /**
   * Seeds the spatial grid with existing calibration points (e.g. from a prior 3-pass calibration)
   * so free-flow scanning builds directly on top of them.
   */
  seedPoints(points: CalibrationPoint[]): void {
    for (const pt of points) {
      const idx = this.coordToBinIndex(pt.targetX, pt.targetY);
      const bin = this.bins[idx];
      bin.push({ ...pt, targetId: `zone_${idx}` });
      if (bin.length > MAX_SAMPLES_PER_BIN) {
        bin.shift();
      }
    }
    this.lastPopulatedBins = this.countPopulatedBins();
  }

  setPointerInside(inside: boolean): void {
    this.pointerInside = inside;
    if (!inside) {
      this.isCapturing = false;
      this.activeBinIndex = -1;
    }
  }

  updatePointer(viewportX: number, viewportY: number, nowMs: number): void {
    const vx = Math.min(1, Math.max(0, viewportX));
    const vy = Math.min(1, Math.max(0, viewportY));

    if (this.lastPointerMoveMs > 0) {
      const dtSec = Math.max(0.004, Math.min(0.25, (nowMs - this.lastPointerMoveMs) / 1000));
      const dist = Math.hypot(vx - this.prevPointerX, vy - this.prevPointerY);
      const speed = dist / dtSec;
      this.smoothedSpeed = this.smoothedSpeed * 0.6 + speed * 0.4;
      if (speed > 0.72) {
        this.lastFastJumpMs = nowMs;
      }
    }

    this.prevPointerX = vx;
    this.prevPointerY = vy;
    this.pointerX = vx;
    this.pointerY = vy;
    this.lastPointerMoveMs = nowMs;
    this.pointerInside = true;
  }

  /**
   * Called on each camera/animation frame during Pointer+Gaze co-training.
   * Captures a clean sample when the user is dwelling or smoothly scanning with open eyes,
   * and incrementally refits the live calibration model.
   */
  tick(
    sampleState: LiveGazeSampleState | null,
    nowMs: number,
    viewportWidth: number,
    viewportHeight: number,
    fovDegrees: number
  ): {
    captured: boolean;
    updatedModel: GazeCalibrationModel | null;
    stats: CoTrainStats;
  } {
    // Decay smoothed speed cleanly when pointer stops moving (user dwelling on a detail!)
    if (this.lastPointerMoveMs > 0 && nowMs - this.lastPointerMoveMs > 50) {
      this.smoothedSpeed *= 0.82;
    }

    const sampleFresh =
      sampleState !== null &&
      !sampleState.blinking &&
      sampleState.openness > 0.44 &&
      nowMs - sampleState.timestampMs < 180;

    // Allow calm dwelling OR gentle slow pursuit (humans track slow pointer motion accurately)
    const settledAfterJump = nowMs - this.lastFastJumpMs >= 135;
    const calmVelocity = this.smoothedSpeed < 0.30;
    // Prevent stale unattended pointer from collecting forever if user walked away (> 4s completely idle)
    const recentlyInteracted = this.lastPointerMoveMs > 0 && nowMs - this.lastPointerMoveMs < 4000;

    let captured = false;
    let updatedModel: GazeCalibrationModel | null = null;

    if (this.pointerInside && sampleFresh && settledAfterJump && calmVelocity && recentlyInteracted) {
      const binIdx = this.coordToBinIndex(this.pointerX, this.pointerY);
      this.activeBinIndex = binIdx;
      this.isCapturing = true;

      if (nowMs - this.lastCaptureMs >= 48) {
        this.lastCaptureMs = nowMs;
        const bin = this.bins[binIdx];
        bin.push({
          features: { ...sampleState.features },
          targetX: this.pointerX,
          targetY: this.pointerY,
          targetId: `zone_${binIdx}`,
        });
        if (bin.length > MAX_SAMPLES_PER_BIN) {
          bin.shift();
        }
        this.samplesSinceFit += 1;
        captured = true;
      }
    } else {
      this.isCapturing = false;
      this.activeBinIndex = -1;
    }

    const populated = this.countPopulatedBins();
    const shouldRefit =
      populated >= MIN_BINS_FOR_FIT &&
      nowMs - this.lastFitMs >= 380 &&
      (populated > this.lastPopulatedBins || this.samplesSinceFit >= 10);

    if (shouldRefit) {
      this.lastFitMs = nowMs;
      this.samplesSinceFit = 0;
      this.lastPopulatedBins = populated;

      const trainingPoints = this.getTrainingPoints();
      const fitted = fitGazeRidgeModel(trainingPoints);
      if (fitted) {
        this.latestModel = fitted;
        const diagPx = Math.hypot(viewportWidth || 1440, viewportHeight || 900);
        const pxPerDeg = Math.max(1, (viewportWidth || 1440) / Math.max(15, fovDegrees));
        this.cvErrorPx = Math.round(fitted.cvRmseNorm * diagPx * 0.72);
        this.cvErrorDeg = Number((this.cvErrorPx / pxPerDeg).toFixed(1));
        updatedModel = fitted;
      }
    }

    return {
      captured,
      updatedModel,
      stats: this.getStats(),
    };
  }

  getTrainingPoints(): CalibrationPoint[] {
    const out: CalibrationPoint[] = [];
    for (const bin of this.bins) {
      if (bin.length >= MIN_SAMPLES_PER_BIN_FOR_FIT) {
        out.push(...bin);
      }
    }
    return out;
  }

  getLatestModel(): GazeCalibrationModel | null {
    return this.latestModel;
  }

  getStats(): CoTrainStats {
    let populatedBins = 0;
    let totalSamples = 0;
    const binFill = this.bins.map((bin) => {
      totalSamples += bin.length;
      if (bin.length >= MIN_SAMPLES_PER_BIN_FOR_FIT) populatedBins += 1;
      return Math.min(1, bin.length / 8);
    });

    return {
      binFill,
      populatedBins,
      totalBins: COVERAGE_COLS * COVERAGE_ROWS,
      totalSamples,
      activeBinIndex: this.activeBinIndex,
      isCapturing: this.isCapturing,
      cvErrorPx: this.cvErrorPx,
      cvErrorDeg: this.cvErrorDeg,
      rbfActive: Boolean(this.latestModel?.rbf),
    };
  }

  private coordToBinIndex(vx: number, vy: number): number {
    const col = Math.min(COVERAGE_COLS - 1, Math.max(0, Math.floor(vx * COVERAGE_COLS)));
    const row = Math.min(COVERAGE_ROWS - 1, Math.max(0, Math.floor(vy * COVERAGE_ROWS)));
    return row * COVERAGE_COLS + col;
  }

  private countPopulatedBins(): number {
    let n = 0;
    for (const bin of this.bins) {
      if (bin.length >= MIN_SAMPLES_PER_BIN_FOR_FIT) n += 1;
    }
    return n;
  }
}
