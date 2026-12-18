import { describe, expect, it } from 'vitest';
import { OneEuroFilter } from '../OneEuroFilter';
import { PointerGazeTrainer } from '../PointerGazeTrainer';
import {
  evaluateCalibrationModel,
  fitGazeRidgeModel,
  getVerificationTargets,
  predictGazeWithModel,
  ROUND_1_ANCHOR_TARGETS,
  selectAdaptiveRefinementTargets,
  trimTargetCluster,
  type CalibrationPoint,
  type GazeFeatureSample,
} from '../RidgeRegression';

/**
 * Deterministic PRNG for reproducible optical calibration accuracy benchmarks.
 */
function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Realistic MacBook Pro top-bezel camera + human eye forward projection model:
 * Includes nonlinear eyeball spherical foreshortening, steeper bottom-screen parallax,
 * corner cubic pincushion warp, slight natural head yaw/pitch, and webcam iris noise.
 */
function simulateMacBookProEyeFeatures(
  tx: number,
  ty: number,
  rand: () => number,
  noiseScale = 0.008
): GazeFeatureSample {
  const dx = tx - 0.5;
  const dy = ty - 0.5;
  const n = () => (rand() + rand() + rand() - 1.5) * noiseScale;

  // Nonlinear local distortion concentrated in MacBook lower corners & horizontal edges
  const cornerWarpX = 0.12 * Math.sin(dx * 5.2) * Math.exp(-Math.pow(ty - 0.85, 2) / 0.12) + 0.07 * dx * dx * dx;
  const cornerWarpY = 0.14 * Math.sin(dy * 4.8) * Math.exp(-Math.pow(tx - 0.82, 2) / 0.14) - 0.09 * dx * dx * (ty > 0.5 ? 1.4 : 0.5);

  const headYaw = dx * 0.24 + 0.02 * Math.sin(ty * 3.1) + n() * 0.4;
  const headPitch = dy * 0.20 + 0.05 + n() * 0.4; // Top-bezel camera sits above gaze plane
  const irisX = dx * 0.88 + cornerWarpX + 0.045 * dx * dy + 0.03 + n();
  const irisY = dy * 0.76 + cornerWarpY - 0.05 * dx * dx + 0.06 + n();
  const irisDiffX = dx * 0.09 + 0.02 * headYaw + n() * 0.6;
  const lookH = dx * 0.68 + 0.06 * cornerWarpX + n();
  const lookV = dy * 0.62 + 0.07 * cornerWarpY + n();
  const faceX = 0.03 + dx * 0.04 + n() * 0.3;
  const faceY = -0.05 + dy * 0.03 + n() * 0.3;
  const faceScale = 0.175 + 0.006 * (0.5 - ty) + n() * 0.2;

  return {
    irisX,
    irisY,
    irisDiffX,
    headYaw,
    headPitch,
    lookH,
    lookV,
    faceX,
    faceY,
    faceScale,
  };
}

function generateDenseTestGrid(rand: () => number): CalibrationPoint[] {
  const pts: CalibrationPoint[] = [];
  for (let r = 0; r < 6; r += 1) {
    for (let c = 0; c < 6; c += 1) {
      const tx = 0.08 + (c / 5) * 0.84;
      const ty = 0.10 + (r / 5) * 0.80;
      for (let k = 0; k < 6; k += 1) {
        pts.push({
          features: simulateMacBookProEyeFeatures(tx, ty, rand, 0.006),
          targetX: tx,
          targetY: ty,
          targetId: `eval_${r}_${c}`,
        });
      }
    }
  }
  return pts;
}

describe('OneEuroFilter', () => {
  it('suppresses high-frequency jitter during fixation while snapping cleanly on saccades', () => {
    const f = new OneEuroFilter(1.0, 0.08, 1.0);
    let t = 0;
    const outputs: number[] = [];

    for (let i = 0; i < 30; i += 1) {
      t += 33.3;
      const noisy = 0.5 + (i % 2 === 0 ? 0.025 : -0.025);
      outputs.push(f.filter(noisy, t));
    }
    const steadyDev = Math.max(...outputs.slice(-10).map((v) => Math.abs(v - 0.5)));
    expect(steadyDev).toBeLessThan(0.015);

    let val = 0.5;
    for (let i = 0; i < 12; i += 1) {
      t += 33.3;
      val = f.filter(0.9, t);
    }
    expect(val).toBeGreaterThan(0.84);
  });
});

describe('Robust Outlier Trimming & Multi-Round Adaptive Calibration', () => {
  it('rejects corrupted glance-away / blink outlier frames inside a target cluster', () => {
    const rand = mulberry32(42);
    const cluster: CalibrationPoint[] = [];
    for (let i = 0; i < 12; i += 1) {
      cluster.push({
        features: simulateMacBookProEyeFeatures(0.25, 0.75, rand, 0.005),
        targetX: 0.25,
        targetY: 0.75,
        targetId: 't0',
      });
    }
    // Inject 3 severe glance-away outliers
    for (let i = 0; i < 3; i += 1) {
      cluster.push({
        features: simulateMacBookProEyeFeatures(0.95, 0.1, rand, 0.005),
        targetX: 0.25,
        targetY: 0.75,
        targetId: 't0',
      });
    }

    const cleaned = trimTargetCluster(cluster);
    expect(cleaned.length).toBeLessThan(cluster.length);
    const meanIrisX = cleaned.reduce((s, p) => s + p.features.irisX, 0) / cleaned.length;
    // True irisX at tx=0.25 is negative (~ -0.2); outliers at tx=0.95 would have dragged it positive
    expect(meanIrisX).toBeLessThan(-0.1);
  });

  it('measurably reduces true held-out screen error across Passes 1 -> 2 -> 3 on MacBook Pro optical model', () => {
    const rand = mulberry32(1337);
    const denseHoldout = generateDenseTestGrid(rand);

    const sampleTargets = (
      coords: Array<{ x: number; y: number }>,
      prefix: string,
      framesPerDot = 12
    ): CalibrationPoint[] => {
      const out: CalibrationPoint[] = [];
      coords.forEach((pt, idx) => {
        for (let k = 0; k < framesPerDot; k += 1) {
          out.push({
            features: simulateMacBookProEyeFeatures(pt.x, pt.y, rand, 0.008),
            targetX: pt.x,
            targetY: pt.y,
            targetId: `${prefix}_${idx}`,
          });
        }
      });
      return out;
    };

    // Pass 1: 9 anchor targets -> Fit -> Measure on Pass 1 Verification targets
    const trainData: CalibrationPoint[] = sampleTargets(ROUND_1_ANCHOR_TARGETS, 'p1');
    const sampledCoords = [...ROUND_1_ANCHOR_TARGETS];
    const modelPass1 = fitGazeRidgeModel(trainData);
    expect(modelPass1).not.toBeNull();
    const holdoutPass1 = evaluateCalibrationModel(modelPass1!, denseHoldout, 1512, 982, 46);

    const verify1 = sampleTargets(getVerificationTargets(1), 'v1', 10);
    const report1 = evaluateCalibrationModel(modelPass1!, verify1, 1512, 982, 46);
    trainData.push(...verify1);
    sampledCoords.push(...getVerificationTargets(1));

    // Pass 2: 6 adaptive high-error targets -> Fit -> Measure
    const adaptive2 = selectAdaptiveRefinementTargets(report1.targets, sampledCoords, 6);
    expect(adaptive2.length).toBe(6);
    trainData.push(...sampleTargets(adaptive2, 'p2'));
    sampledCoords.push(...adaptive2);

    const modelPass2 = fitGazeRidgeModel(trainData);
    expect(modelPass2).not.toBeNull();
    const holdoutPass2 = evaluateCalibrationModel(modelPass2!, denseHoldout, 1512, 982, 46);

    const verify2 = sampleTargets(getVerificationTargets(2), 'v2', 10);
    const report2 = evaluateCalibrationModel(modelPass2!, verify2, 1512, 982, 46);
    trainData.push(...verify2);
    sampledCoords.push(...getVerificationTargets(2));

    // Pass 3: 6 adaptive precision targets -> Fit -> Final dense holdout verification
    const adaptive3 = selectAdaptiveRefinementTargets(report2.targets, sampledCoords, 6);
    expect(adaptive3.length).toBe(6);
    trainData.push(...sampleTargets(adaptive3, 'p3'));

    const modelPass3 = fitGazeRidgeModel(trainData);
    expect(modelPass3).not.toBeNull();
    const holdoutPass3 = evaluateCalibrationModel(modelPass3!, denseHoldout, 1512, 982, 46);

    // Log benchmark metrics for clear verification visibility
    console.log(
      `[Calibration Benchmark 1512x982 MBP] Pass 1: ${holdoutPass1.meanErrorPx.toFixed(1)}px (${holdoutPass1.meanErrorDeg.toFixed(2)}°, max ${holdoutPass1.maxErrorPx.toFixed(0)}px)` +
        ` -> Pass 2: ${holdoutPass2.meanErrorPx.toFixed(1)}px (${holdoutPass2.meanErrorDeg.toFixed(2)}°, rbf=${Boolean(modelPass2!.rbf)})` +
        ` -> Pass 3: ${holdoutPass3.meanErrorPx.toFixed(1)}px (${holdoutPass3.meanErrorDeg.toFixed(2)}°, max ${holdoutPass3.maxErrorPx.toFixed(0)}px, rbf=${Boolean(modelPass3!.rbf)})`
    );

    // Must dramatically improve from Pass 1 -> Pass 3 AND reach tight precision (< 1.5° visual error)
    expect(holdoutPass2.meanErrorPx).toBeLessThan(holdoutPass1.meanErrorPx);
    expect(holdoutPass3.meanErrorPx).toBeLessThan(holdoutPass1.meanErrorPx * 0.72);
    expect(holdoutPass3.meanErrorDeg).toBeLessThan(1.4);

    // Sanity check single prediction bounds
    const pred = predictGazeWithModel(modelPass3!, simulateMacBookProEyeFeatures(0.75, 0.3, rand, 0));
    expect(Math.abs(pred.x - 0.75)).toBeLessThan(0.05);
    expect(Math.abs(pred.y - 0.3)).toBeLessThan(0.05);
  });
});

describe('Free-Flow Pointer + Gaze Co-Calibration Trainer', () => {
  it('ignores blinks & fast mouse flicks, balances 24 zones, and learns high-accuracy tracking', () => {
    const rand = mulberry32(9001);
    const denseHoldout = generateDenseTestGrid(rand);
    const trainer = new PointerGazeTrainer();

    let nowMs = 1000;

    // 1. Fast flick across screen -> must NOT capture samples
    trainer.updatePointer(0.1, 0.1, nowMs);
    nowMs += 16;
    trainer.updatePointer(0.9, 0.9, nowMs);
    const flickTick = trainer.tick(
      {
        features: simulateMacBookProEyeFeatures(0.9, 0.9, rand, 0.006),
        blinking: false,
        openness: 0.95,
        timestampMs: nowMs,
      },
      nowMs,
      1512,
      982,
      46
    );
    expect(flickTick.captured).toBe(false);

    // 2. Blink frame while stationary -> must NOT capture
    nowMs += 300;
    trainer.updatePointer(0.5, 0.5, nowMs);
    const blinkTick = trainer.tick(
      {
        features: simulateMacBookProEyeFeatures(0.5, 0.5, rand, 0.006),
        blinking: true,
        openness: 0.1,
        timestampMs: nowMs,
      },
      nowMs,
      1512,
      982,
      46
    );
    expect(blinkTick.captured).toBe(false);

    // 3. Free-flow scan across 18 zones across the screen with brief pauses (~450ms per zone)
    const scanPath: Array<[number, number]> = [
      [0.10, 0.14], [0.30, 0.14], [0.52, 0.14], [0.74, 0.14], [0.90, 0.15],
      [0.90, 0.40], [0.72, 0.42], [0.50, 0.45], [0.28, 0.42], [0.10, 0.44],
      [0.10, 0.68], [0.32, 0.68], [0.52, 0.66], [0.74, 0.68], [0.90, 0.68],
      [0.88, 0.88], [0.50, 0.88], [0.12, 0.88],
    ];

    for (const [px, py] of scanPath) {
      // Simulate arriving and dwelling gently for ~500ms
      nowMs += 200;
      trainer.updatePointer(px, py, nowMs);
      for (let step = 0; step < 12; step += 1) {
        nowMs += 55;
        const jx = Math.min(0.98, Math.max(0.02, px + (step - 6) * 0.002));
        const jy = Math.min(0.98, Math.max(0.02, py + (step - 6) * 0.0015));
        trainer.updatePointer(jx, jy, nowMs);
        trainer.tick(
          {
            features: simulateMacBookProEyeFeatures(jx, jy, rand, 0.007),
            blinking: false,
            openness: 0.94,
            timestampMs: nowMs,
          },
          nowMs,
          1512,
          982,
          46
        );
      }
    }

    const stats = trainer.getStats();
    const model = trainer.getLatestModel();
    expect(stats.populatedBins).toBeGreaterThanOrEqual(16);
    expect(model).not.toBeNull();

    const holdout = evaluateCalibrationModel(model!, denseHoldout, 1512, 982, 46);
    console.log(
      `[Free-Flow Pointer+Gaze 1512x982 MBP] Zones=${stats.populatedBins}/24, Holdout Mean=${holdout.meanErrorPx.toFixed(1)}px (${holdout.meanErrorDeg.toFixed(2)}°), RBF=${Boolean(model!.rbf)}`
    );
    expect(holdout.meanErrorDeg).toBeLessThan(1.4);
  });
});
