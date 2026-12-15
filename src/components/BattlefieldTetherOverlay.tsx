import { useCallback, useEffect, useLayoutEffect, useState, type RefObject } from 'react';

export type BattlefieldTetherTone =
  | 'attack-aim'
  | 'stack-attack'
  | 'recent-clash'
  | 'shelter'
  | 'stack-play'
  | 'effect-trigger';

export interface BattlefieldTetherSpec {
  id: string;
  fromSelector: string;
  toSelector: string;
  tone: BattlefieldTetherTone;
  label?: string;
}

export interface Point2D {
  x: number;
  y: number;
}

export interface ComputedTetherGeometry {
  pathD: string;
  midPoint: Point2D;
  startPoint: Point2D;
  endPoint: Point2D;
}

/**
 * Computes a smooth arched quadratic Bezier curve from `from` to `to`, trimming
 * the endpoint slightly before the target center so the arrowhead lands cleanly
 * on the target edge without obscuring center ATK/HP stats.
 */
export function computeCurvedTetherPath(
  from: Point2D,
  to: Point2D,
  endTrimPx = 16
): ComputedTetherGeometry | null {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const dist = Math.hypot(dx, dy);
  if (dist < 18) return null;

  const ux = dx / dist;
  const uy = dy / dist;

  const startTrim = Math.min(10, dist * 0.12);
  const effectiveEndTrim = Math.min(endTrimPx, dist * 0.25);

  const sx = from.x + ux * startTrim;
  const sy = from.y + uy * startTrim;
  const ex = to.x - ux * effectiveEndTrim;
  const ey = to.y - uy * effectiveEndTrim;

  // Perpendicular normal arched gently upward/outward for readability
  const nx = -uy;
  const ny = ux;
  const archSign = nx < 0 ? -1 : 1;
  const archMagnitude = Math.min(54, Math.max(20, dist * 0.16)) * archSign;

  const mx = (sx + ex) / 2 + nx * archMagnitude;
  const my = (sy + ey) / 2 + ny * archMagnitude;

  // Point at t = 0.5 on quadratic Bezier
  const labelX = 0.25 * sx + 0.5 * mx + 0.25 * ex;
  const labelY = 0.25 * sy + 0.5 * my + 0.25 * ey;

  return {
    pathD: `M ${sx.toFixed(1)} ${sy.toFixed(1)} Q ${mx.toFixed(1)} ${my.toFixed(1)} ${ex.toFixed(1)} ${ey.toFixed(1)}`,
    midPoint: { x: labelX, y: labelY },
    startPoint: { x: sx, y: sy },
    endPoint: { x: ex, y: ey },
  };
}

interface MeasuredTether extends ComputedTetherGeometry {
  spec: BattlefieldTetherSpec;
}

const TONE_STYLE: Record<
  BattlefieldTetherTone,
  {
    stroke: string;
    glow: string;
    markerId: string;
    strokeWidth: number;
    dashArray?: string;
    badgeClass: string;
  }
> = {
  'attack-aim': {
    stroke: '#EF4444',
    glow: 'rgba(239, 68, 68, 0.45)',
    markerId: 'remnants-arrow-attack-aim',
    strokeWidth: 2.75,
    dashArray: '7 5',
    badgeClass: 'border-[#FCA5A5] bg-[#991B1B]/95 text-[#FEE2E2]',
  },
  'stack-attack': {
    stroke: '#F97316',
    glow: 'rgba(249, 115, 22, 0.48)',
    markerId: 'remnants-arrow-stack-attack',
    strokeWidth: 3,
    badgeClass: 'border-[#FDBA74] bg-[#7C2D12]/95 text-[#FFEDD5]',
  },
  'recent-clash': {
    stroke: '#FBBF24',
    glow: 'rgba(251, 191, 36, 0.45)',
    markerId: 'remnants-arrow-recent-clash',
    strokeWidth: 2.6,
    badgeClass: 'border-[#FDE68A] bg-[#78350F]/95 text-[#FEF3C7]',
  },
  shelter: {
    stroke: '#38BDF8',
    glow: 'rgba(56, 189, 248, 0.38)',
    markerId: 'remnants-arrow-shelter',
    strokeWidth: 2.2,
    dashArray: '5 4',
    badgeClass: 'border-[#7DD3FC] bg-[#0C4A6E]/95 text-[#E0F2FE]',
  },
  'stack-play': {
    stroke: '#C084FC',
    glow: 'rgba(192, 132, 252, 0.4)',
    markerId: 'remnants-arrow-stack-play',
    strokeWidth: 2.4,
    dashArray: '6 4',
    badgeClass: 'border-[#D8B4FE] bg-[#3B0764]/95 text-[#F3E8FF]',
  },
  'effect-trigger': {
    stroke: '#E879F9',
    glow: 'rgba(232, 121, 249, 0.48)',
    markerId: 'remnants-arrow-effect-trigger',
    strokeWidth: 2.7,
    dashArray: '7 3',
    badgeClass: 'border-[#F0ABFC] bg-[#4A044E]/95 text-[#FAE8FF]',
  },
};

interface BattlefieldTetherOverlayProps {
  containerRef: RefObject<HTMLElement | null>;
  tethers: ReadonlyArray<BattlefieldTetherSpec>;
}

export function BattlefieldTetherOverlay({
  containerRef,
  tethers,
}: BattlefieldTetherOverlayProps) {
  const [measured, setMeasured] = useState<MeasuredTether[]>([]);
  const [boxSize, setBoxSize] = useState<{ width: number; height: number }>({
    width: 0,
    height: 0,
  });

  const recompute = useCallback(() => {
    const container = containerRef.current;
    if (!container || tethers.length === 0) {
      setMeasured((prev) => (prev.length === 0 ? prev : []));
      return;
    }
    const cRect = container.getBoundingClientRect();
    if (cRect.width <= 0 || cRect.height <= 0) return;

    setBoxSize((prev) =>
      Math.abs(prev.width - cRect.width) < 1 && Math.abs(prev.height - cRect.height) < 1
        ? prev
        : { width: cRect.width, height: cRect.height }
    );

    const next: MeasuredTether[] = [];
    for (const spec of tethers) {
      const fromEl = container.querySelector<HTMLElement>(spec.fromSelector);
      const toEl = container.querySelector<HTMLElement>(spec.toSelector);
      if (!fromEl || !toEl || fromEl === toEl) continue;

      const fRect = fromEl.getBoundingClientRect();
      const tRect = toEl.getBoundingClientRect();
      if (fRect.width <= 0 || tRect.width <= 0) continue;

      const fromPt: Point2D = {
        x: fRect.left - cRect.left + fRect.width / 2,
        y: fRect.top - cRect.top + fRect.height / 2,
      };
      const toPt: Point2D = {
        x: tRect.left - cRect.left + tRect.width / 2,
        y: tRect.top - cRect.top + tRect.height / 2,
      };

      const geom = computeCurvedTetherPath(fromPt, toPt, 18);
      if (geom) {
        next.push({ ...geom, spec });
      }
    }
    setMeasured(next);
  }, [containerRef, tethers]);

  useLayoutEffect(() => {
    recompute();
  }, [recompute]);

  useEffect(() => {
    if (tethers.length === 0) return;
    const container = containerRef.current;
    if (!container) return;

    let rafId = 0;
    const scheduleMeasure = () => {
      if (rafId) return;
      rafId = window.requestAnimationFrame(() => {
        rafId = 0;
        recompute();
      });
    };

    const ro =
      typeof ResizeObserver !== 'undefined' ? new ResizeObserver(scheduleMeasure) : null;
    ro?.observe(container);
    window.addEventListener('resize', scheduleMeasure, { passive: true });
    window.addEventListener('scroll', scheduleMeasure, { passive: true, capture: true });

    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
      ro?.disconnect();
      window.removeEventListener('resize', scheduleMeasure);
      window.removeEventListener('scroll', scheduleMeasure, true);
    };
  }, [containerRef, tethers.length, recompute]);

  if (tethers.length === 0 || measured.length === 0 || boxSize.width <= 0) {
    return null;
  }

  return (
    <div
      aria-hidden="true"
      className="pointer-events-none absolute inset-0 z-[25] overflow-visible select-none"
    >
      <svg
        width={boxSize.width}
        height={boxSize.height}
        viewBox={`0 0 ${boxSize.width} ${boxSize.height}`}
        className="overflow-visible"
      >
        <defs>
          {(
            Object.entries(TONE_STYLE) as Array<
              [BattlefieldTetherTone, (typeof TONE_STYLE)[BattlefieldTetherTone]]
            >
          ).map(([toneKey, st]) => (
            <marker
              key={toneKey}
              id={st.markerId}
              viewBox="0 0 10 10"
              refX="8.2"
              refY="5"
              markerWidth="6.5"
              markerHeight="6.5"
              orient="auto-start-reverse"
            >
              <path d="M 0 1.2 L 9.5 5 L 0 8.8 z" fill={st.stroke} />
            </marker>
          ))}
        </defs>

        {measured.map((m) => {
          const st = TONE_STYLE[m.spec.tone];
          return (
            <g key={m.spec.id}>
              {/* Outer soft glow stroke */}
              <path
                d={m.pathD}
                fill="none"
                stroke={st.glow}
                strokeWidth={st.strokeWidth + 4.5}
                strokeLinecap="round"
              />
              {/* Origin anchor dot */}
              <circle
                cx={m.startPoint.x}
                cy={m.startPoint.y}
                r={3.5}
                fill={st.stroke}
                opacity={0.9}
              />
              {/* Main directional Bezier arc */}
              <path
                d={m.pathD}
                fill="none"
                stroke={st.stroke}
                strokeWidth={st.strokeWidth}
                strokeLinecap="round"
                strokeDasharray={st.dashArray}
                markerEnd={`url(#${st.markerId})`}
              />
            </g>
          );
        })}
      </svg>

      {measured.map((m) =>
        m.spec.label ? (
          <span
            key={`${m.spec.id}-lbl`}
            style={{
              left: `${m.midPoint.x}px`,
              top: `${m.midPoint.y}px`,
              transform: 'translate(-50%, -50%)',
            }}
            className={`absolute rounded border px-1.5 py-0.5 font-mono text-[9px] font-bold leading-none shadow-md whitespace-nowrap ${
              TONE_STYLE[m.spec.tone].badgeClass
            }`}
          >
            {m.spec.label}
          </span>
        ) : null
      )}
    </div>
  );
}
