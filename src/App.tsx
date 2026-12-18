import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { CalibrationDialog } from './components/CalibrationDialog';
import { FloatingDock } from './components/FloatingDock';
import { GazeMonitorPip } from './components/GazeMonitorPip';
import { SplitArrowsIcon, UploadIcon } from './components/Icons';
import { ImageImportDialog } from './components/ImageImportDialog';
import { OpticalLabDrawer } from './components/OpticalLabDrawer';
import { RetinalReticle, type RetinalReticleHandle } from './components/RetinalReticle';
import { TopInstrumentBar } from './components/TopInstrumentBar';
import { DEMO_SCENES } from './data/scenes';
import { FoveationRenderer } from './engine/FoveationRenderer';
import { GazeTracker } from './gaze/GazeTracker';
import { PointerGazeTrainer, type CoTrainStats } from './gaze/PointerGazeTrainer';
import type {
  CalibrationPoint,
  GazeCalibrationModel,
  VerificationReport,
} from './gaze/RidgeRegression';
import {
  DEFAULT_MEMORY_PARAMS,
  DEFAULT_OPTICAL_PARAMS,
  type CalibrationPassSummary,
  type GazeFrameInfo,
  type InputMode,
  type LensMode,
  type MemoryParams,
  type OpticalParams,
  type ReticleMode,
  type RetinalTelemetry,
  type ScenePreset,
  type ScreenGeometryMode,
} from './types/foveator';
import { loadImageFromFile, loadImageFromUrl, type LoadedSceneImage } from './utils/imageLoader';

const INITIAL_TELEMETRY: RetinalTelemetry = {
  imageWidth: 1344,
  imageHeight: 756,
  rawMegapixels: 1.02,
  effectiveMegapixels: 0.11,
  bandwidthSavedPct: 89.2,
  memoryCoveragePct: 0,
  peakConsolidationPct: 0,
  gazeEccentricityDeg: 0,
  gazeX: 0.5,
  gazeY: 0.5,
  fps: 60,
};

const INITIAL_GAZE_INFO: GazeFrameInfo = {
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

export function App() {
  const stageRootRef = useRef<HTMLDivElement>(null);
  const frameRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const reticleRef = useRef<RetinalReticleHandle>(null);

  const rendererRef = useRef<FoveationRenderer | null>(null);
  const gazeTrackerRef = useRef<GazeTracker | null>(null);
  const coTrainerRef = useRef<PointerGazeTrainer>(new PointerGazeTrainer());
  const eyeEchoRef = useRef<HTMLDivElement>(null);
  const lastGazeNormRef = useRef({ x: 0.5, y: 0.5 });

  const [webglError, setWebglError] = useState<string | null>(null);
  const [activeSceneId, setActiveSceneId] = useState<string | null>(DEMO_SCENES[0].id);
  const [activeLabel, setActiveLabel] = useState<string>(DEMO_SCENES[0].name);
  const [imageDims, setImageDims] = useState({ width: 1344, height: 756 });
  const [frameSize, setFrameSize] = useState({ width: 960, height: 540 });

  const [optical, setOptical] = useState<OpticalParams>(DEFAULT_OPTICAL_PARAMS);
  const [memory, setMemory] = useState<MemoryParams>(DEFAULT_MEMORY_PARAMS);
  const [inputMode, setInputMode] = useState<InputMode>('pointer');
  const [lensMode, setLensMode] = useState<LensMode>('retina');
  const [splitPos, setSplitPos] = useState<number>(0.5);
  const [reticleMode, setReticleMode] = useState<ReticleMode>('minimal');
  const [zenMode, setZenMode] = useState<boolean>(false);
  const [labOpen, setLabOpen] = useState<boolean>(false);

  const [importOpen, setImportOpen] = useState<boolean>(false);
  const [importBusy, setImportBusy] = useState<boolean>(false);
  const [importError, setImportError] = useState<string | null>(null);
  const [globalDragging, setGlobalDragging] = useState<boolean>(false);

  const [hasCamera, setHasCamera] = useState<boolean>(true);
  const [gazeInfo, setGazeInfo] = useState<GazeFrameInfo>(INITIAL_GAZE_INFO);
  const [coTrainStats, setCoTrainStats] = useState<CoTrainStats | null>(null);
  const [calibOpen, setCalibOpen] = useState<boolean>(false);

  const [telemetry, setTelemetry] = useState<RetinalTelemetry>(INITIAL_TELEMETRY);
  const [statusMessage, setStatusMessage] = useState<{ text: string; isError?: boolean } | null>(null);
  const [liveAnnouncement, setLiveAnnouncement] = useState<string>('');

  const opticalRef = useRef(optical);
  opticalRef.current = optical;
  const inputModeRef = useRef(inputMode);
  inputModeRef.current = inputMode;
  const lensModeRef = useRef(lensMode);
  lensModeRef.current = lensMode;

  const toastTimerRef = useRef<number | null>(null);
  const showBanner = useCallback((text: string, isError = false, durationMs = 3400) => {
    setStatusMessage({ text, isError });
    setLiveAnnouncement(text);
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      setStatusMessage(null);
    }, durationMs);
  }, []);

  // Recompute fitted canvas frame dimensions whenever container or image aspect changes
  const updateFittedFrame = useCallback(() => {
    const stage = stageRootRef.current;
    if (!stage) return;
    const style = getComputedStyle(stage);
    const padX = parseFloat(style.paddingLeft) + parseFloat(style.paddingRight);
    const padY = parseFloat(style.paddingTop) + parseFloat(style.paddingBottom);
    const availW = Math.max(200, stage.clientWidth - padX);
    const availH = Math.max(160, stage.clientHeight - padY);
    const imgAspect = imageDims.width / Math.max(1, imageDims.height);

    let w = availW;
    let h = w / imgAspect;
    if (h > availH) {
      h = availH;
      w = h * imgAspect;
    }

    setFrameSize({
      width: Math.max(160, Math.floor(w)),
      height: Math.max(120, Math.floor(h)),
    });
  }, [imageDims.height, imageDims.width]);

  useEffect(() => {
    updateFittedFrame();
    const stage = stageRootRef.current;
    if (!stage) return;
    const observer = new ResizeObserver(() => updateFittedFrame());
    observer.observe(stage);
    return () => observer.disconnect();
  }, [updateFittedFrame, zenMode]);

  const applyGazeToEngine = useCallback((normX: number, normY: number) => {
    const clampedX = Math.min(1, Math.max(0, normX));
    const clampedY = Math.min(1, Math.max(0, normY));
    lastGazeNormRef.current = { x: clampedX, y: clampedY };
    rendererRef.current?.setGaze(clampedX, clampedY, true);

    const frame = frameRef.current;
    if (frame) {
      reticleRef.current?.updatePosition(
        clampedX,
        clampedY,
        frame.clientWidth,
        frame.clientHeight,
        opticalRef.current.fovDegrees
      );
    }
  }, []);

  // Keep reticle synced when FOV, reticle mode, or frame dimensions change
  useEffect(() => {
    const frame = frameRef.current;
    if (!frame) return;
    reticleRef.current?.updatePosition(
      lastGazeNormRef.current.x,
      lastGazeNormRef.current.y,
      frame.clientWidth,
      frame.clientHeight,
      optical.fovDegrees
    );
  }, [frameSize, optical.fovDegrees, reticleMode]);

  const commitLoadedImage = useCallback(
    (loaded: LoadedSceneImage, sceneId: string | null) => {
      const renderer = rendererRef.current;
      if (!renderer) return;
      const dims = renderer.setImage(loaded.image);
      setImageDims(dims);
      setActiveSceneId(sceneId);
      setActiveLabel(loaded.label);
      setImportError(null);
      setImportOpen(false);
      // Center initial fovea on new scene cleanly
      lastGazeNormRef.current = { x: 0.5, y: 0.5 };
      renderer.setGaze(0.5, 0.5, true);
      setLiveAnnouncement(`Loaded scene ${loaded.label} (${dims.width} by ${dims.height})`);
    },
    []
  );

  // Initialize WebGL2 FoveationRenderer + initial scene + content-visibility/tab pause
  useEffect(() => {
    const canvas = canvasRef.current;
    const stage = stageRootRef.current;
    if (!canvas) return;

    let renderer: FoveationRenderer;
    try {
      renderer = new FoveationRenderer(
        canvas,
        DEFAULT_OPTICAL_PARAMS,
        DEFAULT_MEMORY_PARAMS,
        (t) => setTelemetry(t)
      );
      rendererRef.current = renderer;
      renderer.start();
    } catch (err) {
      setWebglError(err instanceof Error ? err.message : 'WebGL2 initialization failed.');
      return;
    }

    // Load default flagship optical scene immediately
    void loadImageFromUrl(DEMO_SCENES[0].url, DEMO_SCENES[0].name)
      .then((loaded) => commitLoadedImage(loaded, DEMO_SCENES[0].id))
      .catch((err) => {
        showBanner(err instanceof Error ? err.message : 'Failed to load default scene.', true);
      });

    const onVisibilityChange = () => {
      if (document.hidden) {
        renderer.pause();
      } else {
        renderer.resume();
      }
    };

    const onContentVisChange = (event: Event) => {
      const skipped = (event as Event & { skipped?: boolean }).skipped;
      if (skipped) {
        renderer.pause();
      } else if (!document.hidden) {
        renderer.resume();
      }
    };

    const onContextLost = (e: Event) => {
      e.preventDefault();
      renderer.pause();
      setWebglError('WebGL2 context was interrupted by the GPU driver. Reload to restore.');
    };

    document.addEventListener('visibilitychange', onVisibilityChange);
    stage?.addEventListener('contentvisibilityautostatechange', onContentVisChange);
    canvas.addEventListener('webglcontextlost', onContextLost);

    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange);
      stage?.removeEventListener('contentvisibilityautostatechange', onContentVisChange);
      canvas.removeEventListener('webglcontextlost', onContextLost);
      renderer.dispose();
      rendererRef.current = null;
    };
  }, [commitLoadedImage, showBanner]);

  // Detect camera hardware availability on mount
  useEffect(() => {
    void GazeTracker.hasCameraDevice().then((available) => setHasCamera(available));
    return () => {
      gazeTrackerRef.current?.dispose();
      gazeTrackerRef.current = null;
    };
  }, []);

  // Push parameter changes to WebGL2 renderer
  useEffect(() => {
    rendererRef.current?.setOpticalParams(optical);
  }, [optical]);

  useEffect(() => {
    rendererRef.current?.setMemoryParams(memory);
  }, [memory]);

  useEffect(() => {
    rendererRef.current?.setLensMode(lensMode);
  }, [lensMode]);

  useEffect(() => {
    rendererRef.current?.setSplitPosition(splitPos);
  }, [splitPos]);

  const handleSelectInputMode = useCallback(
    async (mode: InputMode) => {
      if (mode === 'pointer') {
        gazeTrackerRef.current?.stop();
        coTrainerRef.current.setPointerInside(false);
        setInputMode('pointer');
        setCalibOpen(false);
        setLiveAnnouncement('Switched to pointer fovea tracking');
        return;
      }

      if (!gazeTrackerRef.current) {
        gazeTrackerRef.current = new GazeTracker({
          onStatusChange: (info) => setGazeInfo(info),
          onGazeUpdate: ({ viewportX, viewportY, info }) => {
            setGazeInfo(info);
            const activeMode = inputModeRef.current;
            const frame = frameRef.current;
            if (!frame) return;
            const rect = frame.getBoundingClientRect();
            const pxX = viewportX * window.innerWidth;
            const pxY = viewportY * window.innerHeight;
            const normX = (pxX - rect.left) / Math.max(1, rect.width);
            const normY = (pxY - rect.top) / Math.max(1, rect.height);

            if (activeMode === 'gaze') {
              applyGazeToEngine(normX, normY);
            } else if (activeMode === 'co-train') {
              // Show live translucent cyan eye-gaze lock ring converging onto the amber pointer
              const echo = eyeEchoRef.current;
              if (echo) {
                const cx = Math.min(1, Math.max(0, normX));
                const cy = Math.min(1, Math.max(0, normY));
                echo.style.opacity = '1';
                echo.style.left = `${(cx * 100).toFixed(2)}%`;
                echo.style.top = `${(cy * 100).toFixed(2)}%`;
              }
            }
          },
        });
      }

      const wasRunning = inputModeRef.current === 'gaze' || inputModeRef.current === 'co-train';
      setInputMode(mode);
      if (mode === 'co-train') {
        setCoTrainStats(coTrainerRef.current.getStats());
      }

      if (!wasRunning) {
        const ok = await gazeTrackerRef.current.start();
        if (!ok) {
          const err = gazeTrackerRef.current.getStatus().errorMessage;
          setInputMode('pointer');
          showBanner(err || 'Could not access laptop camera. Staying in pointer mode.', true, 4800);
          return;
        }
      }

      if (mode === 'co-train') {
        setLiveAnnouncement('Pointer and gaze free-flow co-calibration active');
      } else if (!gazeTrackerRef.current.getStatus().calibrated) {
        showBanner(
          'Eye gaze active — use Pointer Train (T) to scan the scene or Calibrate for 3-pass precision.',
          false,
          4800
        );
      } else {
        setLiveAnnouncement('Switched to calibrated hands-free eye gaze');
      }
    },
    [applyGazeToEngine, showBanner]
  );

  // Free-flow Pointer + Gaze Co-Calibration sampling & incremental Ridge+RBF refit loop
  useEffect(() => {
    if (inputMode !== 'co-train' || calibOpen) {
      coTrainerRef.current.setPointerInside(false);
      return;
    }

    let rafId = 0;
    let lastUiSync = 0;

    const tick = (now: number) => {
      const sample = gazeTrackerRef.current?.getLatestSampleState() ?? null;
      const result = coTrainerRef.current.tick(
        sample,
        now,
        window.innerWidth || 1440,
        window.innerHeight || 900,
        opticalRef.current.fovDegrees
      );

      if (result.updatedModel) {
        gazeTrackerRef.current?.commitCalibrationModel(
          result.updatedModel,
          null,
          Math.max(1, gazeTrackerRef.current.getStatus().calibrationPasses)
        );
      }

      if (result.captured || result.updatedModel || now - lastUiSync >= 140) {
        lastUiSync = now;
        setCoTrainStats(result.stats);
      }

      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [inputMode, calibOpen]);

  const handleCalibrationComplete = useCallback(
    (
      model: GazeCalibrationModel,
      report: VerificationReport,
      history: CalibrationPassSummary[],
      allPoints: CalibrationPoint[]
    ) => {
      gazeTrackerRef.current?.commitCalibrationModel(model, report, history.length || 1);
      coTrainerRef.current.seedPoints(allPoints);
      setCoTrainStats(coTrainerRef.current.getStats());
      const passLabel = history.length > 1 ? `${history.length} passes` : '1 pass';
      showBanner(
        `Gaze calibrated (${passLabel}) — verified ±${Math.round(report.meanErrorPx)}px (${report.meanErrorDeg.toFixed(1)}°).`,
        false,
        4600
      );
    },
    [showBanner]
  );

  const handleStartPointerTrainFromDialog = useCallback(
    (accumulatedPoints: CalibrationPoint[]) => {
      if (accumulatedPoints.length > 0) {
        coTrainerRef.current.seedPoints(accumulatedPoints);
      }
      setCalibOpen(false);
      void handleSelectInputMode('co-train');
    },
    [handleSelectInputMode]
  );

  const handleResetCoTrain = useCallback(() => {
    coTrainerRef.current.reset();
    gazeTrackerRef.current?.clearCalibration();
    setCoTrainStats(coTrainerRef.current.getStats());
    showBanner('Cleared Pointer + Gaze training zones.', false, 2400);
  }, [showBanner]);

  const handleResetMemory = useCallback(() => {
    rendererRef.current?.clearMemory();
    showBanner('Point of view shifted — perceptual memory reset.', false, 2200);
  }, [showBanner]);

  const handleToggleMemory = useCallback((enabled: boolean) => {
    setMemory((prev) => ({ ...prev, enabled }));
    setLiveAnnouncement(enabled ? 'Perceptual scene memory enabled' : 'Perceptual scene memory disabled');
  }, []);

  const handleCycleReticle = useCallback(() => {
    setReticleMode((prev) => (prev === 'off' ? 'minimal' : prev === 'minimal' ? 'zones' : 'off'));
  }, []);

  const handleToggleGeometryMode = useCallback(
    (target: Exclude<ScreenGeometryMode, 'flat'>) => {
      setOptical((prev) => {
        const nextMode: ScreenGeometryMode = prev.geometryMode === target ? 'flat' : target;
        setLiveAnnouncement(
          nextMode === 'concave'
            ? 'Concave Dome wrap-around screen enabled'
            : nextMode === 'retinal-map'
              ? 'Retinal and V1 cortical projection map enabled'
              : 'Flat planar screen geometry restored'
        );
        return {
          ...prev,
          geometryMode: nextMode,
          retinalCurvature:
            nextMode !== 'flat' && prev.retinalCurvature < 0.15 ? 0.72 : prev.retinalCurvature,
        };
      });
    },
    []
  );

  const handleExportSnapshot = useCallback(() => {
    const renderer = rendererRef.current;
    if (!renderer) return;
    const dataUrl = renderer.exportSnapshotDataUrl('image/png');
    const a = document.createElement('a');
    a.href = dataUrl;
    a.download = `foveator-${activeLabel.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.png`;
    a.click();
    showBanner('Exported current foveated frame (PNG).', false, 2600);
  }, [activeLabel, showBanner]);

  const handleLoadScenePreset = useCallback(
    async (scene: ScenePreset) => {
      setImportBusy(true);
      setImportError(null);
      try {
        const loaded = await loadImageFromUrl(scene.url, scene.name);
        commitLoadedImage(loaded, scene.id);
      } catch (err) {
        setImportError(err instanceof Error ? err.message : 'Unable to load scene.');
      } finally {
        setImportBusy(false);
      }
    },
    [commitLoadedImage]
  );

  const handleLoadFile = useCallback(
    async (file: File) => {
      setImportBusy(true);
      setImportError(null);
      try {
        const loaded = await loadImageFromFile(file);
        commitLoadedImage(loaded, null);
        showBanner(`Loaded "${loaded.label}" into retinal field.`, false, 2600);
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Unable to decode uploaded image.';
        setImportError(msg);
        showBanner(msg, true, 4200);
      } finally {
        setImportBusy(false);
      }
    },
    [commitLoadedImage, showBanner]
  );

  const handleLoadUrl = useCallback(
    async (url: string) => {
      setImportBusy(true);
      setImportError(null);
      try {
        const loaded = await loadImageFromUrl(url);
        commitLoadedImage(loaded, null);
        showBanner(`Loaded remote scene "${loaded.label}".`, false, 2600);
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Unable to load image URL.';
        setImportError(msg);
        showBanner(msg, true, 4600);
      } finally {
        setImportBusy(false);
      }
    },
    [commitLoadedImage, showBanner]
  );

  // Global drag-and-drop & clipboard paste support
  useEffect(() => {
    let dragDepth = 0;

    const onDragEnter = (e: DragEvent) => {
      if (importOpen) return;
      e.preventDefault();
      dragDepth += 1;
      setGlobalDragging(true);
    };
    const onDragOver = (e: DragEvent) => {
      if (importOpen) return;
      e.preventDefault();
    };
    const onDragLeave = (e: DragEvent) => {
      if (importOpen) return;
      e.preventDefault();
      dragDepth = Math.max(0, dragDepth - 1);
      if (dragDepth === 0) setGlobalDragging(false);
    };
    const onDrop = (e: DragEvent) => {
      if (importOpen) return;
      e.preventDefault();
      dragDepth = 0;
      setGlobalDragging(false);

      const file = e.dataTransfer?.files?.[0];
      if (file) {
        void handleLoadFile(file);
        return;
      }
      const droppedUrl =
        e.dataTransfer?.getData('text/uri-list') || e.dataTransfer?.getData('text/plain');
      if (droppedUrl && /^https?:\/\//i.test(droppedUrl.trim())) {
        void handleLoadUrl(droppedUrl.trim());
      }
    };

    const onPaste = (e: ClipboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) return;

      const items = e.clipboardData?.items;
      if (!items) return;
      for (const item of items) {
        if (item.type.startsWith('image/')) {
          const file = item.getAsFile();
          if (file) {
            e.preventDefault();
            void handleLoadFile(file);
            return;
          }
        }
      }
      const text = e.clipboardData?.getData('text/plain')?.trim();
      if (text && /^https?:\/\/\S+/i.test(text)) {
        e.preventDefault();
        void handleLoadUrl(text);
      }
    };

    window.addEventListener('dragenter', onDragEnter);
    window.addEventListener('dragover', onDragOver);
    window.addEventListener('dragleave', onDragLeave);
    window.addEventListener('drop', onDrop);
    window.addEventListener('paste', onPaste);

    return () => {
      window.removeEventListener('dragenter', onDragEnter);
      window.removeEventListener('dragover', onDragOver);
      window.removeEventListener('dragleave', onDragLeave);
      window.removeEventListener('drop', onDrop);
      window.removeEventListener('paste', onPaste);
    };
  }, [handleLoadFile, handleLoadUrl, importOpen]);

  // Keyboard shortcuts (including hold Space to peek raw original)
  useEffect(() => {
    let spacePeeking = false;

    const isEditable = (el: EventTarget | null): boolean => {
      if (!(el instanceof HTMLElement)) return false;
      const tag = el.tagName;
      return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable;
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (importOpen || calibOpen || isEditable(e.target)) return;

      if (e.code === 'Space' && !e.repeat) {
        e.preventDefault();
        spacePeeking = true;
        rendererRef.current?.setLensMode('original');
        return;
      }

      if (e.metaKey || e.ctrlKey || e.altKey) return;

      const key = e.key.toLowerCase();
      if (key === 'm') {
        setMemory((prev) => ({ ...prev, enabled: !prev.enabled }));
      } else if (key === 'r') {
        handleResetMemory();
      } else if (key === 'h') {
        setZenMode((prev) => !prev);
      } else if (key === 'g') {
        void handleSelectInputMode(inputModeRef.current === 'pointer' ? 'gaze' : 'pointer');
      } else if (key === 't') {
        void handleSelectInputMode(inputModeRef.current === 'co-train' ? 'gaze' : 'co-train');
      } else if (key === 'c') {
        handleToggleGeometryMode('concave');
      } else if (key === 'v') {
        handleToggleGeometryMode('retinal-map');
      } else if (key === '1') {
        setLensMode('retina');
      } else if (key === '2') {
        setLensMode('memory-map');
      } else if (key === '3') {
        setLensMode('split');
      } else if (key === '4') {
        setLensMode('original');
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'Space' && spacePeeking) {
        spacePeeking = false;
        rendererRef.current?.setLensMode(lensModeRef.current);
      }
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
    };
  }, [calibOpen, handleResetMemory, handleSelectInputMode, handleToggleGeometryMode, importOpen]);

  // Canvas pointer & touch movement (drives fovea in Pointer and Pointer+Gaze Co-Train modes)
  const handleStagePointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (inputMode === 'gaze') return;
    const frame = frameRef.current;
    if (!frame) return;
    const rect = frame.getBoundingClientRect();
    const nx = (e.clientX - rect.left) / Math.max(1, rect.width);
    const ny = (e.clientY - rect.top) / Math.max(1, rect.height);
    applyGazeToEngine(nx, ny);

    if (inputMode === 'co-train') {
      const vw = Math.max(1, window.innerWidth);
      const vh = Math.max(1, window.innerHeight);
      coTrainerRef.current.updatePointer(e.clientX / vw, e.clientY / vh, performance.now());
    }
  };

  const handleStagePointerLeave = () => {
    if (inputMode === 'co-train') {
      coTrainerRef.current.setPointerInside(false);
    }
  };

  // Draggable Split Curtain pointer handlers
  const handleSplitPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const handleSplitPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
    e.stopPropagation();
    const frame = frameRef.current;
    if (!frame) return;
    const rect = frame.getBoundingClientRect();
    const pos = (e.clientX - rect.left) / Math.max(1, rect.width);
    setSplitPos(Math.min(0.95, Math.max(0.05, pos)));
  };

  return (
    <div className={`app-shell ${zenMode ? 'app-shell--zen' : ''}`}>
      <TopInstrumentBar
        scenes={DEMO_SCENES}
        activeSceneId={activeSceneId}
        activeLabel={activeLabel}
        telemetry={telemetry}
        memoryEnabled={memory.enabled}
        onSelectScene={(scene) => void handleLoadScenePreset(scene)}
        onOpenImport={() => {
          setImportError(null);
          setImportOpen(true);
        }}
        onToggleZen={() => setZenMode(true)}
      />

      {zenMode && (
        <button
          type="button"
          className="zen-restore-btn mono"
          onClick={() => setZenMode(false)}
          aria-label="Show HUD (H)"
        >
          SHOW HUD · H
        </button>
      )}

      <main
        id="foveator-stage"
        ref={stageRootRef}
        className="stage-root"
        aria-label="Interactive foveated visual field"
      >
        {webglError ? (
          <div style={{ maxWidth: 420, textAlign: 'center', padding: 24 }}>
            <h1 style={{ fontSize: '1.1rem', marginBottom: 8 }}>WebGL2 Renderer Unavailable</h1>
            <p style={{ color: 'var(--text-secondary)', fontSize: '0.88rem' }}>{webglError}</p>
          </div>
        ) : (
          <div
            ref={frameRef}
            className={`stage-frame ${
              optical.geometryMode !== 'flat' && lensMode !== 'original' ? 'stage-frame--curved' : ''
            }`}
            style={{ width: frameSize.width, height: frameSize.height }}
            onPointerMove={handleStagePointerMove}
            onPointerDown={handleStagePointerMove}
            onPointerLeave={handleStagePointerLeave}
          >
            <canvas
              ref={canvasRef}
              className={`retina-canvas ${inputMode === 'gaze' ? 'retina-canvas--gaze' : ''}`}
              aria-label={`Foveated retinal view of ${activeLabel}`}
            />

            <RetinalReticle ref={reticleRef} mode={lensMode === 'original' ? 'off' : reticleMode} />

            {inputMode === 'co-train' && (
              <>
                <div className="cotrain-stage-pill mono">
                  <span
                    className={`status-dot ${
                      coTrainStats?.isCapturing ? 'status-dot--live' : 'status-dot--warn'
                    }`}
                    aria-hidden="true"
                  />
                  <span>
                    POINTER + GAZE CO-CALIBRATION · {coTrainStats?.populatedBins ?? 0}/
                    {coTrainStats?.totalBins ?? 24} ZONES
                    {coTrainStats?.cvErrorPx != null ? ` · ±${coTrainStats.cvErrorPx}PX` : ''}
                  </span>
                </div>
                <div
                  ref={eyeEchoRef}
                  className="cotrain-eye-echo"
                  aria-hidden="true"
                >
                  <span className="cotrain-eye-echo__core" />
                </div>
              </>
            )}

            {lensMode === 'split' && (
              <>
                <div className="split-labels mono">
                  <span className="split-tag">Raw Uncompressed</span>
                  <span
                    className="split-tag split-tag--accent"
                    style={{
                      position: 'absolute',
                      left: `min(calc(${splitPos * 100}% + 12px), calc(100% - 210px))`,
                    }}
                  >
                    Human Retina · {telemetry.bandwidthSavedPct.toFixed(0)}% Saved
                  </span>
                </div>
                <div
                  className="split-handle"
                  style={{ left: `${splitPos * 100}%` }}
                  role="slider"
                  tabIndex={0}
                  aria-label="Split comparison divider"
                  aria-valuemin={5}
                  aria-valuemax={95}
                  aria-valuenow={Math.round(splitPos * 100)}
                  onPointerDown={handleSplitPointerDown}
                  onPointerMove={handleSplitPointerMove}
                  onKeyDown={(e) => {
                    if (e.key === 'ArrowLeft') setSplitPos((p) => Math.max(0.05, p - 0.03));
                    if (e.key === 'ArrowRight') setSplitPos((p) => Math.min(0.95, p + 0.03));
                  }}
                >
                  <div className="split-handle__knob">
                    <SplitArrowsIcon size={13} />
                  </div>
                </div>
              </>
            )}
          </div>
        )}
      </main>

      <FloatingDock
        inputMode={inputMode}
        hasCamera={hasCamera}
        gazeInfo={gazeInfo}
        memoryEnabled={memory.enabled}
        memoryCoveragePct={telemetry.memoryCoveragePct}
        lensMode={lensMode}
        reticleMode={reticleMode}
        geometryMode={optical.geometryMode}
        labOpen={labOpen}
        onSelectInputMode={(mode) => void handleSelectInputMode(mode)}
        onOpenCalibration={() => setCalibOpen(true)}
        onToggleMemory={handleToggleMemory}
        onResetMemory={handleResetMemory}
        onSelectLens={setLensMode}
        onCycleReticle={handleCycleReticle}
        onToggleGeometryMode={handleToggleGeometryMode}
        onToggleLab={() => setLabOpen((prev) => !prev)}
      />

      <OpticalLabDrawer
        open={labOpen && !zenMode}
        optical={optical}
        memory={memory}
        telemetry={telemetry}
        onClose={() => setLabOpen(false)}
        onUpdateOptical={setOptical}
        onUpdateMemory={setMemory}
        onResetMemory={handleResetMemory}
        onExportSnapshot={handleExportSnapshot}
      />

      <GazeMonitorPip
        visible={(inputMode === 'gaze' || inputMode === 'co-train') && !zenMode && !calibOpen}
        coTraining={inputMode === 'co-train'}
        coTrainStats={coTrainStats}
        sourceVideo={gazeTrackerRef.current?.getVideoElement() ?? null}
        info={gazeInfo}
        onToggleCoTrain={() =>
          void handleSelectInputMode(inputMode === 'co-train' ? 'gaze' : 'co-train')
        }
        onResetCoTrain={handleResetCoTrain}
        onCalibrate={() => setCalibOpen(true)}
        onStop={() => void handleSelectInputMode('pointer')}
      />

      <ImageImportDialog
        open={importOpen}
        scenes={DEMO_SCENES}
        busy={importBusy}
        error={importError}
        onClose={() => setImportOpen(false)}
        onSelectFile={handleLoadFile}
        onSubmitUrl={handleLoadUrl}
        onSelectScene={handleLoadScenePreset}
      />

      <CalibrationDialog
        open={calibOpen}
        fovDegrees={optical.fovDegrees}
        cameraResolution={gazeInfo.cameraResolution}
        seedPoints={coTrainerRef.current.getTrainingPoints()}
        getLatestSampleState={() => gazeTrackerRef.current?.getLatestSampleState() ?? null}
        onComplete={handleCalibrationComplete}
        onStartPointerTrain={handleStartPointerTrainFromDialog}
        onClose={() => setCalibOpen(false)}
      />

      {globalDragging && (
        <div className="global-drop-overlay" aria-hidden="true">
          <UploadIcon size={32} />
          <span className="global-drop-overlay__title">Drop Image or Link to Foveate</span>
          <span className="global-drop-overlay__sub">
            Reconstructs a fresh biological retinal field &amp; resets scene memory
          </span>
        </div>
      )}

      {statusMessage && (
        <div
          className={`status-banner ${statusMessage.isError ? 'status-banner--error' : ''}`}
          role={statusMessage.isError ? 'alert' : 'status'}
        >
          <span
            className={`status-dot ${statusMessage.isError ? 'status-dot--warn' : 'status-dot--live'}`}
            aria-hidden="true"
          />
          <span>{statusMessage.text}</span>
        </div>
      )}

      {/* Persistent assistive live region outside toolbar */}
      <p role="status" className="sr-only">
        {liveAnnouncement}
      </p>
    </div>
  );
}
