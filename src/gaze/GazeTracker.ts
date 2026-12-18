import { FaceLandmarker, FilesetResolver, type FaceLandmarkerResult } from '@mediapipe/tasks-vision';
import type { GazeFrameInfo } from '../types/foveator';
import { OneEuroFilter2D } from './OneEuroFilter';
import {
  fitGazeRidgeModel,
  predictGazeWithModel,
  type CalibrationPoint,
  type GazeCalibrationModel,
  type GazeFeatureSample,
} from './RidgeRegression';

// Standard MediaPipe FaceLandmarker 478-point topology indices
const RIGHT_EYE_OUTER = 33;
const RIGHT_EYE_INNER = 133;
const RIGHT_EYE_TOP = 159;
const RIGHT_EYE_BOTTOM = 145;
const RIGHT_IRIS_CENTER = 468;

const LEFT_EYE_INNER = 362;
const LEFT_EYE_OUTER = 263;
const LEFT_EYE_TOP = 386;
const LEFT_EYE_BOTTOM = 374;
const LEFT_IRIS_CENTER = 473;

export interface GazeUpdatePayload {
  /** Normalized screen viewport coordinates [0..1] */
  viewportX: number;
  viewportY: number;
  features: GazeFeatureSample;
  info: GazeFrameInfo;
}

export class GazeTracker {
  private landmarker: FaceLandmarker | null = null;
  private video: HTMLVideoElement | null = null;
  private stream: MediaStream | null = null;
  private rafId: number | null = null;
  private running = false;
  private lastVideoTime = -1;

  private readonly smoother = new OneEuroFilter2D(1.05, 0.055, 1.0);
  private calibrationModel: GazeCalibrationModel | null = null;
  private lastValidGaze = { x: 0.5, y: 0.5 };
  private latestFeatures: GazeFeatureSample | null = null;
  private cameraLabel: string | null = null;

  private onGazeUpdate?: (payload: GazeUpdatePayload) => void;
  private onStatusChange?: (info: GazeFrameInfo) => void;

  private statusInfo: GazeFrameInfo = {
    status: 'idle',
    confidence: 0,
    blinking: false,
    calibrated: false,
    calibrationErrorPx: null,
    cameraLabel: null,
    errorMessage: null,
  };

  constructor(
    callbacks?: {
      onGazeUpdate?: (payload: GazeUpdatePayload) => void;
      onStatusChange?: (info: GazeFrameInfo) => void;
    }
  ) {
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
    return this.latestFeatures;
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
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: 'user',
          width: { ideal: 640 },
          height: { ideal: 480 },
          frameRate: { ideal: 30, max: 60 },
        },
        audio: false,
      });

      this.stream = stream;
      const track = stream.getVideoTracks()[0];
      this.cameraLabel = track?.label || 'Front Camera';

      const video = document.createElement('video');
      video.srcObject = stream;
      video.playsInline = true;
      video.muted = true;
      await video.play();
      this.video = video;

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
          // Graceful CPU WASM fallback if WebGL/GPU delegate fails in browser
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
      this.emitStatus({
        status: 'tracking',
        cameraLabel: this.cameraLabel,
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
    this.latestFeatures = null;
    this.emitStatus({
      status: 'idle',
      confidence: 0,
      blinking: false,
      cameraLabel: null,
    });
  }

  applyCalibration(points: CalibrationPoint[]): GazeCalibrationModel | null {
    const model = fitGazeRidgeModel(points, 0.08);
    if (!model) return null;
    this.calibrationModel = model;
    const screenDiag = Math.hypot(window.innerWidth || 1440, window.innerHeight || 900);
    this.emitStatus({
      calibrated: true,
      calibrationErrorPx: Math.round(model.rmseNorm * screenDiag * 0.7),
    });
    return model;
  }

  clearCalibration(): void {
    this.calibrationModel = null;
    this.emitStatus({ calibrated: false, calibrationErrorPx: null });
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

    // Extract blendshapes map
    const bs = new Map<string, number>();
    const categories = result.faceBlendshapes?.[0]?.categories;
    if (categories) {
      for (const cat of categories) {
        bs.set(cat.categoryName, cat.score);
      }
    }

    const blinkL = bs.get('eyeBlinkLeft') ?? 0;
    const blinkR = bs.get('eyeBlinkRight') ?? 0;
    const blinking = blinkL > 0.48 || blinkR > 0.48;

    // Extract iris relative ratios inside both eye sockets
    const rOuter = landmarks[RIGHT_EYE_OUTER];
    const rInner = landmarks[RIGHT_EYE_INNER];
    const rTop = landmarks[RIGHT_EYE_TOP];
    const rBottom = landmarks[RIGHT_EYE_BOTTOM];
    const rIris = landmarks[RIGHT_IRIS_CENTER];

    const lInner = landmarks[LEFT_EYE_INNER];
    const lOuter = landmarks[LEFT_EYE_OUTER];
    const lTop = landmarks[LEFT_EYE_TOP];
    const lBottom = landmarks[LEFT_EYE_BOTTOM];
    const lIris = landmarks[LEFT_IRIS_CENTER];

    const rWidth = Math.max(1e-4, rInner.x - rOuter.x);
    const lWidth = Math.max(1e-4, lOuter.x - lInner.x);
    const rHeight = Math.max(1e-4, rBottom.y - rTop.y);
    const lHeight = Math.max(1e-4, lBottom.y - lTop.y);

    // Normalized [-1 .. 1], mirrored horizontally for front-facing webcam so looking screen-right => positive
    const rIrisX = ((rIris.x - rOuter.x) / rWidth - 0.5) * -2.0;
    const lIrisX = ((lIris.x - lInner.x) / lWidth - 0.5) * -2.0;
    const irisX = 0.5 * (rIrisX + lIrisX);

    const rIrisY = ((rIris.y - rTop.y) / rHeight - 0.5) * 2.0;
    const lIrisY = ((lIris.y - lTop.y) / lHeight - 0.5) * 2.0;
    const irisY = 0.5 * (rIrisY + lIrisY);

    // Eye-look blendshapes: combine both eyes for clean horizontal & vertical gaze signal
    const lookOutL = bs.get('eyeLookOutLeft') ?? 0;
    const lookInL = bs.get('eyeLookInLeft') ?? 0;
    const lookOutR = bs.get('eyeLookOutRight') ?? 0;
    const lookInR = bs.get('eyeLookInRight') ?? 0;
    const lookUp = 0.5 * ((bs.get('eyeLookUpLeft') ?? 0) + (bs.get('eyeLookUpRight') ?? 0));
    const lookDown = 0.5 * ((bs.get('eyeLookDownLeft') ?? 0) + (bs.get('eyeLookDownRight') ?? 0));

    // Looking to user's right (screen right) => eyeLookOutRight + eyeLookInLeft
    const lookH = 0.5 * ((lookOutR + lookInL) - (lookOutL + lookInR));
    const lookV = lookDown - lookUp;

    // Head yaw & pitch from 4x4 facial transformation matrix (column-major)
    let headYaw = 0;
    let headPitch = 0;
    const mat = result.facialTransformationMatrixes?.[0]?.data;
    if (mat && mat.length === 16) {
      // Forward Z axis in camera space (column 2: mat[8], mat[9], mat[10])
      const fx = mat[8];
      const fy = mat[9];
      const fz = Math.max(0.1, mat[10]);
      headYaw = Math.atan2(-fx, fz);
      headPitch = Math.atan2(-fy, fz);
    }

    const features: GazeFeatureSample = {
      irisX: Math.max(-1.5, Math.min(1.5, irisX)),
      irisY: Math.max(-1.5, Math.min(1.5, irisY)),
      headYaw: Math.max(-0.8, Math.min(0.8, headYaw)),
      headPitch: Math.max(-0.6, Math.min(0.6, headPitch)),
      lookH: Math.max(-1.2, Math.min(1.2, lookH)),
      lookV: Math.max(-1.2, Math.min(1.2, lookV)),
    };
    this.latestFeatures = features;

    // Freeze gaze during blinks so eyelid droop never throws fovea downward
    let targetX = this.lastValidGaze.x;
    let targetY = this.lastValidGaze.y;

    if (!blinking) {
      if (this.calibrationModel) {
        const pred = predictGazeWithModel(this.calibrationModel, features);
        targetX = pred.x;
        targetY = pred.y;
      } else {
        // Zero-calibration physiological heuristic mapping (iris + blendshapes + gentle head turn)
        const rawX = 0.5 + features.irisX * 0.72 + features.lookH * 0.42 + features.headYaw * 0.75;
        const rawY = 0.48 + features.irisY * 0.85 + features.lookV * 0.48 + features.headPitch * 0.85;
        targetX = Math.min(1, Math.max(0, rawX));
        targetY = Math.min(1, Math.max(0, rawY));
      }

      const smoothed = this.smoother.filter(targetX, targetY, nowMs);
      this.lastValidGaze = smoothed;
      targetX = smoothed.x;
      targetY = smoothed.y;
    }

    const openness = Math.max(0, 1 - 0.5 * (blinkL + blinkR));
    const confidence = Math.min(1, Math.max(0.2, openness * (this.calibrationModel ? 0.98 : 0.76)));

    const nextInfo: GazeFrameInfo = {
      ...this.statusInfo,
      status: 'tracking',
      confidence,
      blinking,
      cameraLabel: this.cameraLabel,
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
