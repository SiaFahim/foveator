import { FaceLandmarker, FilesetResolver, type FaceLandmarkerResult } from '@mediapipe/tasks-vision';
import type { GazeFrameInfo } from '../types/foveator';
import { OneEuroFilter2D } from './OneEuroFilter';
import {
  fitGazeRidgeModel,
  predictGazeWithModel,
  type CalibrationPoint,
  type GazeCalibrationModel,
  type GazeFeatureSample,
  type VerificationReport,
} from './RidgeRegression';

// Standard MediaPipe FaceLandmarker 478-point topology indices
// Rigid bony canthus landmarks (immune to upper-eyelid droop when looking down on MacBook displays)
const RIGHT_EYE_OUTER = 33;
const RIGHT_EYE_INNER = 133;
const RIGHT_IRIS_CENTER = 468;

const LEFT_EYE_INNER = 362;
const LEFT_EYE_OUTER = 263;
const LEFT_IRIS_CENTER = 473;

export interface LiveGazeSampleState {
  features: GazeFeatureSample;
  blinking: boolean;
  openness: number;
  timestampMs: number;
}

export interface GazeUpdatePayload {
  /** Normalized screen viewport coordinates [0..1] */
  viewportX: number;
  viewportY: number;
  features: GazeFeatureSample;
  info: GazeFrameInfo;
}

/**
 * Computes roll-invariant, eyelid-droop-invariant iris coordinates in the eye's local
 * canthal frame (origin = midpoint of outer & inner eye corners, normalized by eye width).
 */
function extractCanthalIris(
  outer: { x: number; y: number },
  inner: { x: number; y: number },
  iris: { x: number; y: number }
): { x: number; y: number; midX: number; midY: number } {
  const vx = inner.x - outer.x;
  const vy = inner.y - outer.y;
  const width = Math.max(1e-4, Math.hypot(vx, vy));

  // Unit vector pointing left->right across the eye in raw camera space
  const ux = vx / width;
  const uy = vy / width;
  // Perpendicular vector pointing downward in raw camera space (immune to head tilt/roll)
  const px = -uy;
  const py = ux;

  const midX = 0.5 * (outer.x + inner.x);
  const midY = 0.5 * (outer.y + inner.y);

  const dx = iris.x - midX;
  const dy = iris.y - midY;

  // Mirror X for front-facing webcam so looking screen-right => positive
  const localX = -((dx * ux + dy * uy) / width) * 2.0;
  // Positive downward in image space; scale by 2.4 so vertical dynamic range matches horizontal
  const localY = ((dx * px + dy * py) / width) * 2.4;

  return { x: localX, y: localY, midX, midY };
}

export class GazeTracker {
  private landmarker: FaceLandmarker | null = null;
  private video: HTMLVideoElement | null = null;
  private stream: MediaStream | null = null;
  private rafId: number | null = null;
  private running = false;
  private lastVideoTime = -1;

  // Tuned for MacBook Pro HD 30–60fps webcam: steady fixations + crisp saccade snaps
  private readonly smoother = new OneEuroFilter2D(0.88, 0.085, 1.0);
  private calibrationModel: GazeCalibrationModel | null = null;
  private lastValidGaze = { x: 0.5, y: 0.5 };
  private pendingSpike: { x: number; y: number } | null = null;
  private latestSampleState: LiveGazeSampleState | null = null;
  private cameraLabel: string | null = null;
  private cameraResolution: string | null = null;

  private onGazeUpdate?: (payload: GazeUpdatePayload) => void;
  private onStatusChange?: (info: GazeFrameInfo) => void;

  private statusInfo: GazeFrameInfo = {
    status: 'idle',
    confidence: 0,
    blinking: false,
    calibrated: false,
    calibrationErrorPx: null,
    calibrationErrorDeg: null,
    calibrationPasses: 0,
    cameraLabel: null,
    cameraResolution: null,
    errorMessage: null,
  };

  constructor(callbacks?: {
    onGazeUpdate?: (payload: GazeUpdatePayload) => void;
    onStatusChange?: (info: GazeFrameInfo) => void;
  }) {
    this.onGazeUpdate = callbacks?.onGazeUpdate;
    this.onStatusChange = callbacks?.onStatusChange;
  }

  static async hasCameraDevice(): Promise<boolean> {
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.enumerateDevices) {
      return false;
    }
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      return devices.some((d) => d.kind === 'videoinput');
    } catch {
      return false;
    }
  }

  getVideoElement(): HTMLVideoElement | null {
    return this.video;
  }

  getLatestFeatures(): GazeFeatureSample | null {
    return this.latestSampleState?.features ?? null;
  }

  getLatestSampleState(): LiveGazeSampleState | null {
    return this.latestSampleState;
  }

  getLastViewportGaze(): { x: number; y: number } {
    return { ...this.lastValidGaze };
  }

  getCalibrationModel(): GazeCalibrationModel | null {
    return this.calibrationModel;
  }

  getStatus(): GazeFrameInfo {
    return this.statusInfo;
  }

  private emitStatus(partial: Partial<GazeFrameInfo>): void {
    this.statusInfo = { ...this.statusInfo, ...partial };
    this.onStatusChange?.(this.statusInfo);
  }

  async start(): Promise<boolean> {
    if (this.running) return true;

    if (!navigator.mediaDevices?.getUserMedia) {
      this.emitStatus({
        status: 'unavailable',
        errorMessage: 'Camera API is unavailable in this browser context (HTTPS or localhost required).',
      });
      return false;
    }

    this.emitStatus({ status: 'initializing', errorMessage: null });

    try {
      // Request 720p HD ideal for MacBook Pro M-series Center Stage / FaceTime HD camera
      // (2x finer iris pixel resolution than 480p while maintaining 30–60fps GPU inference)
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: 'user',
          width: { ideal: 1280, min: 640 },
          height: { ideal: 720, min: 480 },
          frameRate: { ideal: 30, max: 60 },
        },
        audio: false,
      });

      this.stream = stream;
      const track = stream.getVideoTracks()[0];
      const settings = track?.getSettings?.();
      this.cameraLabel = track?.label || 'Front Camera';
      this.cameraResolution =
        settings?.width && settings?.height ? `${settings.width}×${settings.height}` : null;

      const video = document.createElement('video');
      video.srcObject = stream;
      video.playsInline = true;
      video.muted = true;
      await video.play();
      this.video = video;

      if (!this.cameraResolution && video.videoWidth > 0 && video.videoHeight > 0) {
        this.cameraResolution = `${video.videoWidth}×${video.videoHeight}`;
      }

      if (!this.landmarker) {
        const vision = await FilesetResolver.forVisionTasks('/mediapipe/wasm');
        try {
          this.landmarker = await FaceLandmarker.createFromOptions(vision, {
            baseOptions: {
              modelAssetPath: '/mediapipe/face_landmarker.task',
              delegate: 'GPU',
            },
            runningMode: 'VIDEO',
            numFaces: 1,
            outputFaceBlendshapes: true,
            outputFacialTransformationMatrixes: true,
            minFaceDetectionConfidence: 0.45,
            minFacePresenceConfidence: 0.45,
            minTrackingConfidence: 0.45,
          });
        } catch {
          this.landmarker = await FaceLandmarker.createFromOptions(vision, {
            baseOptions: {
              modelAssetPath: '/mediapipe/face_landmarker.task',
              delegate: 'CPU',
            },
            runningMode: 'VIDEO',
            numFaces: 1,
            outputFaceBlendshapes: true,
            outputFacialTransformationMatrixes: true,
          });
        }
      }

      this.running = true;
      this.smoother.reset();
      this.pendingSpike = null;
      this.emitStatus({
        status: 'tracking',
        cameraLabel: this.cameraLabel,
        cameraResolution: this.cameraResolution,
        errorMessage: null,
      });

      this.loop();
      return true;
    } catch (err) {
      this.stop();
      const domErr = err as DOMException | undefined;
      if (domErr?.name === 'NotAllowedError' || domErr?.name === 'PermissionDeniedError') {
        this.emitStatus({
          status: 'denied',
          errorMessage: 'Camera permission was denied. Allow camera access to track eye gaze.',
        });
      } else if (domErr?.name === 'NotFoundError' || domErr?.name === 'DevicesNotFoundError') {
        this.emitStatus({
          status: 'unavailable',
          errorMessage: 'No camera detected on this device.',
        });
      } else {
        this.emitStatus({
          status: 'error',
          errorMessage: err instanceof Error ? err.message : 'Unable to start optical gaze tracking.',
        });
      }
      return false;
    }
  }

  stop(): void {
    this.running = false;
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    if (this.stream) {
      for (const track of this.stream.getTracks()) {
        track.stop();
      }
      this.stream = null;
    }
    if (this.video) {
      this.video.srcObject = null;
      this.video = null;
    }
    this.lastVideoTime = -1;
    this.latestSampleState = null;
    this.pendingSpike = null;
    this.emitStatus({
      status: 'idle',
      confidence: 0,
      blinking: false,
      cameraLabel: null,
      cameraResolution: null,
    });
  }

  /**
   * Commits a verified multi-round calibration model and updates live tracking telemetry.
   */
  commitCalibrationModel(
    model: GazeCalibrationModel,
    report: VerificationReport | null,
    passesCompleted: number
  ): void {
    this.calibrationModel = model;
    this.smoother.reset();
    this.pendingSpike = null;

    const screenDiag = Math.hypot(window.innerWidth || 1440, window.innerHeight || 900);
    const errorPx = report
      ? Math.round(report.meanErrorPx)
      : Math.round(model.cvRmseNorm * screenDiag * 0.7);
    const errorDeg = report ? Number(report.meanErrorDeg.toFixed(1)) : null;

    this.emitStatus({
      calibrated: true,
      calibrationErrorPx: errorPx,
      calibrationErrorDeg: errorDeg,
      calibrationPasses: passesCompleted,
    });
  }

  /** Legacy convenience wrapper for single-shot point list calibration */
  applyCalibration(points: CalibrationPoint[]): GazeCalibrationModel | null {
    const model = fitGazeRidgeModel(points);
    if (!model) return null;
    this.commitCalibrationModel(model, null, 1);
    return model;
  }

  clearCalibration(): void {
    this.calibrationModel = null;
    this.emitStatus({
      calibrated: false,
      calibrationErrorPx: null,
      calibrationErrorDeg: null,
      calibrationPasses: 0,
    });
  }

  private loop(): void {
    if (!this.running || !this.video || !this.landmarker) return;

    const now = performance.now();
    if (this.video.readyState >= 2 && this.video.currentTime !== this.lastVideoTime) {
      this.lastVideoTime = this.video.currentTime;
      try {
        const result = this.landmarker.detectForVideo(this.video, now);
        this.processDetection(result, now);
      } catch {
        // Skip single dropped video frame gracefully
      }
    }

    this.rafId = requestAnimationFrame(() => this.loop());
  }

  private processDetection(result: FaceLandmarkerResult, nowMs: number): void {
    const landmarks = result.faceLandmarks?.[0];
    if (!landmarks || landmarks.length < 478) {
      if (this.statusInfo.status !== 'no-face') {
        this.emitStatus({ status: 'no-face', confidence: 0, blinking: false });
      }
      return;
    }

    const bs = new Map<string, number>();
    const categories = result.faceBlendshapes?.[0]?.categories;
    if (categories) {
      for (const cat of categories) {
        bs.set(cat.categoryName, cat.score);
      }
    }

    const blinkL = bs.get('eyeBlinkLeft') ?? 0;
    const blinkR = bs.get('eyeBlinkRight') ?? 0;
    const blinking = blinkL > 0.45 || blinkR > 0.45;
    const openness = Math.max(0, 1 - 0.5 * (blinkL + blinkR));

    // Roll-stabilized & eyelid-droop-invariant binocular iris vectors
    const rEye = extractCanthalIris(
      landmarks[RIGHT_EYE_OUTER],
      landmarks[RIGHT_EYE_INNER],
      landmarks[RIGHT_IRIS_CENTER]
    );
    const lEye = extractCanthalIris(
      landmarks[LEFT_EYE_INNER],
      landmarks[LEFT_EYE_OUTER],
      landmarks[LEFT_IRIS_CENTER]
    );

    const irisX = 0.5 * (rEye.x + lEye.x);
    const irisY = 0.5 * (rEye.y + lEye.y);
    const irisDiffX = rEye.x - lEye.x;

    // Head position & inter-ocular distance proxy in normalized camera frame
    const faceX = (0.5 * (rEye.midX + lEye.midX) - 0.5) * -2.0;
    const faceY = (0.5 * (rEye.midY + lEye.midY) - 0.5) * 2.0;
    const faceScale = Math.hypot(lEye.midX - rEye.midX, lEye.midY - rEye.midY);

    // Eye-look neural blendshapes
    const lookOutL = bs.get('eyeLookOutLeft') ?? 0;
    const lookInL = bs.get('eyeLookInLeft') ?? 0;
    const lookOutR = bs.get('eyeLookOutRight') ?? 0;
    const lookInR = bs.get('eyeLookInRight') ?? 0;
    const lookUp = 0.5 * ((bs.get('eyeLookUpLeft') ?? 0) + (bs.get('eyeLookUpRight') ?? 0));
    const lookDown = 0.5 * ((bs.get('eyeLookDownLeft') ?? 0) + (bs.get('eyeLookDownRight') ?? 0));

    const lookH = 0.5 * (lookOutR + lookInL - (lookOutL + lookInR));
    const lookV = lookDown - lookUp;

    // 3D Head yaw & pitch from facial transformation matrix
    let headYaw = 0;
    let headPitch = 0;
    const mat = result.facialTransformationMatrixes?.[0]?.data;
    if (mat && mat.length === 16) {
      const fx = mat[8];
      const fy = mat[9];
      const fz = Math.max(0.1, mat[10]);
      headYaw = Math.atan2(-fx, fz);
      headPitch = Math.atan2(-fy, fz);
    }

    const features: GazeFeatureSample = {
      irisX: Math.max(-1.5, Math.min(1.5, irisX)),
      irisY: Math.max(-1.5, Math.min(1.5, irisY)),
      irisDiffX: Math.max(-1.0, Math.min(1.0, irisDiffX)),
      headYaw: Math.max(-0.8, Math.min(0.8, headYaw)),
      headPitch: Math.max(-0.6, Math.min(0.6, headPitch)),
      lookH: Math.max(-1.2, Math.min(1.2, lookH)),
      lookV: Math.max(-1.2, Math.min(1.2, lookV)),
      faceX: Math.max(-1.0, Math.min(1.0, faceX)),
      faceY: Math.max(-1.0, Math.min(1.0, faceY)),
      faceScale: Math.max(0.04, Math.min(0.45, faceScale)),
    };

    this.latestSampleState = {
      features,
      blinking,
      openness,
      timestampMs: nowMs,
    };

    let targetX = this.lastValidGaze.x;
    let targetY = this.lastValidGaze.y;

    if (!blinking) {
      if (this.calibrationModel) {
        const pred = predictGazeWithModel(this.calibrationModel, features);
        targetX = pred.x;
        targetY = pred.y;
      } else {
        // Zero-calibration physiological mapping tuned for laptop top-bezel cameras
        const rawX = 0.5 + features.irisX * 0.78 + features.lookH * 0.44 + features.headYaw * 0.78;
        const rawY = 0.44 + features.irisY * 0.72 + features.lookV * 0.54 + features.headPitch * 0.88;
        targetX = Math.min(1, Math.max(0, rawX));
        targetY = Math.min(1, Math.max(0, rawY));
      }

      // Single-frame glitch guard: require 2 consecutive frames to accept huge >42% jumps
      const jump = Math.hypot(targetX - this.lastValidGaze.x, targetY - this.lastValidGaze.y);
      if (jump > 0.42 && !this.pendingSpike) {
        this.pendingSpike = { x: targetX, y: targetY };
        targetX = this.lastValidGaze.x;
        targetY = this.lastValidGaze.y;
      } else {
        this.pendingSpike = null;
        const smoothed = this.smoother.filter(targetX, targetY, nowMs);
        this.lastValidGaze = smoothed;
        targetX = smoothed.x;
        targetY = smoothed.y;
      }
    }

    const confidence = Math.min(1, Math.max(0.2, openness * (this.calibrationModel ? 0.98 : 0.76)));

    const nextInfo: GazeFrameInfo = {
      ...this.statusInfo,
      status: 'tracking',
      confidence,
      blinking,
      cameraLabel: this.cameraLabel,
      cameraResolution: this.cameraResolution,
      errorMessage: null,
    };
    this.statusInfo = nextInfo;

    this.onGazeUpdate?.({
      viewportX: targetX,
      viewportY: targetY,
      features,
      info: nextInfo,
    });
  }

  dispose(): void {
    this.stop();
    if (this.landmarker) {
      this.landmarker.close();
      this.landmarker = null;
    }
  }
}
