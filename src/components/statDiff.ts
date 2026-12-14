import { getEffectiveSpdInState } from '../engine/factions';
import { getEffectiveBoardAtk, getEffectiveBoardHp } from '../engine/reducer';
import type {
  BoardCardInstance,
  CardDefinition,
  FactionId,
  MatchState,
  PlayerId,
  PlayerState,
} from '../engine/types';
import { getDeclaredFactionCount } from '../engine/zal';
import {
  isClownTokenInstance,
  isPurityTokenInstance,
  isZalBarracksTokenInstance,
  isZalGeneratorSpellToken,
} from './tokenFace';

export type StatDeltaTone = 'buff' | 'debuff' | 'neutral';

export type HpVisualTone = 'buff' | 'debuff' | 'damaged-buffed' | 'neutral';

export interface StatBaseline {
  atk: number | null;
  hp: number | null;
  dur: number | null;
  spd: number;
  isTokenFace: boolean;
  tokenFaction?: FactionId;
}

export interface NumericStatDiff {
  current: number | null;
  printed: number | null;
  delta: number;
  tone: StatDeltaTone;
  isModified: boolean;
  /** Compact signed delta string, e.g. "+2", "-1", or "" when unmodified */
  compactDelta: string;
  /** Human-readable delta detail for Inspector, e.g. "+2 from 2", or null when unmodified */
  detailText: string | null;
}

export interface HpStatDiff extends NumericStatDiff {
  maxHp: number | null;
  /** maxHp - printed (0 when null or unmodified) */
  maxDelta: number;
  /** maxHp - current (0 when undamaged or null) */
  damage: number;
  isDamaged: boolean;
  isMaxModified: boolean;
  isTempHeadlineHp: boolean;
  visualTone: HpVisualTone;
  /** Breakdown segments, e.g. ["base 3", "+2 max", "-2 dmg"] */
  breakdownParts: string[];
  /** Formatted Inspector breakdown string, e.g. "base 3 · +2 max · -2 dmg", or null when unmodified */
  inspectorBreakdown: string | null;
  /** Formatted tooltip breakdown string, e.g. "base 3, +2 max, -2 dmg", or null when unmodified */
  tooltipBreakdown: string | null;
}

export interface BoardCardStatDiff {
  atk: NumericStatDiff;
  hp: HpStatDiff;
  dur: NumericStatDiff;
  spd: NumericStatDiff;
  hasAnyChange: boolean;
  isTokenFace: boolean;
  /** Single-line summary of modified stats for tile hover tooltips, or null when unmodified */
  tooltipSummary: string | null;
}

export function formatSignedDelta(delta: number): string {
  if (delta > 0) return `+${delta}`;
  if (delta < 0) return `${delta}`;
  return '';
}

function toneFromDelta(delta: number): StatDeltaTone {
  if (delta > 0) return 'buff';
  if (delta < 0) return 'debuff';
  return 'neutral';
}

/**
 * Resolves the canonical printed stat baseline for a board card instance.
 *
 * - Facedown tokens (Drone, Husk, Crowd Member, Void, MP) and Purity tokens use their
 *   canonical token baseline rather than leaking the hidden underlying card's printed stats.
 * - Mimic instances compare against the currently mimicked face (`inst.card`).
 * - Chronites Aged/Reverted instances compare against the current face (`inst.card`).
 */
export function getPrintedStatBaseline(
  inst: BoardCardInstance,
  ownerOrController?: PlayerState
): StatBaseline {
  const { card } = inst;

  if (card.isMpCard || card.faceState === 'MP') {
    return {
      atk: null,
      hp: null,
      dur: null,
      spd: 0,
      isTokenFace: true,
      tokenFaction: 'Sorcerers',
    };
  }
  if (card.faceState === 'CROWD_MEMBER') {
    return {
      atk: null,
      hp: null,
      dur: null,
      spd: 0,
      isTokenFace: true,
      tokenFaction: 'Arena',
    };
  }
  if (card.faceState === 'DRONE') {
    return {
      atk: 1,
      hp: 1,
      dur: null,
      spd: 0,
      isTokenFace: true,
      tokenFaction: 'Machines',
    };
  }
  if (card.faceState === 'HUSK') {
    return {
      atk: 0,
      hp: 1,
      dur: 1,
      spd: 0,
      isTokenFace: true,
      tokenFaction: 'Gene Hunters',
    };
  }
  if (card.faceState === 'VOID') {
    return {
      atk: null,
      hp: null,
      dur: null,
      spd: 0,
      isTokenFace: true,
      tokenFaction: 'Zal',
    };
  }
  if (isClownTokenInstance(card, inst)) {
    return {
      atk: 1,
      hp: 1,
      dur: card.dur,
      spd: card.spd ?? 0,
      isTokenFace: true,
      tokenFaction: 'Arena',
    };
  }
  if (isZalGeneratorSpellToken(card, inst)) {
    return {
      atk: null,
      hp: null,
      dur: null,
      spd: 3,
      isTokenFace: true,
      tokenFaction: 'Zal',
    };
  }
  if (isPurityTokenInstance(card, inst)) {
    const purityStat =
      card.effects === '' && (card.atk === 1 || card.atk === 2) && card.hp === card.atk
        ? card.atk
        : ownerOrController && getDeclaredFactionCount(ownerOrController) === 0
          ? 2
          : 1;
    return {
      atk: purityStat,
      hp: purityStat,
      dur: null,
      spd: 0,
      isTokenFace: true,
      tokenFaction: 'Zal',
    };
  }
  if (isZalBarracksTokenInstance(card, inst)) {
    return {
      atk: 1,
      hp: 2,
      dur: null,
      spd: 0,
      isTokenFace: true,
      tokenFaction: 'Zal',
    };
  }

  return {
    atk: card.atk,
    hp: card.hp,
    dur: card.dur,
    spd: card.spd ?? 0,
    isTokenFace: false,
  };
}

function buildNumericDiff(
  current: number | null,
  printed: number | null
): NumericStatDiff {
  if (current === null) {
    return {
      current: null,
      printed,
      delta: 0,
      tone: 'neutral',
      isModified: false,
      compactDelta: '',
      detailText: null,
    };
  }

  if (printed === null) {
    const delta = current;
    const tone = toneFromDelta(delta);
    const compactDelta = formatSignedDelta(delta);
    const isModified = delta !== 0;
    return {
      current,
      printed: null,
      delta,
      tone,
      isModified,
      compactDelta,
      detailText: isModified ? `${compactDelta} from —` : null,
    };
  }

  const delta = current - printed;
  const tone = toneFromDelta(delta);
  const compactDelta = formatSignedDelta(delta);
  const isModified = delta !== 0;

  return {
    current,
    printed,
    delta,
    tone,
    isModified,
    compactDelta,
    detailText: isModified ? `${compactDelta} from ${printed}` : null,
  };
}

function buildHpDiff(
  currentHp: number | null,
  rawMaxHp: number | null,
  printedHp: number | null,
  isTempHeadlineHpFlag: boolean
): HpStatDiff {
  if (currentHp === null) {
    return {
      current: null,
      maxHp: null,
      printed: printedHp,
      delta: 0,
      maxDelta: 0,
      damage: 0,
      tone: 'neutral',
      visualTone: 'neutral',
      isDamaged: false,
      isMaxModified: false,
      isTempHeadlineHp: false,
      isModified: false,
      compactDelta: '',
      detailText: null,
      breakdownParts: [],
      inspectorBreakdown: null,
      tooltipBreakdown: null,
    };
  }

  const maxHp = Math.max(rawMaxHp ?? currentHp, currentHp);
  const damage = Math.max(0, maxHp - currentHp);
  const isDamaged = damage > 0;
  const isTempHeadlineHp = isTempHeadlineHpFlag && printedHp === null;

  if (isTempHeadlineHp) {
    const effectivePrinted = 0;
    const delta = currentHp - effectivePrinted;
    const maxDelta = maxHp - effectivePrinted;
    const tone = toneFromDelta(delta);
    const compactDelta = formatSignedDelta(delta);
    const visualTone: HpVisualTone =
      isDamaged && maxDelta > 0
        ? delta < 0
          ? 'debuff'
          : 'damaged-buffed'
        : tone;

    const extraMax = maxHp - 1;
    const breakdownParts: string[] = ['0 → 1', '+1 temp'];
    if (extraMax !== 0) {
      breakdownParts.push(`${formatSignedDelta(extraMax)} max`);
    }
    if (isDamaged) {
      breakdownParts.push(`-${damage} dmg`);
    }
    const inspectorBreakdown = breakdownParts.join(' · ');
    const tooltipBreakdown = breakdownParts.join(', ');

    return {
      current: currentHp,
      maxHp,
      printed: effectivePrinted,
      delta,
      maxDelta,
      damage,
      tone,
      visualTone,
      isDamaged,
      isMaxModified: maxDelta !== 0,
      isTempHeadlineHp: true,
      isModified: true,
      compactDelta,
      detailText: inspectorBreakdown,
      breakdownParts,
      inspectorBreakdown,
      tooltipBreakdown,
    };
  }

  if (printedHp === null) {
    const delta = currentHp;
    const maxDelta = maxHp;
    const tone = toneFromDelta(delta);
    const compactDelta = formatSignedDelta(delta);
    const visualTone: HpVisualTone = isDamaged
      ? delta < 0
        ? 'debuff'
        : 'damaged-buffed'
      : tone;
    const isModified = delta !== 0 || isDamaged || maxDelta !== 0;

    const breakdownParts: string[] = [];
    if (isModified) {
      breakdownParts.push('base —');
      if (maxDelta !== 0) {
        breakdownParts.push(`${formatSignedDelta(maxDelta)} max`);
      }
      if (isDamaged) {
        breakdownParts.push(`-${damage} dmg`);
      }
    }

    const inspectorBreakdown = breakdownParts.length > 0 ? breakdownParts.join(' · ') : null;
    const tooltipBreakdown = breakdownParts.length > 0 ? breakdownParts.join(', ') : null;

    return {
      current: currentHp,
      maxHp,
      printed: null,
      delta,
      maxDelta,
      damage,
      tone,
      visualTone,
      isDamaged,
      isMaxModified: maxDelta !== 0,
      isTempHeadlineHp: false,
      isModified,
      compactDelta,
      detailText: inspectorBreakdown,
      breakdownParts,
      inspectorBreakdown,
      tooltipBreakdown,
    };
  }

  const delta = currentHp - printedHp;
  const maxDelta = maxHp - printedHp;
  const isMaxModified = maxDelta !== 0;
  const isModified = delta !== 0 || isMaxModified || isDamaged;
  const tone = toneFromDelta(delta);

  let visualTone: HpVisualTone = tone;
  if (isDamaged && maxDelta > 0 && delta >= 0) {
    visualTone = 'damaged-buffed';
  } else if (isDamaged && delta < 0) {
    visualTone = 'debuff';
  } else if (isMaxModified && delta === 0 && !isDamaged) {
    visualTone = toneFromDelta(maxDelta);
  }

  const compactDelta = formatSignedDelta(delta);
  const breakdownParts: string[] = [];

  if (isModified) {
    breakdownParts.push(`base ${printedHp}`);
    if (isMaxModified && isDamaged) {
      breakdownParts.push(`${formatSignedDelta(maxDelta)} max`);
      breakdownParts.push(`-${damage} dmg`);
    } else if (isMaxModified) {
      breakdownParts.push(
        maxDelta > 0 ? formatSignedDelta(maxDelta) : `${formatSignedDelta(maxDelta)} max`
      );
    } else if (isDamaged) {
      breakdownParts.push(`-${damage} dmg`);
    }
  }

  const inspectorBreakdown = breakdownParts.length > 0 ? breakdownParts.join(' · ') : null;
  const tooltipBreakdown = breakdownParts.length > 0 ? breakdownParts.join(', ') : null;

  return {
    current: currentHp,
    maxHp,
    printed: printedHp,
    delta,
    maxDelta,
    damage,
    tone,
    visualTone,
    isDamaged,
    isMaxModified,
    isTempHeadlineHp: false,
    isModified,
    compactDelta,
    detailText: inspectorBreakdown,
    breakdownParts,
    inspectorBreakdown,
    tooltipBreakdown,
  };
}

/**
 * Computes structured stat diffs for a board card instance relative to its printed baseline.
 */
export function computeBoardCardStatDiff(
  state: MatchState,
  controllerId: PlayerId,
  inst: BoardCardInstance
): BoardCardStatDiff {
  const baseline = getPrintedStatBaseline(
    inst,
    state.players[inst.owner] ?? state.players[controllerId]
  );

  const effAtk = getEffectiveBoardAtk(state, controllerId, inst);
  const effHp = getEffectiveBoardHp(inst);

  const spdCard: CardDefinition = baseline.isTokenFace
    ? {
        ...inst.card,
        spd: baseline.spd,
        faction: baseline.tokenFaction ?? inst.card.faction,
      }
    : inst.card;
  const effSpd = getEffectiveSpdInState(state, spdCard, controllerId, inst);

  const atk = buildNumericDiff(effAtk, baseline.atk);
  const hp = buildHpDiff(
    effHp,
    inst.maxHp,
    baseline.hp,
    Boolean(inst.customFlags?.tempHeadlineHp)
  );
  const dur = buildNumericDiff(inst.currentDur, baseline.dur);
  const spd = buildNumericDiff(effSpd, baseline.spd);

  const hasAnyChange =
    atk.isModified || hp.isModified || dur.isModified || spd.isModified;

  const tooltipSegments: string[] = [];
  if (atk.isModified && atk.current !== null) {
    const baseLabel = atk.printed !== null ? `base ${atk.printed}, ${atk.compactDelta}` : atk.compactDelta;
    tooltipSegments.push(`ATK ${atk.current} (${baseLabel})`);
  }
  if (hp.isModified && hp.current !== null) {
    const hpValue =
      hp.maxHp !== null && (hp.isDamaged || hp.isMaxModified)
        ? `${hp.current}/${hp.maxHp}`
        : `${hp.current}`;
    tooltipSegments.push(
      hp.tooltipBreakdown ? `HP ${hpValue} (${hp.tooltipBreakdown})` : `HP ${hpValue}`
    );
  }
  if (spd.isModified && spd.current !== null) {
    tooltipSegments.push(`SPD ${spd.current} (base ${spd.printed ?? 0}, ${spd.compactDelta})`);
  }
  if (dur.isModified && dur.current !== null) {
    const baseLabel = dur.printed !== null ? `base ${dur.printed}, ${dur.compactDelta}` : dur.compactDelta;
    tooltipSegments.push(`DUR ${dur.current} (${baseLabel})`);
  }

  return {
    atk,
    hp,
    dur,
    spd,
    hasAnyChange,
    isTokenFace: baseline.isTokenFace,
    tooltipSummary: tooltipSegments.length > 0 ? tooltipSegments.join(' · ') : null,
  };
}
