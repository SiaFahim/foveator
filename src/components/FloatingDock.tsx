import { useEffect, useRef } from 'react';
import type { GazeFrameInfo, InputMode, LensMode, ReticleMode } from '../types/foveator';
import { attachToolbarRovingFallback } from '../utils/polyfills';
import {
  EyeIcon,
  PointerIcon,
  ResetIcon,
  ReticleIcon,
  SlidersIcon,
  TargetIcon,
} from './Icons';

interface FloatingDockProps {
  inputMode: InputMode;
  hasCamera: boolean;
  gazeInfo: GazeFrameInfo;
  memoryEnabled: boolean;
  memoryCoveragePct: number;
  lensMode: LensMode;
  reticleMode: ReticleMode;
  labOpen: boolean;
  onSelectInputMode: (mode: InputMode) => void;
  onOpenCalibration: () => void;
  onToggleMemory: (enabled: boolean) => void;
  onResetMemory: () => void;
  onSelectLens: (lens: LensMode) => void;
  onCycleReticle: () => void;
  onToggleLab: () => void;
}

const RETICLE_LABELS: Record<ReticleMode, string> = {
  off: 'Reticle Off',
  minimal: '2° Fovea',
  zones: '2°·5°·10°',
};

export function FloatingDock({
  inputMode,
  hasCamera,
  gazeInfo,
  memoryEnabled,
  memoryCoveragePct,
  lensMode,
  reticleMode,
  labOpen,
  onSelectInputMode,
  onOpenCalibration,
  onToggleMemory,
  onResetMemory,
  onSelectLens,
  onCycleReticle,
  onToggleLab,
}: FloatingDockProps) {
  const toolbarRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = toolbarRef.current;
    if (!el) return;
    return attachToolbarRovingFallback(el);
  }, []);

  const gazeActive = inputMode === 'gaze';
  const gazeLive = gazeActive && gazeInfo.status === 'tracking';
  const gazeStarting = gazeActive && gazeInfo.status === 'initializing';

  return (
    <div className="bottom-dock-wrap">
      <div
        ref={toolbarRef}
        className="bottom-dock"
        role="toolbar"
        aria-label="Retinal foveation controls"
        aria-controls="foveator-stage"
        {...({ focusgroup: 'toolbar wrap' } as Record<string, string>)}
      >
        {/* Tracking Input Group */}
        <div className="dock-group" role="group" aria-label="Fovea tracking source">
          <button
            type="button"
            className="dock-btn"
            aria-pressed={inputMode === 'pointer'}
            onClick={() => onSelectInputMode('pointer')}
            title="Track fovea with pointer"
          >
            <PointerIcon size={14} />
            <span>Pointer</span>
          </button>
          <button
            type="button"
            className="dock-btn"
            aria-pressed={gazeActive}
            aria-disabled={!hasCamera && !gazeActive ? 'true' : undefined}
            onClick={() => {
              if (!hasCamera && !gazeActive) return;
              onSelectInputMode('gaze');
            }}
            title={hasCamera ? 'Track fovea from laptop camera eye gaze (G)' : 'No camera detected'}
          >
            <EyeIcon size={14} />
            <span>{gazeStarting ? 'Starting…' : 'Eye Gaze'}</span>
            {gazeActive && (
              <span
                className={`status-dot ${gazeLive ? 'status-dot--live' : 'status-dot--warn'}`}
                aria-hidden="true"
              />
            )}
          </button>
          {gazeActive && (
            <button
              type="button"
              className="dock-btn"
              onClick={onOpenCalibration}
              title="Run 9-point optical gaze calibration"
            >
              <TargetIcon size={14} />
              <span>{gazeInfo.calibrated ? 'Recalibrate' : 'Calibrate'}</span>
            </button>
          )}
        </div>

        <span role="separator" aria-orientation="vertical" />

        {/* Perceptual Scene Memory Group */}
        <div className="dock-group" role="group" aria-label="Perceptual scene memory">
          <label className="dock-switch-wrap" title="Remember visited gaze points & refine resolution on revisits (M)">
            <input
              type="checkbox"
              checked={memoryEnabled}
              onChange={(e) => onToggleMemory(e.target.checked)}
              {...({ switch: '' } as Record<string, string>)}
            />
            <span>Scene Memory</span>
            {memoryEnabled && (
              <span className="dock-switch-wrap__meta mono">
                {memoryCoveragePct.toFixed(0)}%
              </span>
            )}
          </label>
          <button
            type="button"
            className="dock-btn"
            aria-label="Reset point of view and clear remembered gazes (R)"
            aria-disabled={!memoryEnabled ? 'true' : undefined}
            onClick={() => {
              if (!memoryEnabled) return;
              onResetMemory();
            }}
            title="Reset POV / Clear Memory (R)"
          >
            <ResetIcon size={14} />
            <span>Reset POV</span>
          </button>
        </div>

        <span role="separator" aria-orientation="vertical" />

        {/* Optical Lens Group */}
        <div className="dock-group" role="group" aria-label="Optical visualization lens">
          <button
            type="button"
            className="dock-btn"
            aria-pressed={lensMode === 'retina'}
            onClick={() => onSelectLens('retina')}
            title="Biological retinal view (1)"
          >
            Retina
          </button>
          <button
            type="button"
            className="dock-btn"
            aria-pressed={lensMode === 'memory-map'}
            onClick={() => onSelectLens('memory-map')}
            title="Acuity & perceptual memory contour map (2)"
          >
            Memory Map
          </button>
          <button
            type="button"
            className="dock-btn"
            aria-pressed={lensMode === 'split'}
            onClick={() => onSelectLens('split')}
            title="Split-curtain comparison: Original vs Retina (3)"
          >
            Split
          </button>
          <button
            type="button"
            className="dock-btn"
            aria-pressed={lensMode === 'original'}
            onClick={() => onSelectLens('original')}
            title="Unprocessed original image (4 or hold Space)"
          >
            Raw
          </button>
        </div>

        <span role="separator" aria-orientation="vertical" />

        {/* Reticle & Optical Lab Inspector */}
        <div className="dock-group" role="group" aria-label="Optical instruments">
          <button
            type="button"
            className="dock-btn"
            aria-pressed={reticleMode !== 'off'}
            onClick={onCycleReticle}
            title="Cycle retinal eccentricity rings (Off / 2° / 2°·5°·10°)"
          >
            <ReticleIcon size={14} />
            <span>{RETICLE_LABELS[reticleMode]}</span>
          </button>
          <button
            type="button"
            className="dock-btn"
            aria-pressed={labOpen}
            onClick={onToggleLab}
            title="Open Optical Lab parameters"
          >
            <SlidersIcon size={14} />
            <span>Optics</span>
          </button>
        </div>
      </div>
    </div>
  );
}
