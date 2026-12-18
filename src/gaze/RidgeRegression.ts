/**
 * Compact 2nd-order Polynomial Ridge Regression solver for webcam eye-gaze calibration.
 * Maps a raw eye/head feature vector f = [irisX, irisY, headYaw, headPitch, lookH, lookV]
 * into normalized screen coordinates (screenX, screenY) in [0, 1].
 */

export interface GazeFeatureSample {
  /** Normalized horizontal iris position averaged across both eyes (roughly -1..1) */
  irisX: number;
  /** Normalized vertical iris position averaged across both eyes (roughly -1..1) */
  irisY: number;
  /** Head yaw in radians */
  headYaw: number;
  /** Head pitch in radians */
  headPitch: number;
  /** Eye-look horizontal blendshape signal (-1..1) */
  lookH: number;
  /** Eye-look vertical blendshape signal (-1..1) */
  lookV: number;
}

export interface CalibrationPoint {
  features: GazeFeatureSample;
  targetX: number;
  targetY: number;
}

export interface GazeCalibrationModel {
  weightsX: number[];
  weightsY: number[];
  rmseNorm: number;
  sampleCount: number;
}

export function expandFeatures(f: GazeFeatureSample): number[] {
  return [
    1,
    f.irisX,
    f.irisY,
    f.headYaw,
    f.headPitch,
    f.lookH,
    f.lookV,
    f.irisX * f.irisX,
    f.irisY * f.irisY,
    f.irisX * f.irisY,
  ];
}

/**
 * Solves A * x = b using Gaussian elimination with partial pivoting.
 */
function solveLinearSystem(A: number[][], b: number[]): number[] | null {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]]);

  for (let col = 0; col < n; col += 1) {
    let pivotRow = col;
    let maxAbs = Math.abs(M[col][col]);
    for (let r = col + 1; r < n; r += 1) {
      const val = Math.abs(M[r][col]);
      if (val > maxAbs) {
        maxAbs = val;
        pivotRow = r;
      }
    }
    if (maxAbs < 1e-10) {
      return null;
    }
    if (pivotRow !== col) {
      const tmp = M[col];
      M[col] = M[pivotRow];
      M[pivotRow] = tmp;
    }

    const pivot = M[col][col];
    for (let c = col; c <= n; c += 1) {
      M[col][c] /= pivot;
    }

    for (let r = 0; r < n; r += 1) {
      if (r === col) continue;
      const factor = M[r][col];
      if (Math.abs(factor) < 1e-12) continue;
      for (let c = col; c <= n; c += 1) {
        M[r][c] -= factor * M[col][c];
      }
    }
  }

  return M.map((row) => row[n]);
}

export function fitGazeRidgeModel(
  samples: CalibrationPoint[],
  lambda = 0.08
): GazeCalibrationModel | null {
  if (samples.length < 5) return null;

  const X = samples.map((s) => expandFeatures(s.features));
  const d = X[0].length;

  // Normal equations: (X^T X + lambda * I_reg) w = X^T y
  // Bias term index 0 is unregularized (tiny epsilon only for numerical stability)
  const XtX: number[][] = Array.from({ length: d }, () => Array<number>(d).fill(0));
  const XtyX: number[] = Array<number>(d).fill(0);
  const XtyY: number[] = Array<number>(d).fill(0);

  for (let i = 0; i < samples.length; i += 1) {
    const row = X[i];
    const tx = samples[i].targetX;
    const ty = samples[i].targetY;
    for (let j = 0; j < d; j += 1) {
      XtyX[j] += row[j] * tx;
      XtyY[j] += row[j] * ty;
      for (let k = j; k < d; k += 1) {
        XtX[j][k] += row[j] * row[k];
      }
    }
  }

  for (let j = 0; j < d; j += 1) {
    for (let k = 0; k < j; k += 1) {
      XtX[j][k] = XtX[k][j];
    }
    // Stronger regularization on quadratic terms (7, 8, 9) so extrapolations never blow up
    const reg = j === 0 ? 1e-6 : j >= 7 ? lambda * 2.5 : lambda;
    XtX[j][j] += reg;
  }

  const weightsX = solveLinearSystem(XtX, XtyX);
  const weightsY = solveLinearSystem(XtX, XtyY);
  if (!weightsX || !weightsY) return null;

  let errSqSum = 0;
  for (let i = 0; i < samples.length; i += 1) {
    const pred = predictGazeWithModel({ weightsX, weightsY, rmseNorm: 0, sampleCount: samples.length }, samples[i].features);
    const dx = pred.x - samples[i].targetX;
    const dy = pred.y - samples[i].targetY;
    errSqSum += dx * dx + dy * dy;
  }

  return {
    weightsX,
    weightsY,
    rmseNorm: Math.sqrt(errSqSum / samples.length),
    sampleCount: samples.length,
  };
}

export function predictGazeWithModel(
  model: GazeCalibrationModel,
  features: GazeFeatureSample
): { x: number; y: number } {
  const phi = expandFeatures(features);
  let x = 0;
  let y = 0;
  for (let i = 0; i < phi.length; i += 1) {
    x += model.weightsX[i] * phi[i];
    y += model.weightsY[i] * phi[i];
  }
  return {
    x: Math.min(1, Math.max(0, x)),
    y: Math.min(1, Math.max(0, y)),
  };
}
