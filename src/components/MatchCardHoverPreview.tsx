import { useEffect, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react';
import { createPortal } from 'react-dom';
import { isHiddenCard } from '../engine/projection';
import type { BoardCardInstance, CardDefinition, PlayerState } from '../engine/types';
import { useCardVisualConfig } from './cardVisualConfig';
import { RemnantsCard, type LiveCardStatOverrides } from './RemnantsCard';
import { resolveTokenFace } from './tokenFace';

export function buildDisplayCardForMatchFace(
  card: CardDefinition,
  inst?: BoardCardInstance | null,
  ownerPlayer?: PlayerState | null
): CardDefinition {
  return resolveTokenFace({ card, inst, ownerPlayer }).activeFaceCard;
}

export interface HoverAnchor {
  left: number;
  top: number;
  rectLeft: number;
  rectRight: number;
  rectTop: number;
  rectBottom: number;
}

export function useMatchCardHover(enabled = true) {
  const { theme } = useCardVisualConfig();
  const [anchor, setAnchor] = useState<HoverAnchor | null>(null);
  const timerRef = useRef<number | null>(null);

  const clearHover = () => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    setAnchor(null);
  };

  useEffect(() => () => clearHover(), []);

  const onMouseEnter = (e: ReactMouseEvent<HTMLElement>) => {
    if (!enabled || !theme.showMatchHoverCard || typeof window === 'undefined') return;
    const rect = e.currentTarget.getBoundingClientRect();
    const cardW = 236;
    const cardH = 352;
    const margin = 14;

    const placeRight = rect.right + margin + cardW <= window.innerWidth - 8;
    const rawLeft = placeRight ? rect.right + margin : Math.max(8, rect.left - margin - cardW);
    const rawTop = Math.min(
      Math.max(10, rect.top - 24),
      Math.max(10, window.innerHeight - cardH - 10)
    );

    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
    }
    timerRef.current = window.setTimeout(() => {
      setAnchor({
        left: Math.round(rawLeft),
        top: Math.round(rawTop),
        rectLeft: Math.round(rect.left),
        rectRight: Math.round(rect.right),
        rectTop: Math.round(rect.top),
        rectBottom: Math.round(rect.bottom),
      });
    }, 200);
  };

  return {
    anchor: enabled && theme.showMatchHoverCard ? anchor : null,
    onMouseEnter,
    onMouseLeave: clearHover,
    onPointerDown: clearHover,
  };
}

interface MatchCardHoverPortalProps {
  anchor: HoverAnchor | null;
  card: CardDefinition;
  liveStats?: LiveCardStatOverrides;
  caption?: string | null;
  /** Optional "Other Side" printed original card rendered side-by-side on hover for tokens/cardbacks. */
  otherSideCard?: CardDefinition | null;
  otherSideLabel?: string | null;
  activeSideLabel?: string | null;
}

export function MatchCardHoverPortal({
  anchor,
  card,
  liveStats,
  caption,
  otherSideCard = null,
  otherSideLabel = null,
  activeSideLabel = null,
}: MatchCardHoverPortalProps) {
  if (!anchor || typeof document === 'undefined' || typeof window === 'undefined') return null;

  const showDual = Boolean(otherSideCard && !isHiddenCard(otherSideCard));
  const singleWidth = 236;
  const dualCardWidth = 212;
  const portalWidth = showDual ? dualCardWidth * 2 + 28 : singleWidth;
  const portalHeight = showDual ? 356 : 352;
  const margin = 14;

  let resolvedLeft = anchor.left;
  let resolvedTop = anchor.top;

  if (showDual) {
    const fitsRight = anchor.rectRight + margin + portalWidth <= window.innerWidth - 8;
    const fitsLeft = anchor.rectLeft - margin - portalWidth >= 8;
    if (fitsRight) {
      resolvedLeft = anchor.rectRight + margin;
    } else if (fitsLeft) {
      resolvedLeft = anchor.rectLeft - margin - portalWidth;
    } else {
      resolvedLeft = Math.max(
        8,
        Math.min(anchor.rectLeft, window.innerWidth - portalWidth - 8)
      );
      // Place above or below the hovered tile so we never obscure the cursor target
      if (anchor.rectTop - portalHeight - 12 >= 8) {
        resolvedTop = anchor.rectTop - portalHeight - 12;
      } else {
        resolvedTop = Math.min(
          window.innerHeight - portalHeight - 8,
          anchor.rectBottom + 12
        );
      }
    }
  }

  resolvedTop = Math.min(
    Math.max(8, resolvedTop),
    Math.max(8, window.innerHeight - portalHeight - 8)
  );

  return createPortal(
    <div
      aria-hidden="true"
      style={{ left: `${Math.round(resolvedLeft)}px`, top: `${Math.round(resolvedTop)}px` }}
      className={`pointer-events-none fixed z-50 rounded-xl border border-[#475569] bg-[#0F172A]/96 p-2 shadow-2xl backdrop-blur-xs space-y-1.5 ${
        showDual ? 'w-[452px] max-w-[calc(100vw-16px)]' : 'w-[236px]'
      }`}
    >
      {showDual && otherSideCard ? (
        <div className="grid grid-cols-2 gap-2.5 items-start">
          <div className="space-y-1 min-w-0">
            <div className="flex items-center justify-center">
              <span className="rounded border border-[#D97706]/60 bg-[#D97706]/15 px-1.5 py-0.5 font-mono text-[9px] font-bold uppercase tracking-wider text-[#FDE68A]">
                {activeSideLabel ?? 'Active Face'}
              </span>
            </div>
            <RemnantsCard card={card} liveStats={liveStats} />
          </div>
          <div className="space-y-1 min-w-0">
            <div className="flex items-center justify-center">
              <span className="rounded border border-[#38BDF8]/60 bg-[#0284C7]/20 px-1.5 py-0.5 font-mono text-[9px] font-bold uppercase tracking-wider text-[#BAE6FD]">
                {otherSideLabel ?? 'Other Side (Original)'}
              </span>
            </div>
            <RemnantsCard card={otherSideCard} />
          </div>
        </div>
      ) : (
        <RemnantsCard card={card} liveStats={liveStats} />
      )}
      {caption && (
        <p className="truncate px-1 text-center font-mono text-[10px] text-[#CBD5E1]">{caption}</p>
      )}
    </div>,
    document.body
  );
}
