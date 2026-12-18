import { useEffect, useRef } from 'react';
import type { GazeFrameInfo } from '../types/foveator';
import { TargetIcon } from './Icons';

interface GazeMonitorPipProps {
  visible: boolean;
  sourceVideo: HTMLVideoElement | null;
  info: GazeFrameInfo;
  onCalibrate: () => void;
  onStop: () => void;
}

export function GazeMonitorPip({
  visible,
  sourceVideo,
  info,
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
          : 'IRIS LOCK';

  return (
    <aside className="gaze-pip" aria-label="Optical eye gaze monitor">
      <div className="gaze-pip__video-wrap">
        <video ref={previewRef} className="gaze-pip__video" muted playsInline />
        <div className="gaze-pip__badge mono">
          <span
            className={`status-dot ${isLocked ? 'status-dot--live' : 'status-dot--warn'}`}
            aria-hidden="true"
          />
          <span>{statusLabel}</span>
        </div>
      </div>
      <div className="gaze-pip__footer">
        <span className="gaze-pip__meta mono">
          {info.calibrated
            ? `CAL ±${info.calibrationErrorPx ?? 24}px`
            : 'UNCALIBRATED'}
        </span>
        <div style={{ display: 'flex', gap: 4 }}>
          <button type="button" className="mini-btn" onClick={onCalibrate} title="Calibrate eye gaze">
            <TargetIcon size={11} />
            <span>Cal</span>
          </button>
          <button type="button" className="mini-btn" onClick={onStop} title="Return to pointer tracking">
            Off
          </button>
        </div>
      </div>
    </aside>
  );
}
