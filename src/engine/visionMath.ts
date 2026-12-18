import type { MemoryParams, OpticalParams } from '../types/foveator';

export const PYRAMID_MAX_LOD = 6.0;

/**
 * Angular eccentricity (in degrees of visual angle) between two normalized image points,
 * corrected for image aspect ratio so visual angle is isotropic across width and height.
 */
export function computeEccentricityDeg(
  x: number,
  y: number,
  gazeX: number,
  gazeY: number,
  aspect: number,
  fovDegrees: number
): number {
  const dx = x - gazeX;
  const dy = (y - gazeY) / Math.max(aspect, 0.001);
  return Math.hypot(dx, dy) * fovDegrees;
}

/**
 * Fovea-centered spherical retinal geometry inverse projection (flat screen UV -> source scene UV).
 * Signed curvature parameter `signedCurvature` in [-1, +1]:
 * - `0`: Flat planar screen (identity)
 * - `+c > 0` (Concave Dome): wraps AROUND the observer's POV (asinh concave perspective — corners flare toward viewer)
 * - `-c < 0` (Retinal / V1 Map): flattened retinal tissue & cortical foveal magnification (barrel peripheral compression)
 * Strictly monotonic and gaze-locked (r = 0 -> warped == gaze) in both modes.
 */
export function warpRetinalUv(
  x: number,
  y: number,
  gazeX: number,
  gazeY: number,
  aspect: number,
  signedCurvature: number
): { u: number; v: number; radialDist: number; inBounds: boolean } {
  const safeAspect = Math.max(0.001, aspect);
  const dx = x - gazeX;
  const dyIso = (y - gazeY) / safeAspect;
  const r = Math.hypot(dx, dyIso);
  const s = Math.max(-1, Math.min(1, signedCurvature));
  const c = Math.abs(s);

  if (c <= 0.0001 || r <= 1e-6) {
    return {
      u: x,
      v: y,
      radialDist: r,
      inBounds: x >= 0 && x <= 1 && y >= 0 && y <= 1,
    };
  }

  let scale: number;
  if (s > 0) {
    // Concave wrap-around dome (curves AROUND observer POV)
    const k = 2.85 * c;
    const zoomOut = 1 + 0.48 * c;
    const rSrc = (Math.asinh(k * r) / k) * zoomOut;
    scale = rSrc / r;
  } else {
    // Retinal / V1 barrel map (projects flat world onto curved retinal tissue / cortical foveal magnification)
    const r2 = r * r;
    scale = 1 + 0.68 * c * r2 + 0.36 * c * r2 * r2;
  }

  const u = gazeX + dx * scale;
  const v = gazeY + dyIso * scale * safeAspect;
  return {
    u,
    v,
    radialDist: r,
    inBounds: u >= 0 && u <= 1 && v >= 0 && v <= 1,
  };
}

/**
 * Rovamo & Virsu / Strasburger cortical magnification factor M(e) / M0 = 1 / (1 + e / E2).
 */
export function corticalMagnification(eccDeg: number, e2Spatial: number): number {
  const safeE2 = Math.max(0.25, e2Spatial);
  return 1 / (1 + Math.max(0, eccDeg) / safeE2);
}

/**
 * Continuous spatial pyramid LOD matching Minimum Angle of Resolution (MAR) growth with eccentricity.
 */
export function computeLiveSpatialLod(eccDeg: number, e2Spatial: number, blurScale: number): number {
  const safeE2 = Math.max(0.25, e2Spatial);
  const ratio = Math.pow(Math.max(0, eccDeg) / safeE2, 1.18) * Math.max(0.1, blurScale) * 1.6;
  const lod = Math.log2(1 + ratio);
  return Math.min(PYRAMID_MAX_LOD, Math.max(0, lod));
}

export function computeLiveSpatialQuality(eccDeg: number, e2Spatial: number, blurScale: number): number {
  const lod = computeLiveSpatialLod(eccDeg, e2Spatial, blurScale);
  return Math.min(1, Math.max(0, 1 - lod / PYRAMID_MAX_LOD));
}

/**
 * Opponent cone pathway eccentricity sensitivity:
 * - Red-green (L-M) falls off steeply in parafovea/perifovea (E2 ~ 2.5-3.5°).
 * - Blue-yellow (S-(L+M)) falls off more gradually (E2 ~ 6-9°).
 */
export function computeOpponentChromaGains(
  eccDeg: number,
  e2RedGreen: number,
  e2BlueYellow: number,
  coneLossStrength: number
): { rgGain: number; byGain: number } {
  const strength = Math.max(0, Math.min(1.5, coneLossStrength));
  if (strength <= 0.001) {
    return { rgGain: 1, byGain: 1 };
  }
  const e = Math.max(0, eccDeg);
  const rawRg = 1 / (1 + Math.pow(e / Math.max(0.4, e2RedGreen), 1.55));
  const rawBy = 1 / (1 + Math.pow(e / Math.max(0.6, e2BlueYellow), 1.35));

  const rgGain = Math.max(0, Math.min(1, 1 - (1 - rawRg) * strength));
  const byGain = Math.max(0, Math.min(1, 1 - (1 - rawBy) * strength));
  return { rgGain, byGain };
}

/**
 * Lightweight CPU shadow simulation of the GPU perceptual memory grid (48x30 cells)
 * used strictly for zero-stall real-time bandwidth & memory coverage telemetry.
 * Mirrors the exact mathematical equations in the GPU ping-pong memory shader.
 */
export class TelemetryMemoryGrid {
  readonly cols: number;
  readonly rows: number;
  // Packed 4 floats per cell: [rememberedSpatial, rememberedChroma, consolidation, dwellPhase]
  private readonly data: Float32Array;

  constructor(cols = 48, rows = 30) {
    this.cols = cols;
    this.rows = rows;
    this.data = new Float32Array(cols * rows * 4);
  }

  reset(): void {
    this.data.fill(0);
  }

  step(
    dt: number,
    gazeX: number,
    gazeY: number,
    gazeSpeed: number,
    aspect: number,
    optical: OpticalParams,
    memory: MemoryParams,
    hasGaze: boolean
  ): {
    effectivePixelFraction: number;
    memoryCoveragePct: number;
    peakConsolidationPct: number;
  } {
    const safeDt = Math.min(0.1, Math.max(0, dt));
    const cols = this.cols;
    const rows = this.rows;
    const totalCells = cols * rows;
    const baseRate = Math.LN2 / Math.max(2, memory.forgettingHalfLifeSec);
    const interferenceBoost = 1 + memory.saccadicInterference * Math.min(2.2, Math.max(0, gazeSpeed * 1.4));

    let sampleSum = 0;
    let memoryActiveSum = 0;
    let peakConsol = 0;

    for (let r = 0; r < rows; r += 1) {
      const y = (r + 0.5) / rows;
      for (let c = 0; c < cols; c += 1) {
        const x = (c + 0.5) / cols;
        const idx = (r * cols + c) * 4;

        const ecc = computeEccentricityDeg(x, y, gazeX, gazeY, aspect, optical.fovDegrees);
        const liveQuality = computeLiveSpatialQuality(ecc, optical.e2Spatial, optical.blurScale);
        const { rgGain, byGain } = computeOpponentChromaGains(
          ecc,
          optical.e2RedGreen,
          optical.e2BlueYellow,
          optical.coneLossStrength
        );

        let remSpatial = this.data[idx];
        let remChroma = this.data[idx + 1];
        let consol = this.data[idx + 2];
        let dwell = this.data[idx + 3];

        if (memory.enabled && safeDt > 0) {
          const foveaWrite = hasGaze
            ? 1 / (1 + Math.pow(ecc / Math.max(0.5, optical.e2Spatial * 2.35), 2.3))
            : 0;
          const chromaWrite = hasGaze
            ? 1 / (1 + Math.pow(ecc / Math.max(0.6, optical.e2Spatial * 2.8), 1.9))
            : 0;

          // Smoothstep(0.28, 0.58, foveaWrite)
          const tAtt = Math.max(0, Math.min(1, (foveaWrite - 0.28) / 0.3));
          const isAttended = tAtt * tAtt * (3 - 2 * tAtt);

          if (isAttended > 0.2) {
            if (dwell < 0.35 && (remSpatial > 0.06 || consol > 0.04)) {
              const revisitImpulse =
                (1 - consol) *
                0.28 *
                memory.revisitGain *
                (1 - dwell) *
                Math.min(1, safeDt * 8.0) *
                isAttended;
              consol = Math.min(1, consol + revisitImpulse);
            }
            const dwellGain = (1 - consol) * 0.045 * memory.revisitGain * foveaWrite * safeDt;
            consol = Math.min(1, consol + dwellGain);
            dwell = dwell + (1 - dwell) * (1 - Math.exp(-safeDt * 6.0));
          } else {
            dwell *= Math.exp(-safeDt * 2.2);
          }

          const spatialCeiling =
            memory.initialRecallAcuity +
            (0.985 - memory.initialRecallAcuity) * Math.pow(consol, 0.68);
          const chromaBase = Math.min(0.92, memory.initialRecallAcuity + 0.16);
          const chromaCeiling = chromaBase + (0.99 - chromaBase) * Math.pow(consol, 0.65);

          const targetSpatial = foveaWrite * spatialCeiling;
          const targetChroma = chromaWrite * chromaCeiling;

          const chargeSpatial = remSpatial + (targetSpatial - remSpatial) * (1 - Math.exp(-safeDt * 9.0));
          const chargeChroma = remChroma + (targetChroma - remChroma) * (1 - Math.exp(-safeDt * 10.0));

          remSpatial = Math.max(remSpatial, chargeSpatial);
          remChroma = Math.max(remChroma, chargeChroma);

          const unattended = 1 - isAttended;
          const protection = 1 + 3.0 * consol;
          const spatialDecay = (baseRate * interferenceBoost / protection) * unattended;
          const chromaDecay = (baseRate * 0.82 * interferenceBoost / protection) * unattended;
          const consolDecay = baseRate * 0.38 * interferenceBoost * unattended;

          remSpatial *= Math.exp(-spatialDecay * safeDt);
          remChroma *= Math.exp(-chromaDecay * safeDt);
          consol *= Math.exp(-consolDecay * safeDt);

          if (remSpatial < 0.002) remSpatial = 0;
          if (remChroma < 0.002) remChroma = 0;
          if (consol < 0.002) consol = 0;

          this.data[idx] = remSpatial;
          this.data[idx + 1] = remChroma;
          this.data[idx + 2] = consol;
          this.data[idx + 3] = dwell;
        }

        const effQuality = memory.enabled ? Math.max(liveQuality, remSpatial) : liveQuality;
        const effLod = (1 - effQuality) * PYRAMID_MAX_LOD;

        const effRg = memory.enabled ? Math.max(rgGain, remChroma * 0.96) : rgGain;
        const effBy = memory.enabled ? Math.max(byGain, remChroma * 0.99) : byGain;

        // Effective photoreceptor sampling density calibrated to cortical magnification M(e)^2
        const spatialDensity = Math.pow(2, -effLod * 1.45);
        const chromaFactor = 0.58 + 0.25 * effRg + 0.17 * effBy;
        sampleSum += spatialDensity * chromaFactor;

        if (memory.enabled) {
          if (ecc > optical.e2Spatial * 2.5 && remSpatial > liveQuality + 0.05) {
            memoryActiveSum += Math.min(1, remSpatial / 0.72);
          }
          if (consol > peakConsol) {
            peakConsol = consol;
          }
        }
      }
    }

    return {
      effectivePixelFraction: Math.min(1, Math.max(0.005, sampleSum / totalCells)),
      memoryCoveragePct: Math.min(100, (memoryActiveSum / totalCells) * 100),
      peakConsolidationPct: Math.min(100, peakConsol * 100),
    };
  }
}
