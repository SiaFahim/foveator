import { describe, expect, it } from 'vitest';
import { OneEuroFilter } from '../OneEuroFilter';
import {
  fitGazeRidgeModel,
  predictGazeWithModel,
  type CalibrationPoint,
  type GazeFeatureSample,
} from '../RidgeRegression';

describe('OneEuroFilter', () => {
  it('suppresses high-frequency jitter during fixation while snapping cleanly on saccades', () => {
    const f = new OneEuroFilter(1.0, 0.08, 1.0);
    let t = 0;
    const outputs: number[] = [];

    // Noisy fixation around 0.50
    for (let i = 0; i < 30; i += 1) {
      t += 33.3;
      const noisy = 0.5 + (i % 2 === 0 ? 0.025 : -0.025);
      outputs.push(f.filter(noisy, t));
    }
    const steadyDev = Math.max(...outputs.slice(-10).map((v) => Math.abs(v - 0.5)));
    expect(steadyDev).toBeLessThan(0.015);

    // Sudden saccade jump to 0.90
    let val = 0.5;
    for (let i = 0; i < 12; i += 1) {
      t += 33.3;
      val = f.filter(0.9, t);
    }
    expect(val).toBeGreaterThan(0.84);
  });
});

describe('2nd-Order Polynomial Ridge Regression Gaze Calibration', () => {
  it('recovers screen coordinates accurately across a 9-point nonlinear gaze grid', () => {
    const targets = [
      [0.12, 0.15],
      [0.5, 0.15],
      [0.88, 0.15],
      [0.12, 0.5],
      [0.5, 0.5],
      [0.88, 0.5],
      [0.12, 0.85],
      [0.5, 0.85],
      [0.88, 0.85],
    ];

    const syntheticFeatures = (tx: number, ty: number): GazeFeatureSample => {
      const dx = tx - 0.5;
      const dy = ty - 0.5;
      return {
        irisX: dx * 0.9 + 0.04 * dx * dy + 0.05,
        irisY: dy * 0.8 - 0.03 * dx * dx - 0.02,
        headYaw: dx * 0.25,
        headPitch: dy * 0.18,
        lookH: dx * 0.65,
        lookV: dy * 0.6,
      };
    };

    const points: CalibrationPoint[] = [];
    for (const [tx, ty] of targets) {
      for (let k = 0; k < 6; k += 1) {
        points.push({
          features: syntheticFeatures(tx, ty),
          targetX: tx,
          targetY: ty,
        });
      }
    }

    const model = fitGazeRidgeModel(points, 0.02);
    expect(model).not.toBeNull();
    expect(model!.rmseNorm).toBeLessThan(0.03);

    const testPred = predictGazeWithModel(model!, syntheticFeatures(0.75, 0.3));
    expect(Math.abs(testPred.x - 0.75)).toBeLessThan(0.04);
    expect(Math.abs(testPred.y - 0.3)).toBeLessThan(0.04);
  });
});
