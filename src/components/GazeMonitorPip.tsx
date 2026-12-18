import { useEffect, useRef } from 'react';
import type { CoTrainStats } from '../gaze/PointerGazeTrainer';
import type { GazeFrameInfo } from '../types/foveator';
import { TargetIcon } from './Icons';

interface GazeMonitorPipProps {
  visible: boolean;
  coTraining: boolean;
  coTrainStats: CoTrainStats | null;
  sourceVideo: HTMLVideoElement | null;
  info: GazeFrameInfo;
  onToggleCoTrain: () => void;
  onResetCoTrain: () => void;
  onCalibrate: () => void;
  onStop: () => void;
}

export function GazeMonitorPip({
  visible,
  coTraining,
  coTrainStats,
  sourceVideo,
  info,
  onToggleCoTrain,
  onResetCoTrain,
  onCalibrate,
  onStop,
}: GazeMonitorPipProps) {
  const previewRef = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    const el = previewRef.current;
    if (!el) return;
    if (visible && sourceVideo?.srcObject) {
      el.srcObject = sourceVideo.srcObject;
      void el.play().catch(() => {});
    } else {
      el.srcObject = null;
    }
  }, [visible, sourceVideo, info.status]);

  if (!visible) return null;

  const isLocked = info.status === 'tracking';
  const statusLabel =
    info.status === 'initializing'
      ? 'INIT'
      : info.status === 'no-face'
        ? 'NO FACE'
        : info.blinking
          ? 'BLINK HOLD'
          : coTraining
            ? coTrainStats?.isCapturing
              ? 'SAMPLING'
              : 'SCAN SCENE'
            : 'IRIS LOCK';

  return (
    <aside
      className={`gaze-pip ${coTraining ? 'gaze-pip--train' : ''}`}
      aria-label="Optical eye gaze monitor"
    >
      <div className="gaze-pip__video-wrap">
        <video ref={previewRef} className="gaze-pip__video" muted playsInline />
        <div className="gaze-pip__badge mono">
          <span
            className={`status-dot ${
              coTraining && coTrainStats?.isCapturing
                ? 'status-dot--live'
                : isLocked
                  ? 'status-dot--live'
                  : 'status-dot--warn'
            }`}
            aria-hidden="true"
          />
          <span>{statusLabel}</span>
        </div>
      </div>

      {coTraining && coTrainStats && (
        <div className="cotrain-panel">
          <div className="cotrain-panel__top mono">
            <span>ZONES {coTrainStats.populatedBins}/{coTrainStats.totalBins}</span>
            <span style={{ color: 'var(--accent-bright)' }}>
              {coTrainStats.cvErrorPx !== null
                ? `±${coTrainStats.cvErrorPx}px · ${coTrainStats.cvErrorDeg?.toFixed(1)}°`
                : 'SCAN 5+ ZONES'}
            </span>
          </div>

          <div className="cotrain-grid" aria-label="24-zone screen calibration coverage">
            {coTrainStats.binFill.map((fill, idx) => (
              <span
                key={idx}
                className={`cotrain-cell ${
                  idx === coTrainStats.activeBinIndex ? 'cotrain-cell--active' : ''
                }`}
                style={{
                  opacity: fill > 0 ? 0.28 + fill * 0.72 : 0.14,
                  backgroundColor:
                    fill >= 0.35
                      ? 'var(--accent)'
                      : fill > 0
                        ? 'var(--accent-bright)'
                        : 'rgb(255 255 255 / 0.35)',
                }}
              />
            ))}
          </div>

          <p className="cotrain-hint">
            Glide pointer slowly &amp; pause briefly across all corners while following with your eyes.
            Cyan ring shows live eye lock.
          </p>

          <div className="cotrain-actions">
            <button
              type="button"
              className="mini-btn mini-btn--accent"
              onClick={onToggleCoTrain}
              title="Finish training and switch to pure hands-free Eye Gaze"
            >
              Use Eye Gaze
            </button>
            <button
              type="button"
              className="mini-btn"
              onClick={onCalibrate}
              title="Test measured gaze error & run adaptive refinement"
            >
              Verify
            </button>
            <button
              type="button"
              className="mini-btn"
              onClick={onResetCoTrain}
              title="Clear collected pointer-gaze zones"
            >
              Clear
            </button>
          </div>
        </div>
      )}

      <div className="gaze-pip__footer">
        <span className="gaze-pip__meta mono">
          {info.calibrated
            ? `±${info.calibrationErrorPx ?? 24}px${
                info.calibrationErrorDeg !== null ? ` · ${info.calibrationErrorDeg.toFixed(1)}°` : ''
              }${info.calibrationPasses > 0 ? ` · P${info.calibrationPasses}` : ''}`
            : info.cameraResolution || 'UNCALIBRATED'}
        </span>
        <div style={{ display: 'flex', gap: 4 }}>
          {!coTraining && (
            <>
              <button
                type="button"
                className="mini-btn"
                onClick={onToggleCoTrain}
                title="Improve calibration by scanning the scene with your pointer"
              >
                Train
              </button>
              <button type="button" className="mini-btn" onClick={onCalibrate} title="3-pass calibrate & verify">
                <TargetIcon size={11} />
                <span>Cal</span>
              </button>
            </>
          )}
          <button type="button" className="mini-btn" onClick={onStop} title="Return to pointer tracking">
            Off
          </button>
        </div>
      </div>
    </aside>
  );
}
