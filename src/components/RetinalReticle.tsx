import { forwardRef, useImperativeHandle, useRef } from 'react';
import type { ReticleMode } from '../types/foveator';

export interface RetinalReticleHandle {
  updatePosition: (normX: number, normY: number, frameWidth: number, frameHeight: number, fovDeg: number) => void;
}

interface RetinalReticleProps {
  mode: ReticleMode;
}

/**
 * High-frequency SVG eccentricity reticle synced imperatively via DOM attributes
 * so cursor / eye tracking stays at 120 FPS with zero React reconciliation overhead.
 */
export const RetinalReticle = forwardRef<RetinalReticleHandle, RetinalReticleProps>(
  function RetinalReticle({ mode }, ref) {
    const groupRef = useRef<SVGGElement>(null);
    const r2Ref = useRef<SVGCircleElement>(null);
    const r5Ref = useRef<SVGCircleElement>(null);
    const r10Ref = useRef<SVGCircleElement>(null);
    const label2Ref = useRef<SVGTextElement>(null);
    const label5Ref = useRef<SVGTextElement>(null);
    const label10Ref = useRef<SVGTextElement>(null);

    useImperativeHandle(ref, () => ({
      updatePosition(normX, normY, frameWidth, frameHeight, fovDeg) {
        if (!groupRef.current || frameWidth <= 0) return;
        const cx = normX * frameWidth;
        const cy = normY * frameHeight;
        groupRef.current.setAttribute('transform', `translate(${cx.toFixed(1)}, ${cy.toFixed(1)})`);

        const pxPerDeg = frameWidth / Math.max(10, fovDeg);
        const r2 = pxPerDeg * 2.5;
        const r5 = pxPerDeg * 5.0;
        const r10 = pxPerDeg * 10.0;

        r2Ref.current?.setAttribute('r', r2.toFixed(1));
        r5Ref.current?.setAttribute('r', r5.toFixed(1));
        r10Ref.current?.setAttribute('r', r10.toFixed(1));

        label2Ref.current?.setAttribute('y', (-r2 - 5).toFixed(1));
        label5Ref.current?.setAttribute('y', (-r5 - 5).toFixed(1));
        label10Ref.current?.setAttribute('y', (-r10 - 5).toFixed(1));
      },
    }));

    if (mode === 'off') return null;

    return (
      <svg className="reticle-layer" width="100%" height="100%" aria-hidden="true">
        <g ref={groupRef} transform="translate(-999, -999)">
          {/* Central 2.5° Fovea ring */}
          <circle
            ref={r2Ref}
            cx="0"
            cy="0"
            r="48"
            fill="none"
            stroke="rgba(240, 168, 60, 0.52)"
            strokeWidth="1"
          />
          {/* Fine center optical crosshair */}
          <line x1="-6" y1="0" x2="-2" y2="0" stroke="rgba(247, 190, 99, 0.85)" strokeWidth="1" />
          <line x1="2" y1="0" x2="6" y2="0" stroke="rgba(247, 190, 99, 0.85)" strokeWidth="1" />
          <line x1="0" y1="-6" x2="0" y2="-2" stroke="rgba(247, 190, 99, 0.85)" strokeWidth="1" />
          <line x1="0" y1="2" x2="0" y2="6" stroke="rgba(247, 190, 99, 0.85)" strokeWidth="1" />

          {mode === 'zones' && (
            <>
              <text
                ref={label2Ref}
                x="0"
                y="-53"
                textAnchor="middle"
                fill="rgba(247, 190, 99, 0.85)"
                fontFamily="IBM Plex Mono, monospace"
                fontSize="9.5"
                letterSpacing="0.06em"
              >
                FOVEA 2.5°
              </text>
              <circle
                ref={r5Ref}
                cx="0"
                cy="0"
                r="96"
                fill="none"
                stroke="rgba(243, 244, 246, 0.28)"
                strokeWidth="1"
                strokeDasharray="3 4"
              />
              <text
                ref={label5Ref}
                x="0"
                y="-101"
                textAnchor="middle"
                fill="rgba(243, 244, 246, 0.56)"
                fontFamily="IBM Plex Mono, monospace"
                fontSize="9"
                letterSpacing="0.06em"
              >
                PARAFOVEA 5°
              </text>
              <circle
                ref={r10Ref}
                cx="0"
                cy="0"
                r="192"
                fill="none"
                stroke="rgba(243, 244, 246, 0.16)"
                strokeWidth="1"
                strokeDasharray="2 6"
              />
              <text
                ref={label10Ref}
                x="0"
                y="-197"
                textAnchor="middle"
                fill="rgba(243, 244, 246, 0.42)"
                fontFamily="IBM Plex Mono, monospace"
                fontSize="9"
                letterSpacing="0.06em"
              >
                PERIFOVEA 10°
              </text>
            </>
          )}
        </g>
      </svg>
    );
  }
);
