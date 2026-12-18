export type InputMode = 'pointer' | 'co-train' | 'gaze';

export type LensMode = 'retina' | 'memory-map' | 'split' | 'original';

export type ReticleMode = 'off' | 'minimal' | 'zones';

export type ScreenGeometryMode = 'flat' | 'concave' | 'retinal-map';

export type OpticalPresetId = 'biological' | 'mesopic' | 'bandwidth' | 'spatial-only' | 'custom';

export interface OpticalParams {
  /** Horizontal field of view in degrees (e.g. 45° for typical laptop viewing distance) */
  fovDegrees: number;
  /** Cortical magnification half-resolution eccentricity E2 in degrees (~2.3° in human vision) */
  e2Spatial: number;
  /** Red-green (L-M) opponent channel chromatic rolloff eccentricity E2 in degrees (~2.8°) */
  e2RedGreen: number;
  /** Blue-yellow (S-(L+M)) opponent channel chromatic rolloff eccentricity E2 in degrees (~7.2°) */
  e2BlueYellow: number;
  /** Overall blur / receptive-field pooling intensity multiplier (0.4 .. 2.0, default 1.0) */
  blurScale: number;
  /** Cone chromaticity loss intensity (0.0 .. 1.4, default 1.0) */
  coneLossStrength: number;
  /** Subtle rod spectral luminance shift (Purkinje effect) in far periphery (0.0 .. 1.0) */
  rodPurkinjeShift: number;
  /** Subtle V1/V2 metameric peripheral crowding / spatial pooling jitter (0.0 .. 1.0) */
  peripheralCrowding: number;
  /** Screen curvature geometry: flat planar, concave dome (wraps around POV), or retinal/V1 barrel map */
  geometryMode: ScreenGeometryMode;
  /** Curvature strength (0.0 .. 1.0, default 0.72) */
  retinalCurvature: number;
  /** Active preset label */
  preset: OpticalPresetId;
}

export interface MemoryParams {
  /** Enable perceptual scene memory (saccadic reconstruction) */
  enabled: boolean;
  /** First-glance remembered spatial acuity ceiling (0.45 .. 0.85, default 0.70) */
  initialRecallAcuity: number;
  /** How rapidly repeated gazes consolidate and refine resolution (0.2 .. 1.5, default 0.85) */
  revisitGain: number;
  /** Base forgetting half-life in seconds for an unconsolidated first-glance fixation (4 .. 45, default 14) */
  forgettingHalfLifeSec: number;
  /** How much exploring new points accelerates forgetting unattended regions (0.0 .. 1.5, default 0.55) */
  saccadicInterference: number;
}

export interface RetinalTelemetry {
  imageWidth: number;
  imageHeight: number;
  rawMegapixels: number;
  effectiveMegapixels: number;
  /** Percentage of uniform pixel bandwidth saved by retinal foveation (0 .. 99.5) */
  bandwidthSavedPct: number;
  /** Effective memory-covered fraction of the visual scene (0 .. 100) */
  memoryCoveragePct: number;
  /** Peak consolidation level currently held in scene memory (0 .. 100) */
  peakConsolidationPct: number;
  /** Current gaze eccentricity distance from center in degrees */
  gazeEccentricityDeg: number;
  /** Current gaze normalized image coordinates [0..1] */
  gazeX: number;
  gazeY: number;
  /** Real-time render frames per second */
  fps: number;
}

export interface ScenePreset {
  id: string;
  name: string;
  subtitle: string;
  url: string;
  tag: string;
}

export type GazeStatus =
  | 'idle'
  | 'initializing'
  | 'tracking'
  | 'no-face'
  | 'unavailable'
  | 'denied'
  | 'error';

export interface CalibrationPassSummary {
  pass: number;
  meanErrorPx: number;
  rmsePx: number;
  meanErrorDeg: number;
  maxErrorPx: number;
  trainingTargets: number;
  rbfActive: boolean;
}

export interface GazeFrameInfo {
  status: GazeStatus;
  confidence: number;
  blinking: boolean;
  calibrated: boolean;
  calibrationErrorPx: number | null;
  calibrationErrorDeg: number | null;
  calibrationPasses: number;
  cameraLabel: string | null;
  cameraResolution: string | null;
  errorMessage: string | null;
}

export const OPTICAL_PRESETS: Record<
  Exclude<OpticalPresetId, 'custom'>,
  Omit<OpticalParams, 'preset' | 'geometryMode' | 'retinalCurvature'>
> = {
  biological: {
    fovDegrees: 46,
    e2Spatial: 2.3,
    e2RedGreen: 2.8,
    e2BlueYellow: 7.4,
    blurScale: 1.0,
    coneLossStrength: 1.0,
    rodPurkinjeShift: 0.28,
    peripheralCrowding: 0.42,
  },
  mesopic: {
    fovDegrees: 48,
    e2Spatial: 2.0,
    e2RedGreen: 1.9,
    e2BlueYellow: 5.2,
    blurScale: 1.15,
    coneLossStrength: 1.25,
    rodPurkinjeShift: 0.65,
    peripheralCrowding: 0.55,
  },
  bandwidth: {
    fovDegrees: 54,
    e2Spatial: 1.55,
    e2RedGreen: 2.1,
    e2BlueYellow: 5.5,
    blurScale: 1.35,
    coneLossStrength: 1.15,
    rodPurkinjeShift: 0.35,
    peripheralCrowding: 0.5,
  },
  'spatial-only': {
    fovDegrees: 46,
    e2Spatial: 2.3,
    e2RedGreen: 100,
    e2BlueYellow: 100,
    blurScale: 1.0,
    coneLossStrength: 0.0,
    rodPurkinjeShift: 0.0,
    peripheralCrowding: 0.25,
  },
};

export const DEFAULT_OPTICAL_PARAMS: OpticalParams = {
  ...OPTICAL_PRESETS.biological,
  geometryMode: 'flat',
  retinalCurvature: 0.72,
  preset: 'biological',
};

export const DEFAULT_MEMORY_PARAMS: MemoryParams = {
  enabled: true,
  initialRecallAcuity: 0.75,
  revisitGain: 0.9,
  forgettingHalfLifeSec: 14,
  saccadicInterference: 0.55,
};
