import type { RetinalTelemetry, ScenePreset } from '../types/foveator';
import { ApertureMark, UploadIcon } from './Icons';

interface TopInstrumentBarProps {
  scenes: ScenePreset[];
  activeSceneId: string | null;
  activeLabel: string;
  telemetry: RetinalTelemetry;
  memoryEnabled: boolean;
  onSelectScene: (scene: ScenePreset) => void;
  onOpenImport: () => void;
  onToggleZen: () => void;
}

export function TopInstrumentBar({
  scenes,
  activeSceneId,
  activeLabel,
  telemetry,
  memoryEnabled,
  onSelectScene,
  onOpenImport,
  onToggleZen,
}: TopInstrumentBarProps) {
  return (
    <header className="top-bar" aria-label="Optical studio controls">
      <div className="top-bar__cluster">
        <div className="brand-mark">
          <ApertureMark size={18} />
          <span className="brand-mark__name">FOVEATOR</span>
        </div>

        <div className="scene-pills" role="group" aria-label="Reference optical scenes">
          {scenes.map((scene, i) => (
            <button
              key={scene.id}
              type="button"
              className="scene-pill"
              aria-pressed={activeSceneId === scene.id}
              onClick={() => onSelectScene(scene)}
            >
              <span className="mono" style={{ opacity: 0.55, marginRight: 5 }}>
                0{i + 1}
              </span>
              {scene.name}
            </button>
          ))}
        </div>
      </div>

      <div className="telemetry-pill mono" aria-label="Real-time retinal compression telemetry">
        <span className="telemetry-metric">
          <span className="telemetry-metric__label">Saved</span>
          <span className="telemetry-metric__value telemetry-metric__value--accent">
            {telemetry.bandwidthSavedPct.toFixed(1)}%
          </span>
        </span>
        <span className="telemetry-metric">
          <span className="telemetry-metric__label">Field</span>
          <span className="telemetry-metric__value">
            {telemetry.effectiveMegapixels.toFixed(2)}/{telemetry.rawMegapixels.toFixed(2)} MP
          </span>
        </span>
        {memoryEnabled && (
          <span className="telemetry-metric">
            <span className="telemetry-metric__label">Mem</span>
            <span className="telemetry-metric__value">
              {telemetry.memoryCoveragePct.toFixed(0)}%
            </span>
          </span>
        )}
        <span className="telemetry-metric">
          <span className="telemetry-metric__label">Scene</span>
          <span className="telemetry-metric__value" style={{ maxWidth: 130, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {activeLabel}
          </span>
        </span>
      </div>

      <div className="top-bar__cluster">
        <button
          type="button"
          className="dock-btn"
          onClick={onOpenImport}
          title="Upload image or paste image URL"
        >
          <UploadIcon size={14} />
          <span>Load Image</span>
        </button>
        <button
          type="button"
          className="dock-btn"
          onClick={onToggleZen}
          aria-label="Hide interface (H)"
          title="Hide HUD (H)"
        >
          <span className="mono" style={{ fontSize: '0.72rem' }}>HUD</span>
        </button>
      </div>
    </header>
  );
}
