import { useEffect, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react';
import { createPortal } from 'react-dom';
import type { CardDefinition } from '../engine/types';
import { useCardVisualConfig } from './cardVisualConfig';
import { RemnantsCard, type LiveCardStatOverrides } from './RemnantsCard';

export function buildDisplayCardForMatchFace(card: CardDefinition): CardDefinition {
  if (card.isMpCard || card.faceState === 'MP') {
    return {
      num: '00003',
      id: 'SRB01',
      linkedCardId: null,
      layout: 'Back',
      name: 'MP',
      faction: 'Sorcerers',
      region: 'None',
      type: 'Card Back',
      loyaltyLevel: 0,
      cost: '',
      atk: null,
      hp: null,
      spd: null,
      dur: null,
      effects: '',
      source: 'seed',
    };
  }
  if (card.faceState === 'DRONE') {
    return {
      num: '00069',
      id: 'MCB01',
      linkedCardId: null,
      layout: 'Back Stats',
      name: 'Drone',
      faction: 'Machines',
      region: 'Front',
      type: 'Minion',
      loyaltyLevel: 0,
      cost: '0',
      atk: 1,
      hp: 1,
      spd: null,
      dur: null,
      effects: '',
      source: 'seed',
    };
  }
  if (card.faceState === 'HUSK') {
    return {
      num: '00102',
      id: 'GHB01',
      linkedCardId: null,
      layout: 'Back Stats',
      name: 'Husk',
      faction: 'Gene Hunters',
      region: 'Any',
      type: 'HySpell',
      loyaltyLevel: 0,
      cost: '0',
      atk: 0,
      hp: 1,
      spd: null,
      dur: 1,
      effects: '',
      source: 'seed',
    };
  }
  if (card.faceState === 'CROWD_MEMBER') {
    return {
      num: '00168',
      id: 'ARB01',
      linkedCardId: null,
      layout: 'Back Text',
      name: 'Crowd Member',
      faction: 'Arena',
      region: 'Back',
      type: 'Minion',
      loyaltyLevel: 0,
      cost: '0',
      atk: null,
      hp: null,
      spd: null,
      dur: null,
      effects: '(Exh): Create 1 Cheer or 1 Boo. Repliable',
      source: 'seed',
    };
  }
  if (card.faceState === 'VOID') {
    return {
      num: '00263',
      id: 'ZLB01',
      linkedCardId: null,
      layout: 'Back',
      name: 'Zal',
      faction: 'Zal',
      region: 'None',
      type: 'Void Card',
      loyaltyLevel: null,
      cost: '',
      atk: null,
      hp: null,
      spd: null,
      dur: null,
      effects: '',
      source: 'seed',
    };
  }
  return card;
}

interface HoverAnchor {
  left: number;
  top: number;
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
      setAnchor({ left: Math.round(rawLeft), top: Math.round(rawTop) });
    }, 220);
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
}

export function MatchCardHoverPortal({
  anchor,
  card,
  liveStats,
  caption,
}: MatchCardHoverPortalProps) {
  if (!anchor || typeof document === 'undefined') return null;

  return createPortal(
    <div
      aria-hidden="true"
      style={{ left: `${anchor.left}px`, top: `${anchor.top}px` }}
      className="pointer-events-none fixed z-50 w-[236px] rounded-xl border border-[#475569] bg-[#0F172A]/95 p-2 shadow-2xl backdrop-blur-xs space-y-1"
    >
      <RemnantsCard card={card} liveStats={liveStats} />
      {caption && (
        <p className="truncate px-1 text-center font-mono text-[10px] text-[#CBD5E1]">{caption}</p>
      )}
    </div>,
    document.body
  );
}
