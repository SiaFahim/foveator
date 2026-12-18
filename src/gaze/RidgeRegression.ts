/**
 * Adaptive Multi-Round Eye-Gaze Calibration Solver:
 * - Roll- & eyelid-droop-invariant binocular iris + head-pose + camera-distance features
 * - MAD outlier trimming per target cluster
 * - Z-score feature standardization
 * - Leave-One-Target-Out Cross-Validated (LOTO-CV) dual-axis Ridge Regression (separate lambdaX / lambdaY)
 * - Optional Gaussian RBF Kernel Ridge residual layer (auto-enabled in rounds 2–3 ONLY when it beats
 *   pure polynomial on LOTO-CV, eliminating MacBook top-bezel parallax & corner lens warp)
 * - Closed-loop verification error evaluator & adaptive high-error target generator
 */

export interface GazeFeatureSample {
  /** Binocular average horizontal iris position relative to eye-corner midpoint (-1..1, screen-right positive) */
  irisX: number;
  /** Binocular average vertical iris position relative to eye-corner axis (eyelid-droop invariant, down positive) */
  irisY: number;
  /** Inter-eye horizontal iris asymmetry (vergence & yaw parallax cue) */
  irisDiffX: number;
  /** Head yaw in radians (looking right positive) */
  headYaw: number;
  /** Head pitch in radians (looking down positive) */
  headPitch: number;
  /** Eye-look horizontal blendshape signal (-1..1) */
  lookH: number;
  /** Eye-look vertical blendshape signal (-1..1) */
  lookV: number;
  /** Mirrored horizontal head position in camera frame (-1..1) */
  faceX: number;
  /** Vertical head position in camera frame (-1..1) */
  faceY: number;
  /** Normalized inter-ocular distance (distance-to-camera proxy, typically ~0.10..0.28) */
  faceScale: number;
}

export interface CalibrationPoint {
  features: GazeFeatureSample;
  targetX: number;
  targetY: number;
  /** Distinct fixation target identifier so LOTO-CV holds out full target clusters */
  targetId?: string;
}

export interface TargetErrorMeasurement {
  targetX: number;
  targetY: number;
  predictedX: number;
  predictedY: number;
  errorNorm: number;
  errorPx: number;
  errorDeg: number;
}

export interface VerificationReport {
  targets: TargetErrorMeasurement[];
  meanErrorPx: number;
  rmsePx: number;
  maxErrorPx: number;
  meanErrorDeg: number;
  meanErrorNorm: number;
  grade: 'Precision Lock' | 'High Accuracy' | 'Good' | 'Needs Refinement';
}

interface RbfResidualLayer {
  centers: number[][];
  alphaX: number[];
  alphaY: number[];
  sigma: number;
}

export interface GazeCalibrationModel {
  featureMeans: number[];
  featureStds: number[];
  weightsX: number[];
  weightsY: number[];
  lambdaX: number;
  lambdaY: number;
  rbf: RbfResidualLayer | null;
  cvRmseNorm: number;
  rmseNorm: number;
  sampleCount: number;
  targetCount: number;
}

const LAMBDA_GRID = [0.02, 0.06, 0.16, 0.42, 1.1, 2.8, 7.0];
const RBF_SIGMAS = [1.1, 1.7, 2.5];
const RBF_GAMMAS = [0.15, 0.5, 1.5, 4.0];

/**
 * 15 raw non-bias features (index 0 bias is handled separately after standardization).
 * Captures linear eye+head+position terms plus MacBook top-bezel parallax interactions.
 */
export function extractRawBasis(f: GazeFeatureSample): number[] {
  return [
    f.irisX,
    f.irisY,
    f.irisDiffX,
    f.headYaw,
    f.headPitch,
    f.lookH,
    f.lookV,
    f.faceX,
    f.faceY,
    f.faceScale,
    f.irisX * f.irisX,
    f.irisY * f.irisY,
    f.irisX * f.irisY,
    f.irisX * f.headYaw,
    f.irisY * f.headPitch,
  ];
}

/** 6 core standardized gaze dimensions used for local Gaussian RBF residual refinement */
function extractRbfCoord(standardizedPhiNoBias: number[]): number[] {
  // irisX, irisY, headYaw, headPitch, lookH, lookV
  return [
    standardizedPhiNoBias[0],
    standardizedPhiNoBias[1],
    standardizedPhiNoBias[3],
    standardizedPhiNoBias[4],
    standardizedPhiNoBias[5],
    standardizedPhiNoBias[6],
  ];
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? 0.5 * (sorted[mid - 1] + sorted[mid]) : sorted[mid];
}

/**
 * Robust outlier trimming for a cluster of frames captured on a single fixation dot.
 * Rejects the 25% most distant frames (blinks, late saccade arrivals, micro-glances).
 */
export function trimTargetCluster(samples: CalibrationPoint[]): CalibrationPoint[] {
  if (samples.length <= 4) return samples;

  const coreKeys: Array<keyof GazeFeatureSample> = [
    'irisX',
    'irisY',
    'lookH',
    'lookV',
    'headYaw',
    'headPitch',
  ];

  const med: Record<string, number> = {};
  const scale: Record<string, number> = {};

  for (const key of coreKeys) {
    const vals = samples.map((s) => s.features[key]);
    const m = median(vals);
    med[key] = m;
    const mad = median(vals.map((v) => Math.abs(v - m)));
    scale[key] = Math.max(0.015, mad * 1.4826);
  }

  const scored = samples.map((s) => {
    let distSq = 0;
    for (const key of coreKeys) {
      const z = (s.features[key] - med[key]) / scale[key];
      distSq += z * z;
    }
    return { sample: s, distSq };
  });

  scored.sort((a, b) => a.distSq - b.distSq);
  const keepCount = Math.max(4, Math.ceil(scored.length * 0.75));
  return scored.slice(0, keepCount).map((entry) => entry.sample);
}

/**
 * Average feature vector of a clean cluster (for centroid-level evaluation & RBF centers).
 */
export function averageFeatures(samples: GazeFeatureSample[]): GazeFeatureSample {
  const n = Math.max(1, samples.length);
  const acc: GazeFeatureSample = {
    irisX: 0,
    irisY: 0,
    irisDiffX: 0,
    headYaw: 0,
    headPitch: 0,
    lookH: 0,
    lookV: 0,
    faceX: 0,
    faceY: 0,
    faceScale: 0,
  };
  for (const s of samples) {
    acc.irisX += s.irisX;
    acc.irisY += s.irisY;
    acc.irisDiffX += s.irisDiffX;
    acc.headYaw += s.headYaw;
    acc.headPitch += s.headPitch;
    acc.lookH += s.lookH;
    acc.lookV += s.lookV;
    acc.faceX += s.faceX;
    acc.faceY += s.faceY;
    acc.faceScale += s.faceScale;
  }
  acc.irisX /= n;
  acc.irisY /= n;
  acc.irisDiffX /= n;
  acc.headYaw /= n;
  acc.headPitch /= n;
  acc.lookH /= n;
  acc.lookV /= n;
  acc.faceX /= n;
  acc.faceY /= n;
  acc.faceScale /= n;
  return acc;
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

function fitRidge1D(X: number[][], y: number[], lambda: number): number[] | null {
  const d = X[0].length;
  const XtX: number[][] = Array.from({ length: d }, () => Array<number>(d).fill(0));
  const Xty: number[] = Array<number>(d).fill(0);

  for (let i = 0; i < X.length; i += 1) {
    const row = X[i];
    const yi = y[i];
    for (let j = 0; j < d; j += 1) {
      Xty[j] += row[j] * yi;
      for (let k = j; k < d; k += 1) {
        XtX[j][k] += row[j] * row[k];
      }
    }
  }

  for (let j = 0; j < d; j += 1) {
    for (let k = 0; k < j; k += 1) {
      XtX[j][k] = XtX[k][j];
    }
    // Index 0 is bias (unpenalized); indices >= 11 are quadratic/interaction terms (stronger penalty)
    const reg = j === 0 ? 1e-6 : j >= 11 ? lambda * 2.2 : lambda;
    XtX[j][j] += reg;
  }

  return solveLinearSystem(XtX, Xty);
}

function dot(a: number[], b: number[]): number {
  let s = 0;
  for (let i = 0; i < a.length; i += 1) {
    s += a[i] * b[i];
  }
  return s;
}

function sqDist(a: number[], b: number[]): number {
  let s = 0;
  for (let i = 0; i < a.length; i += 1) {
    const d = a[i] - b[i];
    s += d * d;
  }
  return s;
}

function groupByTarget(samples: CalibrationPoint[]): CalibrationPoint[][] {
  const groups = new Map<string, CalibrationPoint[]>();
  for (const s of samples) {
    const key =
      s.targetId || `${Math.round(s.targetX * 1000)}_${Math.round(s.targetY * 1000)}`;
    const bucket = groups.get(key);
    if (bucket) bucket.push(s);
    else groups.set(key, [s]);
  }
  return Array.from(groups.values());
}

/**
 * Selects the optimal regularization lambda for 1D regression using Leave-One-Target-Out CV.
 * Uses target-cluster centroids so every spatial location has balanced leverage.
 */
function selectLambdaLotoCv(
  clusterCentroidsX: number[][],
  clusterTargets: number[],
  fallbackLambda: number
): { bestLambda: number; bestMse: number } {
  const m = clusterCentroidsX.length;
  if (m < 5) {
    return { bestLambda: fallbackLambda, bestMse: Number.POSITIVE_INFINITY };
  }

  let bestLambda = fallbackLambda;
  let bestMse = Number.POSITIVE_INFINITY;

  for (const lam of LAMBDA_GRID) {
    let errSq = 0;
    let validFolds = 0;

    for (let hold = 0; hold < m; hold += 1) {
      const trainX: number[][] = [];
      const trainY: number[] = [];
      for (let i = 0; i < m; i += 1) {
        if (i === hold) continue;
        trainX.push(clusterCentroidsX[i]);
        trainY.push(clusterTargets[i]);
      }
      const w = fitRidge1D(trainX, trainY, lam);
      if (!w) continue;
      const pred = dot(w, clusterCentroidsX[hold]);
      const diff = pred - clusterTargets[hold];
      errSq += diff * diff;
      validFolds += 1;
    }

    if (validFolds === m) {
      const mse = errSq / m;
      if (mse < bestMse) {
        bestMse = mse;
        bestLambda = lam;
      }
    }
  }

  return { bestLambda, bestMse };
}

function fitRbfResidualWeights(
  centers: number[][],
  residualsX: number[],
  residualsY: number[],
  sigma: number,
  gamma: number
): { alphaX: number[]; alphaY: number[] } | null {
  const m = centers.length;
  const twoSigSq = 2 * sigma * sigma;
  const K: number[][] = Array.from({ length: m }, () => Array<number>(m).fill(0));
  for (let i = 0; i < m; i += 1) {
    K[i][i] = 1 + gamma;
    for (let j = i + 1; j < m; j += 1) {
      const kVal = Math.exp(-sqDist(centers[i], centers[j]) / twoSigSq);
      K[i][j] = kVal;
      K[j][i] = kVal;
    }
  }
  const alphaX = solveLinearSystem(K, residualsX);
  const alphaY = solveLinearSystem(K, residualsY);
  if (!alphaX || !alphaY) return null;
  return { alphaX, alphaY };
}

function evalRbfPoint(
  z: number[],
  centers: number[][],
  alphaX: number[],
  alphaY: number[],
  sigma: number
): { dx: number; dy: number } {
  const twoSigSq = 2 * sigma * sigma;
  let dx = 0;
  let dy = 0;
  for (let i = 0; i < centers.length; i += 1) {
    const k = Math.exp(-sqDist(z, centers[i]) / twoSigSq);
    dx += alphaX[i] * k;
    dy += alphaY[i] * k;
  }
  return { dx, dy };
}

/**
 * Fits the complete Adaptive Calibration Model:
 * 1. Trims outlier frames within each fixation target cluster.
 * 2. Standardizes all 15 basis features.
 * 3. Uses LOTO-CV to pick optimal (lambdaX, lambdaY) for global Ridge polynomial.
 * 4. When >= 12 distinct targets exist (Rounds 2–3), tests a Gaussian RBF residual layer
 *    via LOTO-CV and enables it ONLY if it strictly reduces out-of-target error.
 */
export function fitGazeRidgeModel(
  rawSamples: CalibrationPoint[],
  defaultLambda = 0.25
): GazeCalibrationModel | null {
  if (rawSamples.length < 5) return null;

  // Group by target & trim outliers per cluster
  const rawClusters = groupByTarget(rawSamples);
  const cleanedClusters = rawClusters.map((c) => trimTargetCluster(c));
  const cleanedSamples = cleanedClusters.flat();
  if (cleanedSamples.length < 5) return null;

  // Compute standardization stats across cleaned samples
  const rawMatrix = cleanedSamples.map((s) => extractRawBasis(s.features));
  const rawDim = rawMatrix[0].length;
  const means = Array<number>(rawDim).fill(0);
  const stds = Array<number>(rawDim).fill(0);

  for (const row of rawMatrix) {
    for (let j = 0; j < rawDim; j += 1) means[j] += row[j];
  }
  for (let j = 0; j < rawDim; j += 1) means[j] /= rawMatrix.length;

  for (const row of rawMatrix) {
    for (let j = 0; j < rawDim; j += 1) {
      const diff = row[j] - means[j];
      stds[j] += diff * diff;
    }
  }
  for (let j = 0; j < rawDim; j += 1) {
    const sd = Math.sqrt(stds[j] / rawMatrix.length);
    stds[j] = sd > 1e-4 ? sd : 1;
  }

  const standardizeWithBias = (raw: number[]): number[] => {
    const out = new Array<number>(rawDim + 1);
    out[0] = 1;
    for (let j = 0; j < rawDim; j += 1) {
      out[j + 1] = (raw[j] - means[j]) / stds[j];
    }
    return out;
  };

  // Build target-level centroids (balanced weighting regardless of slight frame count differences)
  const centroidPhi: number[][] = [];
  const centroidRbfCoords: number[][] = [];
  const centroidTx: number[] = [];
  const centroidTy: number[] = [];

  for (const cluster of cleanedClusters) {
    const avgF = averageFeatures(cluster.map((c) => c.features));
    const phi = standardizeWithBias(extractRawBasis(avgF));
    centroidPhi.push(phi);
    centroidRbfCoords.push(extractRbfCoord(phi.slice(1)));
    let sumTx = 0;
    let sumTy = 0;
    for (const pt of cluster) {
      sumTx += pt.targetX;
      sumTy += pt.targetY;
    }
    centroidTx.push(sumTx / cluster.length);
    centroidTy.push(sumTy / cluster.length);
  }

  // Select lambdaX and lambdaY independently via LOTO-CV
  const cvX = selectLambdaLotoCv(centroidPhi, centroidTx, defaultLambda);
  const cvY = selectLambdaLotoCv(centroidPhi, centroidTy, defaultLambda);

  // Fit full polynomial on balanced target centroids (with gentle blend of per-sample variance)
  const weightsX = fitRidge1D(centroidPhi, centroidTx, cvX.bestLambda);
  const weightsY = fitRidge1D(centroidPhi, centroidTy, cvY.bestLambda);
  if (!weightsX || !weightsY) return null;

  const baseCvRmse = Math.sqrt(
    (Number.isFinite(cvX.bestMse) ? cvX.bestMse : 0) +
      (Number.isFinite(cvY.bestMse) ? cvY.bestMse : 0)
  );

  // Stage 2: Evaluate Gaussian RBF local residual layer via true nested LOTO-CV when >= 12 targets
  let rbfLayer: RbfResidualLayer | null = null;
  let bestCombinedCvRmse = baseCvRmse;

  if (centroidPhi.length >= 12) {
    // First compute true held-out poly predictions per target so RBF CV doesn't leak in-sample poly fit
    const m = centroidPhi.length;
    const heldOutPolyPredX = new Array<number>(m);
    const heldOutPolyPredY = new Array<number>(m);
    const foldWeights: Array<{ wx: number[]; wy: number[] } | null> = new Array(m).fill(null);

    let allFoldsValid = true;
    for (let hold = 0; hold < m; hold += 1) {
      const trX: number[][] = [];
      const trTx: number[] = [];
      const trTy: number[] = [];
      for (let i = 0; i < m; i += 1) {
        if (i === hold) continue;
        trX.push(centroidPhi[i]);
        trTx.push(centroidTx[i]);
        trTy.push(centroidTy[i]);
      }
      const wx = fitRidge1D(trX, trTx, cvX.bestLambda);
      const wy = fitRidge1D(trX, trTy, cvY.bestLambda);
      if (!wx || !wy) {
        allFoldsValid = false;
        break;
      }
      foldWeights[hold] = { wx, wy };
      heldOutPolyPredX[hold] = dot(wx, centroidPhi[hold]);
      heldOutPolyPredY[hold] = dot(wy, centroidPhi[hold]);
    }

    if (allFoldsValid) {
      let bestSigma = RBF_SIGMAS[1];
      let bestGamma = RBF_GAMMAS[1];

      for (const sigma of RBF_SIGMAS) {
        for (const gamma of RBF_GAMMAS) {
          let errSq = 0;
          let valid = true;

          for (let hold = 0; hold < m; hold += 1) {
            const fw = foldWeights[hold]!;
            const trCenters: number[][] = [];
            const trResX: number[] = [];
            const trResY: number[] = [];

            for (let i = 0; i < m; i += 1) {
              if (i === hold) continue;
              trCenters.push(centroidRbfCoords[i]);
              trResX.push(centroidTx[i] - dot(fw.wx, centroidPhi[i]));
              trResY.push(centroidTy[i] - dot(fw.wy, centroidPhi[i]));
            }

            const fit = fitRbfResidualWeights(trCenters, trResX, trResY, sigma, gamma);
            if (!fit) {
              valid = false;
              break;
            }
            const corr = evalRbfPoint(
              centroidRbfCoords[hold],
              trCenters,
              fit.alphaX,
              fit.alphaY,
              sigma
            );
            const dx = heldOutPolyPredX[hold] + corr.dx - centroidTx[hold];
            const dy = heldOutPolyPredY[hold] + corr.dy - centroidTy[hold];
            errSq += dx * dx + dy * dy;
          }

          if (valid) {
            const candidateRmse = Math.sqrt(errSq / m);
            // Only enable RBF if it meaningfully improves held-out LOTO-CV error (at least 2%)
            if (candidateRmse < bestCombinedCvRmse * 0.98) {
              bestCombinedCvRmse = candidateRmse;
              bestSigma = sigma;
              bestGamma = gamma;
            }
          }
        }
      }

      if (bestCombinedCvRmse < baseCvRmse * 0.98) {
        const fullResX = centroidPhi.map((phi, i) => centroidTx[i] - dot(weightsX, phi));
        const fullResY = centroidPhi.map((phi, i) => centroidTy[i] - dot(weightsY, phi));
        const fullRbf = fitRbfResidualWeights(
          centroidRbfCoords,
          fullResX,
          fullResY,
          bestSigma,
          bestGamma
        );
        if (fullRbf) {
          rbfLayer = {
            centers: centroidRbfCoords,
            alphaX: fullRbf.alphaX,
            alphaY: fullRbf.alphaY,
            sigma: bestSigma,
          };
        }
      }
    }
  }

  const model: GazeCalibrationModel = {
    featureMeans: means,
    featureStds: stds,
    weightsX,
    weightsY,
    lambdaX: cvX.bestLambda,
    lambdaY: cvY.bestLambda,
    rbf: rbfLayer,
    cvRmseNorm: bestCombinedCvRmse,
    rmseNorm: 0,
    sampleCount: cleanedSamples.length,
    targetCount: cleanedClusters.length,
  };

  let errSqSum = 0;
  for (let i = 0; i < cleanedSamples.length; i += 1) {
    const pred = predictGazeWithModel(model, cleanedSamples[i].features);
    const dx = pred.x - cleanedSamples[i].targetX;
    const dy = pred.y - cleanedSamples[i].targetY;
    errSqSum += dx * dx + dy * dy;
  }
  model.rmseNorm = Math.sqrt(errSqSum / cleanedSamples.length);

  return model;
}

export function predictGazeWithModel(
  model: GazeCalibrationModel,
  features: GazeFeatureSample
): { x: number; y: number } {
  const raw = extractRawBasis(features);
  const stdNoBias = new Array<number>(raw.length);
  let x = model.weightsX[0];
  let y = model.weightsY[0];

  for (let j = 0; j < raw.length; j += 1) {
    const z = (raw[j] - model.featureMeans[j]) / model.featureStds[j];
    stdNoBias[j] = z;
    x += model.weightsX[j + 1] * z;
    y += model.weightsY[j + 1] * z;
  }

  if (model.rbf) {
    const rbfCoord = extractRbfCoord(stdNoBias);
    const { dx, dy } = evalRbfPoint(
      rbfCoord,
      model.rbf.centers,
      model.rbf.alphaX,
      model.rbf.alphaY,
      model.rbf.sigma
    );
    x += dx;
    y += dy;
  }

  return {
    x: Math.min(1, Math.max(0, x)),
    y: Math.min(1, Math.max(0, y)),
  };
}

/**
 * Evaluates a fitted calibration model on independent held-out verification targets.
 */
export function evaluateCalibrationModel(
  model: GazeCalibrationModel,
  verificationSamples: CalibrationPoint[],
  viewportWidth = 1440,
  viewportHeight = 900,
  fovDegrees = 46
): VerificationReport {
  const clusters = groupByTarget(verificationSamples);
  const targets: TargetErrorMeasurement[] = [];
  const pxPerDeg = Math.max(1, viewportWidth / Math.max(15, fovDegrees));

  let sumErrPx = 0;
  let sumErrPxSq = 0;
  let sumErrNorm = 0;
  let maxErrorPx = 0;

  for (const rawCluster of clusters) {
    const clean = trimTargetCluster(rawCluster);
    const avgFeat = averageFeatures(clean.map((c) => c.features));
    const pred = predictGazeWithModel(model, avgFeat);

    const tx = clean[0].targetX;
    const ty = clean[0].targetY;
    const dxNorm = pred.x - tx;
    const dyNorm = pred.y - ty;
    const errorNorm = Math.hypot(dxNorm, dyNorm);

    const dxPx = dxNorm * viewportWidth;
    const dyPx = dyNorm * viewportHeight;
    const errorPx = Math.hypot(dxPx, dyPx);
    const errorDeg = errorPx / pxPerDeg;

    targets.push({
      targetX: tx,
      targetY: ty,
      predictedX: pred.x,
      predictedY: pred.y,
      errorNorm,
      errorPx,
      errorDeg,
    });

    sumErrPx += errorPx;
    sumErrPxSq += errorPx * errorPx;
    sumErrNorm += errorNorm;
    if (errorPx > maxErrorPx) maxErrorPx = errorPx;
  }

  const count = Math.max(1, targets.length);
  const meanErrorPx = sumErrPx / count;
  const rmsePx = Math.sqrt(sumErrPxSq / count);
  const meanErrorDeg = meanErrorPx / pxPerDeg;
  const meanErrorNorm = sumErrNorm / count;

  let grade: VerificationReport['grade'] = 'Needs Refinement';
  if (meanErrorDeg <= 1.25) grade = 'Precision Lock';
  else if (meanErrorDeg <= 2.1) grade = 'High Accuracy';
  else if (meanErrorDeg <= 3.2) grade = 'Good';

  return {
    targets,
    meanErrorPx,
    rmsePx,
    maxErrorPx,
    meanErrorDeg,
    meanErrorNorm,
    grade,
  };
}

/**
 * Initial 9-point full-frame anchor grid (Pass 1).
 */
export const ROUND_1_ANCHOR_TARGETS: Array<{ x: number; y: number }> = [
  { x: 0.5, y: 0.5 },
  { x: 0.08, y: 0.11 },
  { x: 0.5, y: 0.10 },
  { x: 0.92, y: 0.11 },
  { x: 0.92, y: 0.5 },
  { x: 0.92, y: 0.89 },
  { x: 0.5, y: 0.90 },
  { x: 0.08, y: 0.89 },
  { x: 0.08, y: 0.5 },
];

/**
 * Independent held-out verification grids for Passes 1, 2, and 3 (never duplicating Pass 1 anchors).
 */
export function getVerificationTargets(pass: number): Array<{ x: number; y: number }> {
  if (pass === 1) {
    return [
      { x: 0.28, y: 0.28 },
      { x: 0.72, y: 0.28 },
      { x: 0.72, y: 0.72 },
      { x: 0.28, y: 0.72 },
      { x: 0.5, y: 0.74 },
    ];
  }
  if (pass === 2) {
    return [
      { x: 0.2, y: 0.5 },
      { x: 0.8, y: 0.5 },
      { x: 0.5, y: 0.25 },
      { x: 0.34, y: 0.82 },
      { x: 0.66, y: 0.82 },
    ];
  }
  return [
    { x: 0.19, y: 0.31 },
    { x: 0.81, y: 0.31 },
    { x: 0.81, y: 0.69 },
    { x: 0.19, y: 0.69 },
    { x: 0.5, y: 0.42 },
  ];
}

/**
 * Generates adaptive refinement targets concentrated around the highest-error screen zones
 * discovered during the preceding verification test, while preserving spatial spread.
 */
export function selectAdaptiveRefinementTargets(
  measuredErrors: TargetErrorMeasurement[],
  alreadySampled: Array<{ x: number; y: number }>,
  count = 6
): Array<{ x: number; y: number }> {
  // Dense 7x5 candidate grid spanning screen interior & MacBook corners/edges
  const xs = [0.07, 0.21, 0.35, 0.5, 0.65, 0.79, 0.93];
  const ys = [0.09, 0.29, 0.5, 0.71, 0.91];
  const candidates: Array<{ x: number; y: number }> = [];
  for (const y of ys) {
    for (const x of xs) {
      candidates.push({ x, y });
    }
  }

  const chosen: Array<{ x: number; y: number }> = [];
  const existing = [...alreadySampled];

  for (let pick = 0; pick < count; pick += 1) {
    let bestCandidate: { x: number; y: number } | null = null;
    let bestScore = -1;

    for (const cand of candidates) {
      // Never pick two targets too close within the same refinement pass
      let minDistChosen = 1.0;
      for (const ch of chosen) {
        const d = Math.hypot(cand.x - ch.x, cand.y - ch.y);
        if (d < minDistChosen) minDistChosen = d;
      }
      if (minDistChosen < 0.13) continue;

      let minDistExisting = 1.0;
      for (const ex of existing) {
        const d = Math.hypot(cand.x - ex.x, cand.y - ex.y);
        if (d < minDistExisting) minDistExisting = d;
      }
      if (minDistExisting < 0.05) continue;

      // Inverse-distance weighted error field from the verification measurements
      let weightedErr = 0;
      let weightSum = 0;
      for (const m of measuredErrors) {
        const d = Math.hypot(cand.x - m.targetX, cand.y - m.targetY);
        const w = Math.exp(-(d * d) / (2 * 0.24 * 0.24));
        weightedErr += w * m.errorNorm;
        weightSum += w;
      }
      const localError = weightSum > 1e-4 ? weightedErr / weightSum : 0.05;

      // Slight coverage bonus for under-sampled regions + subtle bottom-screen parallax weight
      const coverageFactor = Math.min(0.28, Math.min(minDistExisting, minDistChosen));
      const bottomParallaxBonus = cand.y >= 0.68 ? 1.12 : 1.0;
      const score = (localError * 1.45 + coverageFactor * 0.35) * bottomParallaxBonus;

      if (score > bestScore) {
        bestScore = score;
        bestCandidate = cand;
      }
    }

    if (!bestCandidate) break;
    chosen.push(bestCandidate);
  }

  // Order chosen points smoothly (nearest-neighbor tour) so user eye travel is effortless
  if (chosen.length <= 2) return chosen;
  const ordered: Array<{ x: number; y: number }> = [chosen[0]];
  const remaining = chosen.slice(1);
  while (remaining.length > 0) {
    const last = ordered[ordered.length - 1];
    let bestIdx = 0;
    let bestD = Infinity;
    for (let i = 0; i < remaining.length; i += 1) {
      const d = Math.hypot(remaining[i].x - last.x, remaining[i].y - last.y);
      if (d < bestD) {
        bestD = d;
        bestIdx = i;
      }
    }
    ordered.push(remaining.splice(bestIdx, 1)[0]);
  }
  return ordered;
}
