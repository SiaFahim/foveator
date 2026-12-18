import { useId, type CSSProperties } from 'react';
import {
  OPTICAL_PRESETS,
  type MemoryParams,
  type OpticalParams,
  type OpticalPresetId,
  type RetinalTelemetry,
} from '../types/foveator';
import { CloseIcon, DownloadIcon, ResetIcon } from './Icons';

interface SliderControlProps {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  displayValue: string;
  hint?: string;
  onChange: (value: number) => void;
}

function OpticalSlider({
  label,
  value,
  min,
  max,
  step,
  displayValue,
  hint,
  onChange,
}: SliderControlProps) {
  const id = useId();
  const sliderStyle = {
    '--attr-min': String(min),
    '--attr-max': String(max),
    '--control-value': String(value),
  } as CSSProperties;

  return (
    <div className="slider-field">
      <div className="slider-field__top">
        <label className="slider-field__label" htmlFor={id}>
          {label}
        </label>
        <span className="slider-field__val mono">{displayValue}</span>
      </div>
      <input
        id={id}
        type="range"
        className="opt-slider"
        min={min}
        max={max}
        step={step}
        value={value}
        aria-valuetext={displayValue}
        style={sliderStyle}
        onChange={(e) => onChange(parseFloat(e.target.value))}
      />
      {hint && <p className="slider-field__hint">{hint}</p>}
    </div>
  );
}

interface OpticalLabDrawerProps {
  open: boolean;
  optical: OpticalParams;
  memory: MemoryParams;
  telemetry: RetinalTelemetry;
  onClose: () => void;
  onUpdateOptical: (next: OpticalParams) => void;
  onUpdateMemory: (next: MemoryParams) => void;
  onResetMemory: () => void;
  onExportSnapshot: () => void;
}

const PRESET_LIST: Array<{ id: Exclude<OpticalPresetId, 'custom'>; label: string }> = [
  { id: 'biological', label: 'Human Retina' },
  { id: 'mesopic', label: 'Twilight Rod-Shift' },
  { id: 'bandwidth', label: 'Max Compression' },
  { id: 'spatial-only', label: 'Spatial Acuity Only' },
];

export function OpticalLabDrawer({
  open,
  optical,
  memory,
  telemetry,
  onClose,
  onUpdateOptical,
  onUpdateMemory,
  onResetMemory,
  onExportSnapshot,
}: OpticalLabDrawerProps) {
  if (!open) return null;

  const setOptField = <
    K extends keyof Omit<OpticalParams, 'preset' | 'geometryMode' | 'retinalCurvature'>
  >(
    key: K,
    val: number
  ) => {
    onUpdateOptical({ ...optical, [key]: val, preset: 'custom' });
  };

  const applyPreset = (id: Exclude<OpticalPresetId, 'custom'>) => {
    onUpdateOptical({ ...optical, ...OPTICAL_PRESETS[id], preset: id });
  };

  return (
    <aside className="lab-drawer" aria-label="Optical parameters inspector">
      <div className="lab-drawer__header">
        <h2 className="lab-drawer__title">Optical Lab Parameters</h2>
        <button
          type="button"
          className="dock-btn"
          style={{ padding: '0 8px', minInlineSize: 30, minBlockSize: 30 }}
          onClick={onClose}
          aria-label="Close Optical Lab"
        >
          <CloseIcon size={14} />
        </button>
      </div>

      <div className="lab-drawer__body">
        {/* Live Retinal Bandwidth Breakdown */}
        <section className="lab-section" aria-label="Retinal bandwidth telemetry">
          <div className="lab-section__header">
            <h3 className="lab-section__label">Retinal Compression</h3>
            <span className="mono" style={{ fontSize: '0.68rem', color: 'var(--text-muted)' }}>
              {telemetry.imageWidth}×{telemetry.imageHeight} · {telemetry.fps} FPS
            </span>
          </div>
          <div className="lab-telemetry-grid mono">
            <div className="lab-stat-box">
              <span className="lab-stat-box__k">Data Saved</span>
              <span className="lab-stat-box__v lab-stat-box__v--accent">
                {telemetry.bandwidthSavedPct.toFixed(1)}%
              </span>
            </div>
            <div className="lab-stat-box">
              <span className="lab-stat-box__k">Eff. Samples</span>
              <span className="lab-stat-box__v">
                {telemetry.effectiveMegapixels.toFixed(2)} MP
              </span>
            </div>
            <div className="lab-stat-box">
              <span className="lab-stat-box__k">Scene Memory</span>
              <span className="lab-stat-box__v">
                {memory.enabled ? `${telemetry.memoryCoveragePct.toFixed(1)}%` : 'OFF'}
              </span>
            </div>
            <div className="lab-stat-box">
              <span className="lab-stat-box__k">Peak Revisit</span>
              <span className="lab-stat-box__v">
                {memory.enabled ? `${telemetry.peakConsolidationPct.toFixed(0)}%` : '—'}
              </span>
            </div>
          </div>
          <button type="button" className="mini-btn" onClick={onExportSnapshot}>
            <DownloadIcon size={13} />
            <span>Export Foveated Frame (PNG)</span>
          </button>
        </section>

        <hr className="lab-divider" />

        {/* Physiological Presets */}
        <section className="lab-section" aria-label="Retinal model presets">
          <h3 className="lab-section__label">Retinal Profile</h3>
          <div className="preset-grid" role="group" aria-label="Retinal presets">
            {PRESET_LIST.map((p) => (
              <button
                key={p.id}
                type="button"
                className="preset-btn"
                aria-pressed={optical.preset === p.id}
                onClick={() => applyPreset(p.id)}
              >
                {p.label}
              </button>
            ))}
          </div>
        </section>

        {/* Retinal Optics Sliders */}
        <section className="lab-section" aria-label="Human retinal optics">
          <h3 className="lab-section__label">Human Visual System</h3>
          <OpticalSlider
            label="Horizontal Field of View"
            value={optical.fovDegrees}
            min={24}
            max={78}
            step={1}
            displayValue={`${optical.fovDegrees.toFixed(0)}°`}
            hint="Maps screen pixels to degrees of retinal eccentricity."
            onChange={(v) => setOptField('fovDegrees', v)}
          />
          <OpticalSlider
            label="Cortical Magnification E₂"
            value={optical.e2Spatial}
            min={1.0}
            max={5.0}
            step={0.1}
            displayValue={`${optical.e2Spatial.toFixed(1)}°`}
            hint="Eccentricity where spatial acuity halves (~2.3° in human V1)."
            onChange={(v) => setOptField('e2Spatial', v)}
          />
          <OpticalSlider
            label="Cone Chromatic Loss (L−M / S)"
            value={optical.coneLossStrength}
            min={0}
            max={1.4}
            step={0.05}
            displayValue={`${Math.round(optical.coneLossStrength * 100)}%`}
            hint="Red–green cones attenuate steeply; blue–yellow persists further out."
            onChange={(v) => setOptField('coneLossStrength', v)}
          />
          <OpticalSlider
            label="Bouma Peripheral Crowding"
            value={optical.peripheralCrowding}
            min={0}
            max={1.0}
            step={0.05}
            displayValue={`${Math.round(optical.peripheralCrowding * 100)}%`}
            hint="Radially elongated receptive-field pooling in peripheral vision."
            onChange={(v) => setOptField('peripheralCrowding', v)}
          />
          <OpticalSlider
            label="Purkinje Rod Shift"
            value={optical.rodPurkinjeShift}
            min={0}
            max={1.0}
            step={0.05}
            displayValue={`${Math.round(optical.rodPurkinjeShift * 100)}%`}
            hint="Subtle scotopic rod luminance weighting (~498 nm) in far periphery."
            onChange={(v) => setOptField('rodPurkinjeShift', v)}
          />
        </section>

        <hr className="lab-divider" />

        {/* Spherical Retinal Screen Geometry */}
        <section className="lab-section" aria-label="Retinal screen geometry modes">
          <div className="lab-section__header">
            <h3 className="lab-section__label">Retinal Screen Geometry</h3>
            <span className="mono" style={{ fontSize: '0.68rem', color: 'var(--accent-bright)' }}>
              {optical.geometryMode === 'concave'
                ? 'CONCAVE DOME'
                : optical.geometryMode === 'retinal-map'
                  ? 'RETINAL / V1'
                  : 'FLAT'}
            </span>
          </div>

          <label className="lab-toggle-row">
            <div>
              <div className="slider-field__label">Concave Dome</div>
              <p className="slider-field__hint">
                Curves screen around your POV like the inside of a retinal bowl (C).
              </p>
            </div>
            <input
              type="checkbox"
              checked={optical.geometryMode === 'concave'}
              onChange={(e) =>
                onUpdateOptical({
                  ...optical,
                  geometryMode: e.target.checked ? 'concave' : 'flat',
                  retinalCurvature:
                    e.target.checked && optical.retinalCurvature < 0.15
                      ? 0.72
                      : optical.retinalCurvature,
                })
              }
              {...({ switch: '' } as Record<string, string>)}
            />
          </label>

          <label className="lab-toggle-row">
            <div>
              <div className="slider-field__label">Retinal / V1 Map</div>
              <p className="slider-field__hint">
                Unrolled retinal surface &amp; V1 cortical barrel magnification at fovea (V).
              </p>
            </div>
            <input
              type="checkbox"
              checked={optical.geometryMode === 'retinal-map'}
              onChange={(e) =>
                onUpdateOptical({
                  ...optical,
                  geometryMode: e.target.checked ? 'retinal-map' : 'flat',
                  retinalCurvature:
                    e.target.checked && optical.retinalCurvature < 0.15
                      ? 0.72
                      : optical.retinalCurvature,
                })
              }
              {...({ switch: '' } as Record<string, string>)}
            />
          </label>

          <OpticalSlider
            label="Curvature Intensity"
            value={optical.geometryMode === 'flat' ? 0 : optical.retinalCurvature}
            min={0}
            max={1.0}
            step={0.02}
            displayValue={`${Math.round(
              (optical.geometryMode === 'flat' ? 0 : optical.retinalCurvature) * 100
            )}%`}
            hint="Adjusts spherical warp strength for whichever curved mode is active."
            onChange={(v) =>
              onUpdateOptical({
                ...optical,
                geometryMode:
                  v <= 0.01
                    ? 'flat'
                    : optical.geometryMode === 'flat'
                      ? 'concave'
                      : optical.geometryMode,
                retinalCurvature: v > 0.01 ? v : optical.retinalCurvature,
              })
            }
          />
        </section>

        <hr className="lab-divider" />

        {/* Perceptual Scene Memory Tuning */}
        <section className="lab-section" aria-label="Perceptual scene memory settings">
          <div className="lab-section__header">
            <h3 className="lab-section__label">Perceptual Scene Memory</h3>
            {memory.enabled && (
              <button type="button" className="mini-btn" onClick={onResetMemory}>
                <ResetIcon size={12} />
                <span>Reset POV</span>
              </button>
            )}
          </div>

          <OpticalSlider
            label="First-Glance Recall Acuity"
            value={memory.initialRecallAcuity}
            min={0.45}
            max={0.85}
            step={0.02}
            displayValue={`${Math.round(memory.initialRecallAcuity * 100)}%`}
            hint="Resolution retained after a single fixation before revisiting."
            onChange={(v) => onUpdateMemory({ ...memory, initialRecallAcuity: v })}
          />
          <OpticalSlider
            label="Revisit Consolidation Gain"
            value={memory.revisitGain}
            min={0.2}
            max={1.5}
            step={0.05}
            displayValue={`${Math.round(memory.revisitGain * 100)}%`}
            hint="How rapidly repeated gazes sharpen remembered resolution & slow decay."
            onChange={(v) => onUpdateMemory({ ...memory, revisitGain: v })}
          />
          <OpticalSlider
            label="Forgetting Half-Life"
            value={memory.forgettingHalfLifeSec}
            min={4}
            max={45}
            step={1}
            displayValue={`${memory.forgettingHalfLifeSec.toFixed(0)} s`}
            hint="Unattended gaze points gradually revert to baseline foveation."
            onChange={(v) => onUpdateMemory({ ...memory, forgettingHalfLifeSec: v })}
          />
          <OpticalSlider
            label="Saccadic Interference"
            value={memory.saccadicInterference}
            min={0}
            max={1.4}
            step={0.05}
            displayValue={`${Math.round(memory.saccadicInterference * 100)}%`}
            hint="Exploring new regions accelerates forgetting of neglected areas."
            onChange={(v) => onUpdateMemory({ ...memory, saccadicInterference: v })}
          />
        </section>

        <details className="lab-details">
          <summary>
            <span>Keyboard Shortcuts</span>
            <span className="mono" style={{ opacity: 0.6 }}>?</span>
          </summary>
          <ul className="shortcut-list">
            <li><span>Peek raw uncompressed</span><span className="kbd">Hold Space</span></li>
            <li><span>Toggle Scene Memory</span><span className="kbd">M</span></li>
            <li><span>Reset POV / Clear Memory</span><span className="kbd">R</span></li>
            <li><span>Toggle Camera Eye Gaze</span><span className="kbd">G</span></li>
            <li><span>Pointer + Gaze Free-Flow Train</span><span className="kbd">T</span></li>
            <li><span>Toggle Concave Dome Screen</span><span className="kbd">C</span></li>
            <li><span>Toggle Retinal / V1 Map</span><span className="kbd">V</span></li>
            <li><span>Lens: Retina / Map / Split / Raw</span><span className="kbd">1–4</span></li>
            <li><span>Hide / Show HUD</span><span className="kbd">H</span></li>
            <li><span>Paste image or URL</span><span className="kbd">⌘V</span></li>
          </ul>
        </details>
      </div>
    </aside>
  );
}
