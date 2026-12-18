import { useCallback, useEffect, useRef, useState } from 'react';
import type { CalibrationPoint, GazeFeatureSample } from '../gaze/RidgeRegression';
import { closeDialogSmoothly } from '../utils/polyfills';

// 9 well-distributed calibration targets across viewport [0.1..0.9]
const CALIBRATION_TARGETS: Array<{ x: number; y: number }> = [
  { x: 0.5, y: 0.5 },
  { x: 0.12, y: 0.15 },
  { x: 0.5, y: 0.14 },
  { x: 0.88, y: 0.15 },
  { x: 0.88, y: 0.5 },
  { x: 0.88, y: 0.85 },
  { x: 0.5, y: 0.86 },
  { x: 0.12, y: 0.85 },
  { x: 0.12, y: 0.5 },
];

const SAMPLES_PER_TARGET = 12;

interface CalibrationDialogProps {
  open: boolean;
  getLatestFeatures: () => GazeFeatureSample | null;
  onComplete: (points: CalibrationPoint[]) => void;
  onClose: () => void;
}

export function CalibrationDialog({
  open,
  getLatestFeatures,
  onComplete,
  onClose,
}: CalibrationDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [stepIdx, setStepIdx] = useState(0);
  const [capturing, setCapturing] = useState(false);
  const [sampleHint, setSampleHint] = useState('Look directly at the amber reticle, then click it (or press Space).');
  const collectedRef = useRef<CalibrationPoint[]>([]);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (open && !dialog.open) {
      collectedRef.current = [];
      setStepIdx(0);
      setCapturing(false);
      setSampleHint('Look directly at the amber reticle, then click it (or press Space).');
      dialog.showModal();
    } else if (!open && dialog.open) {
      void closeDialogSmoothly(dialog);
    }
  }, [open]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    const handleNativeClose = () => {
      if (timerRef.current !== null) {
        window.clearInterval(timerRef.current);
        timerRef.current = null;
      }
      dialog.returnValue = '';
      onClose();
    };
    const handleCancel = (e: Event) => {
      e.preventDefault();
      void closeDialogSmoothly(dialog);
    };
    dialog.addEventListener('close', handleNativeClose);
    dialog.addEventListener('cancel', handleCancel);
    return () => {
      dialog.removeEventListener('close', handleNativeClose);
      dialog.removeEventListener('cancel', handleCancel);
    };
  }, [onClose]);

  const captureCurrentTarget = useCallback(() => {
    if (capturing) return;
    const target = CALIBRATION_TARGETS[stepIdx];
    if (!target) return;

    const initial = getLatestFeatures();
    if (!initial) {
      setSampleHint('Face not locked yet — center your face in front of the camera and try again.');
      return;
    }

    setCapturing(true);
    setSampleHint('Hold steady… sampling iris vectors');
    let count = 0;

    timerRef.current = window.setInterval(() => {
      const feat = getLatestFeatures();
      if (feat) {
        collectedRef.current.push({
          features: { ...feat },
          targetX: target.x,
          targetY: target.y,
        });
        count += 1;
      }

      if (count >= SAMPLES_PER_TARGET) {
        if (timerRef.current !== null) {
          window.clearInterval(timerRef.current);
          timerRef.current = null;
        }
        setCapturing(false);

        if (stepIdx + 1 >= CALIBRATION_TARGETS.length) {
          onComplete([...collectedRef.current]);
          void closeDialogSmoothly(dialogRef.current);
        } else {
          setStepIdx((prev) => prev + 1);
          setSampleHint('Look at the next amber reticle and click it (or press Space).');
        }
      }
    }, 36);
  }, [capturing, getLatestFeatures, onComplete, stepIdx]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code === 'Space' || e.key === 'Enter') {
        e.preventDefault();
        captureCurrentTarget();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, captureCurrentTarget]);

  const currentTarget = CALIBRATION_TARGETS[stepIdx] ?? CALIBRATION_TARGETS[0];

  return (
    <dialog
      ref={dialogRef}
      className="opt-dialog opt-dialog--fullscreen"
      aria-labelledby="calib-title"
    >
      <div className="calib-stage">
        <div className="calib-hud">
          <h1 id="calib-title" className="mono">
            Optical Gaze Calibration · {stepIdx + 1}/{CALIBRATION_TARGETS.length}
          </h1>
          <p>{sampleHint}</p>
          <div className="calib-progress-dots" aria-hidden="true">
            {CALIBRATION_TARGETS.map((_, i) => (
              <span
                key={i}
                className={`calib-dot ${
                  i < stepIdx ? 'calib-dot--done' : i === stepIdx ? 'calib-dot--active' : ''
                }`}
              />
            ))}
          </div>
          <button
            type="button"
            className="mini-btn"
            style={{ marginTop: 6 }}
            onClick={() => void closeDialogSmoothly(dialogRef.current)}
          >
            Cancel (Esc)
          </button>
        </div>

        <button
          type="button"
          className="calib-target"
          style={{
            left: `${currentTarget.x * 100}%`,
            top: `${currentTarget.y * 100}%`,
          }}
          aria-label={`Calibration target ${stepIdx + 1} of ${CALIBRATION_TARGETS.length}`}
          onClick={captureCurrentTarget}
          autoFocus
        >
          {capturing && <span className="calib-target__ring" aria-hidden="true" />}
          <span className="calib-target__core" aria-hidden="true" />
        </button>
      </div>
    </dialog>
  );
}
