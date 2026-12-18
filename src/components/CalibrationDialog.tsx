import { useCallback, useEffect, useRef, useState } from 'react';
import type { LiveGazeSampleState } from '../gaze/GazeTracker';
import {
  evaluateCalibrationModel,
  fitGazeRidgeModel,
  getVerificationTargets,
  predictGazeWithModel,
  ROUND_1_ANCHOR_TARGETS,
  selectAdaptiveRefinementTargets,
  type CalibrationPoint,
  type GazeCalibrationModel,
  type VerificationReport,
} from '../gaze/RidgeRegression';
import type { CalibrationPassSummary } from '../types/foveator';
import { closeDialogSmoothly } from '../utils/polyfills';

const MAX_PASSES = 3;
const SAMPLES_PER_CALIB_TARGET = 16;
const SAMPLES_PER_VERIFY_TARGET = 12;
const SETTLE_DELAY_MS = 140;

type CalibrationPhase = 'collect' | 'verify' | 'review';

interface BestModelState {
  model: GazeCalibrationModel;
  report: VerificationReport;
  pass: number;
}

interface CalibrationDialogProps {
  open: boolean;
  fovDegrees: number;
  cameraResolution: string | null;
  seedPoints?: CalibrationPoint[];
  getLatestSampleState: () => LiveGazeSampleState | null;
  onComplete: (
    model: GazeCalibrationModel,
    report: VerificationReport,
    history: CalibrationPassSummary[],
    allPoints: CalibrationPoint[]
  ) => void;
  onStartPointerTrain: (accumulatedPoints: CalibrationPoint[]) => void;
  onClose: () => void;
}

export function CalibrationDialog({
  open,
  fovDegrees,
  cameraResolution,
  seedPoints,
  getLatestSampleState,
  onComplete,
  onStartPointerTrain,
  onClose,
}: CalibrationDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const targetBtnRef = useRef<HTMLButtonElement>(null);
  const liveDotRef = useRef<HTMLDivElement>(null);

  const [passNum, setPassNum] = useState(1);
  const [phase, setPhase] = useState<CalibrationPhase>('collect');
  const [targets, setTargets] = useState<Array<{ x: number; y: number }>>(ROUND_1_ANCHOR_TARGETS);
  const [stepIdx, setStepIdx] = useState(0);
  const [capturing, setCapturing] = useState(false);
  const [captureProgress, setCaptureProgress] = useState(0);
  const [hint, setHint] = useState(
    'Fixate on the amber reticle, keep your head natural, and click it (or press Space).'
  );

  const [passHistory, setPassHistory] = useState<CalibrationPassSummary[]>([]);
  const [latestReport, setLatestReport] = useState<VerificationReport | null>(null);
  const [nextAdaptiveTargets, setNextAdaptiveTargets] = useState<Array<{ x: number; y: number }>>(
    []
  );
  const [lastMeasuredShot, setLastMeasuredShot] = useState<{
    tx: number;
    ty: number;
    px: number;
    py: number;
    errPx: number;
  } | null>(null);

  // Mutable working buffers across the 3 closed-loop passes
  const allTrainSamplesRef = useRef<CalibrationPoint[]>([]);
  const sampledCoordsRef = useRef<Array<{ x: number; y: number }>>([]);
  const verifySamplesRef = useRef<CalibrationPoint[]>([]);
  const activeModelRef = useRef<GazeCalibrationModel | null>(null);
  const bestModelRef = useRef<BestModelState | null>(null);
  const sampleTimerRef = useRef<number | null>(null);
  const settleTimerRef = useRef<number | null>(null);

  const clearTimers = useCallback(() => {
    if (sampleTimerRef.current !== null) {
      window.clearInterval(sampleTimerRef.current);
      sampleTimerRef.current = null;
    }
    if (settleTimerRef.current !== null) {
      window.clearTimeout(settleTimerRef.current);
      settleTimerRef.current = null;
    }
  }, []);

  const resetSession = useCallback(
    (useSeeds = false) => {
      clearTimers();
      verifySamplesRef.current = [];
      bestModelRef.current = null;
      setPassNum(1);
      setStepIdx(0);
      setCapturing(false);
      setCaptureProgress(0);
      setPassHistory([]);
      setLatestReport(null);
      setNextAdaptiveTargets([]);
      setLastMeasuredShot(null);

      if (useSeeds && seedPoints && seedPoints.length >= 15) {
        const seededModel = fitGazeRidgeModel(seedPoints);
        if (seededModel && seededModel.targetCount >= 5) {
          allTrainSamplesRef.current = [...seedPoints];
          sampledCoordsRef.current = seedPoints.map((p) => ({ x: p.targetX, y: p.targetY }));
          activeModelRef.current = seededModel;
          setPhase('verify');
          setTargets(getVerificationTargets(1));
          setHint(
            `Testing your Pointer+Gaze calibration (${seededModel.targetCount} zones): look at each cyan dot & click (or Space) to measure error.`
          );
          return;
        }
      }

      allTrainSamplesRef.current = [];
      sampledCoordsRef.current = [];
      activeModelRef.current = null;
      setPhase('collect');
      setTargets(ROUND_1_ANCHOR_TARGETS);
      setHint('Fixate on the amber reticle, keep your head natural, and click it (or press Space).');
    },
    [clearTimers, seedPoints]
  );

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (open && !dialog.open) {
      resetSession(true);
      dialog.showModal();
      requestAnimationFrame(() => targetBtnRef.current?.focus());
    } else if (!open && dialog.open) {
      clearTimers();
      void closeDialogSmoothly(dialog);
    }
  }, [open, resetSession, clearTimers]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    const handleNativeClose = () => {
      clearTimers();
      dialog.returnValue = '';
      onClose();
    };
    const handleCancel = (e: Event) => {
      e.preventDefault();
      clearTimers();
      void closeDialogSmoothly(dialog);
    };
    dialog.addEventListener('close', handleNativeClose);
    dialog.addEventListener('cancel', handleCancel);
    return () => {
      dialog.removeEventListener('close', handleNativeClose);
      dialog.removeEventListener('cancel', handleCancel);
    };
  }, [onClose, clearTimers]);

  // Live real-time calibrated gaze preview reticle during Review phase (0 React re-renders)
  useEffect(() => {
    if (!open || phase !== 'review') return;
    let raf = 0;
    let smoothX = 0.5;
    let smoothY = 0.5;

    const tick = () => {
      const model = bestModelRef.current?.model ?? activeModelRef.current;
      const sample = getLatestSampleState();
      const dot = liveDotRef.current;
      if (model && sample && !sample.blinking && dot) {
        const pred = predictGazeWithModel(model, sample.features);
        smoothX = smoothX * 0.72 + pred.x * 0.28;
        smoothY = smoothY * 0.72 + pred.y * 0.28;
        dot.style.opacity = '1';
        dot.style.left = `${(smoothX * 100).toFixed(2)}%`;
        dot.style.top = `${(smoothY * 100).toFixed(2)}%`;
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [open, phase, getLatestSampleState]);

  const finishCollectPass = useCallback(
    (currentPass: number) => {
      const fitted = fitGazeRidgeModel(allTrainSamplesRef.current);
      if (!fitted) {
        setHint('Insufficient distinct gaze samples — please retry in even lighting.');
        return;
      }
      activeModelRef.current = fitted;
      verifySamplesRef.current = [];
      const verifyGrid = getVerificationTargets(currentPass);
      setPhase('verify');
      setTargets(verifyGrid);
      setStepIdx(0);
      setLastMeasuredShot(null);
      setHint(
        `Verification Test ${currentPass}/${MAX_PASSES}: look at each cyan dot & click (or Space) to measure tracking error.`
      );
    },
    []
  );

  const finishVerifyPass = useCallback(
    (currentPass: number) => {
      const candidateModel = activeModelRef.current;
      if (!candidateModel) return;

      const vw = window.innerWidth || 1440;
      const vh = window.innerHeight || 900;

      // Measure 100% honest out-of-sample generalization error BEFORE adding test points to training
      const report = evaluateCalibrationModel(
        candidateModel,
        verifySamplesRef.current,
        vw,
        vh,
        fovDegrees
      );

      // Fold clean verified points into the cumulative dataset so zero user effort is wasted
      allTrainSamplesRef.current = [
        ...allTrainSamplesRef.current,
        ...verifySamplesRef.current,
      ];
      for (const m of report.targets) {
        sampledCoordsRef.current.push({ x: m.targetX, y: m.targetY });
      }

      // Refit an upgraded post-verification model incorporating the newly verified points
      const upgradedModel = fitGazeRidgeModel(allTrainSamplesRef.current);
      const modelToConsider =
        upgradedModel && upgradedModel.cvRmseNorm <= candidateModel.cvRmseNorm * 1.03
          ? upgradedModel
          : candidateModel;
      activeModelRef.current = modelToConsider;

      // Track strictly best verified model across all passes so accuracy never regresses
      if (!bestModelRef.current || report.meanErrorPx <= bestModelRef.current.report.meanErrorPx) {
        bestModelRef.current = {
          model: modelToConsider,
          report,
          pass: currentPass,
        };
      }

      const summary: CalibrationPassSummary = {
        pass: currentPass,
        meanErrorPx: Math.round(report.meanErrorPx),
        rmsePx: Math.round(report.rmsePx),
        meanErrorDeg: Number(report.meanErrorDeg.toFixed(2)),
        maxErrorPx: Math.round(report.maxErrorPx),
        trainingTargets: candidateModel.targetCount,
        rbfActive: Boolean(candidateModel.rbf),
      };

      setPassHistory((prev) => [...prev, summary]);
      setLatestReport(report);

      if (currentPass < MAX_PASSES) {
        const adaptive = selectAdaptiveRefinementTargets(
          report.targets,
          sampledCoordsRef.current,
          6
        );
        setNextAdaptiveTargets(adaptive);
      } else {
        setNextAdaptiveTargets([]);
      }

      setPhase('review');
    },
    [fovDegrees]
  );

  const startNextRefinementPass = useCallback(() => {
    if (passNum >= MAX_PASSES) return;
    const nextPass = passNum + 1;
    const adaptive =
      nextAdaptiveTargets.length > 0
        ? nextAdaptiveTargets
        : selectAdaptiveRefinementTargets(
            latestReport?.targets ?? [],
            sampledCoordsRef.current,
            6
          );
    setPassNum(nextPass);
    setPhase('collect');
    setTargets(adaptive);
    setStepIdx(0);
    setCapturing(false);
    setCaptureProgress(0);
    setLastMeasuredShot(null);
    setHint(
      `Refinement Pass ${nextPass}/${MAX_PASSES}: collecting ${adaptive.length} adaptive points in highest-error regions.`
    );
  }, [passNum, nextAdaptiveTargets, latestReport]);

  const acceptAndApply = useCallback(() => {
    const best = bestModelRef.current;
    if (!best) return;
    onComplete(best.model, best.report, passHistory, [...allTrainSamplesRef.current]);
    void closeDialogSmoothly(dialogRef.current);
  }, [onComplete, passHistory]);

  const switchToFreeFlowPointerTrain = useCallback(() => {
    if (bestModelRef.current) {
      onComplete(
        bestModelRef.current.model,
        bestModelRef.current.report,
        passHistory,
        [...allTrainSamplesRef.current]
      );
    }
    onStartPointerTrain([...allTrainSamplesRef.current]);
    void closeDialogSmoothly(dialogRef.current);
  }, [onComplete, onStartPointerTrain, passHistory]);

  const captureCurrentTarget = useCallback(() => {
    if (capturing || phase === 'review') return;
    const target = targets[stepIdx];
    if (!target) return;

    const initial = getLatestSampleState();
    if (!initial) {
      setHint('Face not locked yet — center your face in front of the MacBook camera and retry.');
      return;
    }

    const needed = phase === 'collect' ? SAMPLES_PER_CALIB_TARGET : SAMPLES_PER_VERIFY_TARGET;
    const targetId = `p${passNum}_${phase}_${stepIdx}`;
    const clusterBuffer: CalibrationPoint[] = [];

    setCapturing(true);
    setCaptureProgress(0);
    setHint(phase === 'collect' ? 'Hold steady… sampling iris vectors' : 'Hold steady… measuring error');

    // Brief settle period so late eye saccade motion is never recorded
    settleTimerRef.current = window.setTimeout(() => {
      let ticks = 0;
      sampleTimerRef.current = window.setInterval(() => {
        ticks += 1;
        const state = getLatestSampleState();
        if (state && !state.blinking && state.openness > 0.4) {
          clusterBuffer.push({
            features: { ...state.features },
            targetX: target.x,
            targetY: target.y,
            targetId,
          });
          setCaptureProgress(Math.min(1, clusterBuffer.length / needed));
        }

        // Complete once enough clean non-blink frames gathered (or timeout failsafe ~2.2s)
        if (clusterBuffer.length >= needed || ticks > 70) {
          clearTimers();
          setCapturing(false);
          setCaptureProgress(0);

          if (clusterBuffer.length < 4) {
            setHint('Too many blinks detected — keep eyes open on the target and click again.');
            return;
          }

          if (phase === 'collect') {
            allTrainSamplesRef.current.push(...clusterBuffer);
            sampledCoordsRef.current.push({ x: target.x, y: target.y });
          } else {
            verifySamplesRef.current.push(...clusterBuffer);
            if (activeModelRef.current) {
              const shotReport = evaluateCalibrationModel(
                activeModelRef.current,
                clusterBuffer,
                window.innerWidth || 1440,
                window.innerHeight || 900,
                fovDegrees
              );
              const m = shotReport.targets[0];
              if (m) {
                setLastMeasuredShot({
                  tx: m.targetX,
                  ty: m.targetY,
                  px: m.predictedX,
                  py: m.predictedY,
                  errPx: Math.round(m.errorPx),
                });
              }
            }
          }

          if (stepIdx + 1 >= targets.length) {
            if (phase === 'collect') {
              finishCollectPass(passNum);
            } else {
              finishVerifyPass(passNum);
            }
          } else {
            setStepIdx((prev) => prev + 1);
            setHint(
              phase === 'collect'
                ? 'Look at the next amber reticle and click it (or press Space).'
                : 'Look at the next cyan test reticle and click it (or press Space).'
            );
          }
        }
      }, 32);
    }, SETTLE_DELAY_MS);
  }, [
    capturing,
    phase,
    targets,
    stepIdx,
    getLatestSampleState,
    passNum,
    clearTimers,
    fovDegrees,
    finishCollectPass,
    finishVerifyPass,
  ]);

  useEffect(() => {
    if (!open || phase === 'review') return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code === 'Space' || e.key === 'Enter') {
        e.preventDefault();
        captureCurrentTarget();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, phase, captureCurrentTarget]);

  const currentTarget = targets[stepIdx] ?? targets[0];
  const isVerify = phase === 'verify';
  const latestPass = passHistory[passHistory.length - 1] ?? null;
  const firstPass = passHistory[0] ?? null;
  const improvementPct =
    firstPass && latestPass && passHistory.length > 1 && firstPass.meanErrorPx > 0
      ? Math.round(((firstPass.meanErrorPx - latestPass.meanErrorPx) / firstPass.meanErrorPx) * 100)
      : null;

  const canRefineMore = passNum < MAX_PASSES;
  const recommendRefine =
    canRefineMore && (latestReport ? latestReport.meanErrorDeg > 1.25 : true);

  return (
    <dialog
      ref={dialogRef}
      className="opt-dialog opt-dialog--fullscreen"
      aria-labelledby="calib-title"
    >
      <div className="calib-stage">
        {phase !== 'review' && (
          <>
            <div className="calib-hud">
              <div className="calib-hud__eyebrow mono">
                <span className={`calib-phase-pill ${isVerify ? 'calib-phase-pill--verify' : ''}`}>
                  PASS {passNum}/{MAX_PASSES} · {isVerify ? 'VERIFYING ERROR' : passNum === 1 ? 'ANCHOR GRID' : 'ADAPTIVE REFINE'}
                </span>
                {cameraResolution && <span className="calib-cam-spec">{cameraResolution}</span>}
              </div>
              <h1 id="calib-title" className="mono">
                {isVerify ? 'Testing Gaze Accuracy' : 'Optical Gaze Calibration'} · {stepIdx + 1}/
                {targets.length}
              </h1>
              <p>{hint}</p>
              <div className="calib-progress-dots" aria-hidden="true">
                {targets.map((_, i) => (
                  <span
                    key={i}
                    className={`calib-dot ${
                      i < stepIdx
                        ? 'calib-dot--done'
                        : i === stepIdx
                          ? isVerify
                            ? 'calib-dot--verify'
                            : 'calib-dot--active'
                          : ''
                    }`}
                  />
                ))}
              </div>
              <div style={{ display: 'flex', gap: 6, marginTop: 6 }}>
                <button
                  type="button"
                  className="mini-btn"
                  onClick={switchToFreeFlowPointerTrain}
                >
                  Free-Flow Pointer Scan
                </button>
                {isVerify && passNum === 1 && (
                  <button
                    type="button"
                    className="mini-btn"
                    onClick={() => resetSession(false)}
                  >
                    Fresh 9-Dot Grid
                  </button>
                )}
                <button
                  type="button"
                  className="mini-btn"
                  onClick={() => void closeDialogSmoothly(dialogRef.current)}
                >
                  Cancel (Esc)
                </button>
              </div>
            </div>

            {/* Instant feedback vector from previous verification dot */}
            {isVerify && lastMeasuredShot && (
              <svg className="calib-vector-overlay" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
                <line
                  x1={lastMeasuredShot.px * 100}
                  y1={lastMeasuredShot.py * 100}
                  x2={lastMeasuredShot.tx * 100}
                  y2={lastMeasuredShot.ty * 100}
                  stroke="rgba(56, 189, 248, 0.72)"
                  strokeWidth="0.22"
                  strokeDasharray="0.5 0.4"
                />
                <circle
                  cx={lastMeasuredShot.px * 100}
                  cy={lastMeasuredShot.py * 100}
                  r="0.55"
                  fill="#F0A83C"
                />
              </svg>
            )}

            <button
              ref={targetBtnRef}
              type="button"
              className={`calib-target ${isVerify ? 'calib-target--verify' : ''}`}
              style={{
                left: `${currentTarget.x * 100}%`,
                top: `${currentTarget.y * 100}%`,
              }}
              aria-label={`${isVerify ? 'Verification' : 'Calibration'} target ${stepIdx + 1} of ${targets.length}`}
              onClick={captureCurrentTarget}
              autoFocus
            >
              {capturing && (
                <svg className="calib-progress-svg" viewBox="0 0 64 64" aria-hidden="true">
                  <circle
                    cx="32"
                    cy="32"
                    r="28"
                    fill="none"
                    stroke={isVerify ? '#38BDF8' : '#F7BE63'}
                    strokeWidth="2.5"
                    strokeDasharray={175.9}
                    strokeDashoffset={175.9 * (1 - captureProgress)}
                    strokeLinecap="round"
                    transform="rotate(-90 32 32)"
                  />
                </svg>
              )}
              <span className="calib-target__core" aria-hidden="true" />
            </button>
          </>
        )}

        {phase === 'review' && latestReport && (
          <>
            {/* Live real-time calibrated gaze preview indicator across the fullscreen stage */}
            <div ref={liveDotRef} className="calib-live-gaze" aria-hidden="true">
              <span className="calib-live-gaze__dot" />
            </div>

            <div className="calib-report-wrap">
              <div className="calib-report">
                <div className="calib-report__head">
                  <div>
                    <span className="calib-phase-pill calib-phase-pill--verify mono">
                      PASS {passNum} OF {MAX_PASSES} VERIFIED
                    </span>
                    <h1 id="calib-title" className="calib-report__title">
                      {latestReport.grade}
                    </h1>
                  </div>
                  <div className="calib-report__hero mono">
                    <span className="calib-report__hero-val">
                      ±{Math.round(latestReport.meanErrorPx)} px
                    </span>
                    <span className="calib-report__hero-sub">
                      {latestReport.meanErrorDeg.toFixed(1)}° visual error
                      {improvementPct !== null && improvementPct > 0 && (
                        <strong style={{ color: 'var(--status-lock)', marginLeft: 8 }}>
                          −{improvementPct}% vs Pass 1
                        </strong>
                      )}
                    </span>
                  </div>
                </div>

                {/* Visual Spatial Error Map */}
                <div className="calib-map-panel">
                  <div className="calib-map-panel__label mono">
                    <span>HELD-OUT ERROR VECTORS (CYAN = TARGET · AMBER = PREDICTED)</span>
                    <span>MOVE EYES NOW TO TEST LIVE DOT</span>
                  </div>
                  <svg className="calib-map-svg" viewBox="0 0 320 180" aria-label="Spatial gaze error map">
                    <rect x="1" y="1" width="318" height="178" rx="6" fill="#07090D" stroke="rgba(255,255,255,0.14)" />
                    {/* Subtle thirds grid */}
                    <line x1="106.7" y1="0" x2="106.7" y2="180" stroke="rgba(255,255,255,0.05)" />
                    <line x1="213.3" y1="0" x2="213.3" y2="180" stroke="rgba(255,255,255,0.05)" />
                    <line x1="0" y1="60" x2="320" y2="60" stroke="rgba(255,255,255,0.05)" />
                    <line x1="0" y1="120" x2="320" y2="120" stroke="rgba(255,255,255,0.05)" />

                    {/* Next adaptive refinement targets preview */}
                    {nextAdaptiveTargets.map((pt, i) => (
                      <circle
                        key={`next-${i}`}
                        cx={pt.x * 320}
                        cy={pt.y * 180}
                        r="6"
                        fill="none"
                        stroke="rgba(240, 168, 60, 0.35)"
                        strokeDasharray="2 2"
                      />
                    ))}

                    {/* Verified target error vectors */}
                    {latestReport.targets.map((m, i) => (
                      <g key={`err-${i}`}>
                        <line
                          x1={m.targetX * 320}
                          y1={m.targetY * 180}
                          x2={m.predictedX * 320}
                          y2={m.predictedY * 180}
                          stroke="rgba(240, 168, 60, 0.85)"
                          strokeWidth="1.5"
                        />
                        <circle cx={m.targetX * 320} cy={m.targetY * 180} r="3.5" fill="#38BDF8" />
                        <circle cx={m.predictedX * 320} cy={m.predictedY * 180} r="2.8" fill="#F0A83C" />
                      </g>
                    ))}
                  </svg>
                </div>

                {/* Multi-Pass Accuracy Ledger */}
                <div className="calib-ledger mono">
                  {passHistory.map((row) => (
                    <div key={row.pass} className="calib-ledger__row">
                      <span>
                        Pass {row.pass} · {row.trainingTargets} targets
                        {row.rbfActive ? ' · Poly+RBF' : ' · Ridge'}
                      </span>
                      <span>
                        Mean <strong>±{row.meanErrorPx} px</strong> ({row.meanErrorDeg.toFixed(1)}°)
                        · Max {row.maxErrorPx} px
                      </span>
                    </div>
                  ))}
                </div>

                {/* Action Bar */}
                <div className="calib-report__actions">
                  <div style={{ display: 'flex', gap: 8 }}>
                    <button type="button" className="mini-btn" onClick={() => resetSession(false)}>
                      Restart
                    </button>
                    <button
                      type="button"
                      className="mini-btn"
                      onClick={switchToFreeFlowPointerTrain}
                      title="Continue calibrating by freely scanning the scene with your pointer"
                    >
                      Scan w/ Pointer
                    </button>
                    <button
                      type="button"
                      className="mini-btn"
                      onClick={() => void closeDialogSmoothly(dialogRef.current)}
                    >
                      Cancel
                    </button>
                  </div>

                  <div style={{ display: 'flex', gap: 8 }}>
                    {canRefineMore && (
                      <button
                        type="button"
                        className={`dock-btn ${recommendRefine ? 'dock-btn--accent' : ''}`}
                        style={{
                          padding: '0 16px',
                          minBlockSize: 38,
                          borderColor: recommendRefine ? undefined : 'var(--border-control)',
                        }}
                        onClick={startNextRefinementPass}
                        autoFocus={recommendRefine}
                      >
                        Refine Pass {passNum + 1}/{MAX_PASSES} (+{nextAdaptiveTargets.length || 6} adaptive pts)
                      </button>
                    )}
                    <button
                      type="button"
                      className={`dock-btn ${!recommendRefine ? 'dock-btn--accent' : ''}`}
                      style={{
                        padding: '0 16px',
                        minBlockSize: 38,
                        borderColor: !recommendRefine ? undefined : 'var(--border-control)',
                      }}
                      onClick={acceptAndApply}
                      autoFocus={!recommendRefine}
                    >
                      {canRefineMore ? 'Accept Current Lock' : 'Apply Precision Calibration'}
                    </button>
                  </div>
                </div>
              </div>
            </div>
          </>
        )}
      </div>
    </dialog>
  );
}
