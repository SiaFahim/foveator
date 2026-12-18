import { useEffect, useRef } from 'react';
import type {
  GazeFrameInfo,
  InputMode,
  LensMode,
  ReticleMode,
  ScreenGeometryMode,
} from '../types/foveator';
import { attachToolbarRovingFallback } from '../utils/polyfills';
import {
  CurvedScreenIcon,
  EyeIcon,
  PointerIcon,
  ResetIcon,
  ReticleIcon,
  RetinalMapIcon,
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
  geometryMode: ScreenGeometryMode;
  labOpen: boolean;
  onSelectInputMode: (mode: InputMode) => void;
  onOpenCalibration: () => void;
  onToggleMemory: (enabled: boolean) => void;
  onResetMemory: () => void;
  onSelectLens: (lens: LensMode) => void;
  onCycleReticle: () => void;
  onToggleGeometryMode: (mode: Exclude<ScreenGeometryMode, 'flat'>) => void;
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
  geometryMode,
  labOpen,
  onSelectInputMode,
  onOpenCalibration,
  onToggleMemory,
  onResetMemory,
  onSelectLens,
  onCycleReticle,
  onToggleGeometryMode,
  onToggleLab,
}: FloatingDockProps) {
  const toolbarRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = toolbarRef.current;
    if (!el) return;
    return attachToolbarRovingFallback(el);
  }, []);

  const cameraActive = inputMode === 'gaze' || inputMode === 'co-train';
  const gazeLive = cameraActive && gazeInfo.status === 'tracking';
  const gazeStarting = cameraActive && gazeInfo.status === 'initializing';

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
            aria-pressed={inputMode === 'gaze'}
            aria-disabled={!hasCamera && !cameraActive ? 'true' : undefined}
            onClick={() => {
              if (!hasCamera && !cameraActive) return;
              onSelectInputMode('gaze');
            }}
            title={hasCamera ? 'Track fovea from laptop camera eye gaze (G)' : 'No camera detected'}
          >
            <EyeIcon size={14} />
            <span>{gazeStarting ? 'Starting…' : 'Eye Gaze'}</span>
            {cameraActive && (
              <span
                className={`status-dot ${gazeLive ? 'status-dot--live' : 'status-dot--warn'}`}
                aria-hidden="true"
              />
            )}
          </button>
          {cameraActive && (
            <>
              <button
                type="button"
                className="dock-btn"
                aria-pressed={inputMode === 'co-train'}
                onClick={() =>
                  onSelectInputMode(inputMode === 'co-train' ? 'gaze' : 'co-train')
                }
                title="Free-flow Pointer + Eye Gaze calibration: glide pointer over the scene while following it with your eyes (T)"
              >
                <span>Pointer Train</span>
              </button>
              <button
                type="button"
                className="dock-btn"
                onClick={onOpenCalibration}
                title="Run 3-pass closed-loop optical gaze calibration & error test"
              >
                <TargetIcon size={14} />
                <span>{gazeInfo.calibrated ? 'Verify / Cal' : 'Calibrate'}</span>
              </button>
            </>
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

        {/* Screen Curvature Geometry, Reticle & Optical Lab Inspector */}
        <div className="dock-group" role="group" aria-label="Optical geometry and instruments">
          <button
            type="button"
            className="dock-btn"
            aria-pressed={geometryMode === 'concave'}
            onClick={() => onToggleGeometryMode('concave')}
            title="Concave Dome: wrap curved display around your point of view (C)"
          >
            <CurvedScreenIcon size={14} />
            <span>Concave</span>
          </button>
          <button
            type="button"
            className="dock-btn"
            aria-pressed={geometryMode === 'retinal-map'}
            onClick={() => onToggleGeometryMode('retinal-map')}
            title="Retinal / V1 Map: flattened retinal & cortical foveal projection (V)"
          >
            <RetinalMapIcon size={14} />
            <span>V1 Map</span>
          </button>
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
