import { describe, expect, it } from 'vitest';
import {
  computeEccentricityDeg,
  computeLiveSpatialLod,
  computeOpponentChromaGains,
  corticalMagnification,
  TelemetryMemoryGrid,
  warpRetinalUv,
} from '../visionMath';
import { DEFAULT_MEMORY_PARAMS, DEFAULT_OPTICAL_PARAMS } from '../../types/foveator';

describe('Human Retinal Vision Math', () => {
  it('computes isotropic eccentricity in degrees corrected for aspect ratio', () => {
    const aspect = 16 / 9;
    const fov = 45;
    // Horizontal half-width from 0.5 -> 1.0 is 0.5 * 45 = 22.5°
    expect(computeEccentricityDeg(1.0, 0.5, 0.5, 0.5, aspect, fov)).toBeCloseTo(22.5, 4);
    // Vertical distance matching the same visual angle (dy = dx * aspect)
    const dx = 0.2;
    const dy = dx * aspect;
    const eccH = computeEccentricityDeg(0.5 + dx, 0.5, 0.5, 0.5, aspect, fov);
    const eccV = computeEccentricityDeg(0.5, 0.5 + dy, 0.5, 0.5, aspect, fov);
    expect(eccV).toBeCloseTo(eccH, 4);
  });

  it('halves cortical magnification M(e) at E2 eccentricity', () => {
    expect(corticalMagnification(0, 2.3)).toBeCloseTo(1.0, 6);
    expect(corticalMagnification(2.3, 2.3)).toBeCloseTo(0.5, 6);
    expect(corticalMagnification(23, 2.3)).toBeLessThan(0.1);
  });

  it('attenuates red-green opponent channel steeper than blue-yellow in mid-periphery', () => {
    const fovea = computeOpponentChromaGains(0, 2.8, 7.4, 1.0);
    expect(fovea.rgGain).toBeCloseTo(1.0, 5);
    expect(fovea.byGain).toBeCloseTo(1.0, 5);

    const midPeriph = computeOpponentChromaGains(8.0, 2.8, 7.4, 1.0);
    expect(midPeriph.rgGain).toBeLessThan(midPeriph.byGain);
    expect(midPeriph.rgGain).toBeLessThan(0.25);
    expect(midPeriph.byGain).toBeGreaterThan(0.35);
  });

  it('achieves significant retinal bandwidth savings vs uniform full-res image', () => {
    const grid = new TelemetryMemoryGrid(48, 30);
    const stats = grid.step(
      0.016,
      0.5,
      0.5,
      0,
      16 / 9,
      DEFAULT_OPTICAL_PARAMS,
      { ...DEFAULT_MEMORY_PARAMS, enabled: false },
      true
    );
    const savedPct = (1 - stats.effectivePixelFraction) * 100;
    expect(savedPct).toBeGreaterThan(75);
    expect(savedPct).toBeLessThan(99);
    expect(computeLiveSpatialLod(0, 2.3, 1.0)).toBe(0);
  });

  it('curves screen geometry concavely around the live fovea while keeping the fovea locked', () => {
    const aspect = 16 / 9;

    // Flat curvature (0) is an exact identity transform
    const flat = warpRetinalUv(0.8, 0.2, 0.3, 0.6, aspect, 0);
    expect(flat.u).toBeCloseTo(0.8, 6);
    expect(flat.v).toBeCloseTo(0.2, 6);

    // At the live fovea, warped UV is pinned exactly to the gaze point regardless of curvature
    const atFovea = warpRetinalUv(0.24, 0.34, 0.24, 0.34, aspect, 0.85);
    expect(atFovea.u).toBeCloseTo(0.24, 6);
    expect(atFovea.v).toBeCloseTo(0.34, 6);
    expect(atFovea.inBounds).toBe(true);

    // Strictly monotonic outward mapping across the entire screen
    const near = warpRetinalUv(0.65, 0.5, 0.5, 0.5, aspect, 0.72);
    const mid = warpRetinalUv(0.80, 0.5, 0.5, 0.5, aspect, 0.72);
    const far = warpRetinalUv(0.95, 0.5, 0.5, 0.5, aspect, 0.72);
    expect(mid.u).toBeGreaterThan(near.u);
    expect(far.u).toBeGreaterThan(mid.u);

    // Concave (wrap-around / pincushion) signature:
    // At the same horizontal offset x=0.92, a corner (y=0.92) has LARGER radial distance r than
    // the horizontal midline (y=0.5), so asinh(k*r)/(k*r) is SMALLER -> corners flare OUTWARD
    // around the viewer (closer to screen edges) while the top/bottom midline bows INWARD!
    const rightMid = warpRetinalUv(0.92, 0.5, 0.5, 0.5, aspect, 0.72);
    const topRight = warpRetinalUv(0.92, 0.92, 0.5, 0.5, aspect, 0.72);
    expect(topRight.u).toBeLessThan(rightMid.u); // Corners stay in-bounds further out than midline!
    expect(topRight.inBounds).toBe(true);
    expect(rightMid.inBounds).toBe(false);

    // Retinal / V1 Map (negative signedCurvature) produces opposite barrel projection:
    // fovea stays 1:1 locked while corners pull further inward than horizontal midline
    const v1Fovea = warpRetinalUv(0.3, 0.4, 0.3, 0.4, aspect, -0.72);
    expect(v1Fovea.u).toBeCloseTo(0.3, 6);
    expect(v1Fovea.v).toBeCloseTo(0.4, 6);
    const v1RightMid = warpRetinalUv(0.95, 0.5, 0.5, 0.5, aspect, -0.72);
    const v1TopRight = warpRetinalUv(0.95, 0.95, 0.5, 0.5, aspect, -0.72);
    expect(v1TopRight.u).toBeGreaterThan(v1RightMid.u);
    expect(v1TopRight.inBounds).toBe(false);
  });
});

describe('Perceptual Scene Memory Dynamics', () => {
  it('remembers point A when moving to B, sharpens on revisits, and forgets when neglected', () => {
    const grid = new TelemetryMemoryGrid(32, 20);
    const aspect = 16 / 9;
    const optical = DEFAULT_OPTICAL_PARAMS;
    const memory = { ...DEFAULT_MEMORY_PARAMS, enabled: true, forgettingHalfLifeSec: 6 };

    // 1. Brief first fixation at point A (0.2, 0.5) for 0.6s
    let statsA = grid.step(0.05, 0.2, 0.5, 0, aspect, optical, memory, true);
    for (let i = 0; i < 11; i += 1) {
      statsA = grid.step(0.05, 0.2, 0.5, 0, aspect, optical, memory, true);
    }
    const consolAfterFirstVisit = statsA.peakConsolidationPct;
    expect(consolAfterFirstVisit).toBeGreaterThan(0);
    expect(consolAfterFirstVisit).toBeLessThan(35);

    // 2. Shift gaze to point B (0.8, 0.5) for 1.5s — point A must still be remembered
    let statsAtB = statsA;
    for (let i = 0; i < 30; i += 1) {
      statsAtB = grid.step(0.05, 0.8, 0.5, 0.6, aspect, optical, memory, true);
    }
    expect(statsAtB.memoryCoveragePct).toBeGreaterThan(2);

    // 3. Revisit point A multiple times (back and forth between A and B) -> consolidation climbs!
    let statsRevisit = statsAtB;
    for (let visit = 0; visit < 4; visit += 1) {
      for (let i = 0; i < 12; i += 1) {
        statsRevisit = grid.step(0.05, 0.2, 0.5, 0.2, aspect, optical, memory, true);
      }
      for (let i = 0; i < 20; i += 1) {
        statsRevisit = grid.step(0.05, 0.8, 0.5, 0.2, aspect, optical, memory, true);
      }
    }
    expect(statsRevisit.peakConsolidationPct).toBeGreaterThan(consolAfterFirstVisit + 15);

    // 4. Neglect point A while gazing elsewhere for 60s -> eventually forgotten!
    let statsForgotten = statsRevisit;
    for (let i = 0; i < 1200; i += 1) {
      statsForgotten = grid.step(0.05, 0.85, 0.85, 0.4, aspect, optical, memory, true);
    }
    expect(statsForgotten.memoryCoveragePct).toBeLessThan(1.5);

    // 5. Reset POV wipes memory immediately
    grid.reset();
    const afterReset = grid.step(0, 0.5, 0.5, 0, aspect, optical, memory, true);
    expect(afterReset.memoryCoveragePct).toBe(0);
    expect(afterReset.peakConsolidationPct).toBe(0);
  });
});
