import { isCrowdMember } from '../../engine/arena';
import {
  areInstanceGeneEffectsSuppressed,
  getCardScript,
  getEffectiveHooksForInstance,
} from '../../engine/cards';
import { getEffectiveFactionTier, hasFactionAccess } from '../../engine/factionAccess';
import {
  NON_ZAL_FACTIONS,
  cardHasFaction,
  doesCardIgnoreSlotLimit,
  doesInstanceIgnoreSlotLimit,
  getEndPhaseHandLimit,
  getHandMpCardsCount,
  getManaBatteryReserveHp,
  getRowSlotCapacity,
  instHasFaction,
  isBuildingCard,
  isCardCombatPlayable,
  isCardRepliable,
  isMinionCard,
  isSpellCard,
  parseCardCost,
  parseKingdomLevelCost,
} from '../../engine/factions';
import { getAbsorbableUnitCountForInstance } from '../../engine/geneHunters';
import {
  getStoreCapacityForInstance,
  getStoredMachinePowerInState,
} from '../../engine/machines';
import {
  getEffectiveBoardAtk,
  getEffectiveBoardHp,
  isBoardCardInactive,
  otherPlayer,
} from '../../engine/reducer';
import { getDeclaredFactionCount } from '../../engine/zal';
import type {
  BoardCardInstance,
  CardDefinition,
  MatchState,
  NonZalFactionId,
  PlayerId,
  PlayerState,
} from '../../engine/types';
import type { MatchupContext } from './archetype';
import { GUIDELINE_GENOME, lookupCardPrior, type BotGenome } from './genome';

function collectControlledBoardCards(state: MatchState, playerId: PlayerId): BoardCardInstance[] {
  const out: BoardCardInstance[] = [];
  for (const pid of ['P1', 'P2'] as PlayerId[]) {
    const p = state.players[pid];
    for (let i = 0; i < p.frontSlots.length; i++) {
      const inst = p.frontSlots[i];
      if (inst && inst.controller === playerId) out.push(inst);
    }
    for (let i = 0; i < p.backSlots.length; i++) {
      const inst = p.backSlots[i];
      if (inst && inst.controller === playerId) out.push(inst);
    }
  }
  return out;
}

export function isCantPlayFromHandCard(card: CardDefinition): boolean {
  const eff = (card.effects ?? '').toLowerCase();
  return (
    eff.includes("can't be played while in a hand") ||
    eff.includes('can’t be played while in a hand') ||
    eff.includes('cannot be played while in a hand') ||
    eff.includes('cannot be played from hand')
  );
}

/**
 * True when `card` carries active `Gene:` inherited abilities/triggers when absorbed face-up.
 */
export function hasCardGeneEffects(card: CardDefinition): boolean {
  if (
    card.isMpCard ||
    card.faceState === 'HUSK' ||
    card.faceState === 'DRONE' ||
    card.faceState === 'CROWD_MEMBER' ||
    card.faceState === 'VOID'
  ) {
    return false;
  }
  if (getCardScript(card)?.gene) return true;
  return /\bgene\b[^:\n]*:/i.test(card.effects ?? '');
}

export function isTempAbsorbScalerCard(card: CardDefinition): boolean {
  const eff = (card.effects ?? '').toLowerCase();
  return eff.includes('for each card this card absorbs') && eff.includes('gain 1 atk');
}

export function isConsumeThreeGrowSelfDestructGene(card: CardDefinition): boolean {
  if (!hasCardGeneEffects(card)) return false;
  const eff = (card.effects ?? '').toLowerCase();
  return eff.includes('consume 3') && eff.includes('destroy this card instead');
}

export function isAbsorbPopFreeMinionCard(card: CardDefinition): boolean {
  const eff = (card.effects ?? '').toLowerCase();
  return eff.includes('when absorbed') && eff.includes('previously absorbed');
}

export function hasEndPhaseFrontSelfHuskGene(card: CardDefinition): boolean {
  if (!hasCardGeneEffects(card)) return false;
  const eff = (card.effects ?? '').toLowerCase();
  return eff.includes('turn a minion in your front into a husk');
}

export function isOblivionToHandRetrieveSpell(card: CardDefinition): boolean {
  if (!isSpellCard(card)) return false;
  const eff = (card.effects ?? '').toLowerCase();
  return eff.includes('drain') && eff.includes('from your oblivion to your hand');
}

export function isDualModeHandDestroyAndBackDrainSpell(card: CardDefinition): boolean {
  if (!isSpellCard(card) || card.region !== 'Back') return false;
  const script = getCardScript(card);
  if (!script?.abilities || script.abilities.length < 2) return false;
  const hasHandDestroy = script.abilities.some(
    (ab) =>
      ab.activationType === 'HAND' &&
      ab.handCost === 'OBLITERATE_SELF' &&
      ab.ops.some((o) => o.op === 'DESTROY_TARGET' || o.op === 'OBLITERATE_TARGET')
  );
  const hasBoardHeavyDrain = script.abilities.some(
    (ab) =>
      (ab.activationType === 'EXH' || ab.activationType === 'USE') &&
      (ab.minAttachedMp ?? 0) >= 3 &&
      ab.ops.some(
        (o) =>
          o.op === 'DRAIN_EXACT' &&
          o.thenOps.some((to) => to.op === 'DESTROY_TARGET' || to.op === 'OBLITERATE_TARGET')
      )
  );
  return hasHandDestroy && hasBoardHeavyDrain;
}

export function isArenaSoloStageMinion(card: CardDefinition): boolean {
  const eff = (card.effects ?? '').toLowerCase();
  return eff.includes('new minions you play') && eff.includes('are sidelined');
}

export function isArenaExtraCombatSpell(card: CardDefinition): boolean {
  const eff = (card.effects ?? '').toLowerCase();
  return eff.includes('take another combat phase');
}

export function isBattleBlockingCombatFogCard(card: CardDefinition): boolean {
  return Boolean(getCardScript(card)?.hooks?.blocksAllBattles);
}

export function isBattleKillerOnlyBuffCard(card: CardDefinition): boolean {
  const eff = (card.effects ?? '').toLowerCase();
  return eff.includes('destroyed another card in battle this turn');
}

export function isHandBattleDamageFogCard(card: CardDefinition): boolean {
  const eff = (card.effects ?? '').toLowerCase();
  return eff.includes('(hand)') && eff.includes('prevent') && eff.includes('battle damage');
}

export function isOneShotCostDiscountTokenSpell(card: CardDefinition): boolean {
  if (!isSpellCard(card)) return false;
  const eff = (card.effects ?? '').toLowerCase();
  return (
    eff.includes('destroy this card') &&
    (eff.includes('average cost') || eff.includes('avg cost'))
  );
}

export function isZalSubjugateCard(card: CardDefinition): boolean {
  const eff = (card.effects ?? '').toLowerCase();
  return eff.includes('must discard a card in addition to any other costs');
}

export function isZalStallCard(card: CardDefinition): boolean {
  const eff = (card.effects ?? '').toLowerCase();
  return (
    eff.includes("can't attack you or your cards") ||
    eff.includes('can’t attack you or your cards')
  );
}

export function isZalOutlawCard(card: CardDefinition): boolean {
  const eff = (card.effects ?? '').toLowerCase();
  return eff.includes('prevent all l4 faction rule');
}

export function isZalMonolithCard(card: CardDefinition): boolean {
  const eff = (card.effects ?? '').toLowerCase();
  return (
    eff.includes('lower the atk of all non-zal cards by 1') ||
    eff.includes('lower the atk of all l3 and l4 cards by 1')
  );
}

export function isZalArenaCard(card: CardDefinition): boolean {
  if (getCardScript(card)?.hooks?.blocksOwnNaturalAttacks) return true;
  const eff = (card.effects ?? '').toLowerCase();
  return (
    eff.includes('unexhaust two cards with hp') &&
    (eff.includes('choose one to attack the other') || eff.includes('attack each other'))
  );
}

export function isZalMirrorCard(card: CardDefinition): boolean {
  if (getCardScript(card)?.hooks?.matchesAllNames) return true;
  const eff = (card.effects ?? '').toLowerCase();
  return eff.includes('treated as having all names');
}

export function isZalChimeraCard(card: CardDefinition): boolean {
  if (getCardScript(card)?.hooks?.immuneToAllCardEffects) return true;
  const eff = (card.effects ?? '').toLowerCase();
  return (
    eff.includes('becomes an l0 card for all factions') &&
    eff.includes('immune to all card effects')
  );
}

export function isZalPurityCard(card: CardDefinition): boolean {
  const eff = (card.effects ?? '').toLowerCase();
  return (
    eff.includes('turn all void cards you own') ||
    eff.includes('reveal this card to turn all void cards')
  );
}

/**
 * True when `inst` is an active board card granting the continuous `Experiment: Purity`
 * (`grantsPurityTokenPlay`) passive effect — via either `CardHooks.grantsPurityTokenPlay`
 * (covers natural play, `Zal Cell` return, `Zal Merchant` cheat, and `Experiment: Mirror` copy)
 * or legacy `customFlags.grantsPurityTokenPlay`.
 */
export function isActivePurityTokenGranter(
  inst: BoardCardInstance | null | undefined
): boolean {
  if (!inst || inst.effectsDisabled || isBoardCardInactive(inst)) return false;
  return (
    Boolean(inst.customFlags?.grantsPurityTokenPlay) ||
    getEffectiveHooksForInstance(inst).some((h) => Boolean(h.grantsPurityTokenPlay))
  );
}

export function isZalMonumentCard(card: CardDefinition): boolean {
  const eff = (card.effects ?? '').toLowerCase();
  return (
    eff.includes('deal 1 damage to a card') &&
    eff.includes('deal 1 damage to a player instead')
  );
}

export function isZalTeleporterCard(card: CardDefinition): boolean {
  const eff = (card.effects ?? '').toLowerCase();
  return (
    eff.includes('move a card to any empty slot within the same player') ||
    eff.includes('move a card on the field to an empty slot on the same field')
  );
}

export function isZalBarracksCard(card: CardDefinition): boolean {
  const eff = (card.effects ?? '').toLowerCase();
  return eff.includes('top card of your discard') && eff.includes('1 atk 2 hp');
}

export function isZalCellCard(card: CardDefinition): boolean {
  const eff = (card.effects ?? '').toLowerCase();
  return (
    eff.includes('banish a minion under this card') &&
    eff.includes('start of your next turn, return')
  );
}

/**
 * True when `card` is a natural Mode-A cheat payoff for `Zal Merchant` (`-1` avg cost without `(Play)`):
 * non-`(Play)` Zal buildings/engines, textless or non-`(Play)` midrange bodies (`Lonely Visage` 1B->0,
 * `Rotting Refuse` A1->0, `Starved Wraith` 3MP->2MP, `Battery` 1M->0M), or `Chronites` dual-face cards.
 */
export function isMerchantCheatPayoffCard(card: CardDefinition): boolean {
  if (!card || card.isMpCard || card.faceState === 'VOID' || card.faceState === 'HUSK') return false;
  if (isCantPlayFromHandCard(card) || isZalMerchantCard(card)) return false;
  if (isSpellCard(card) && (card.dur === 0 || card.dur === null)) return false;
  if (cardHasFaction(card, 'Chronites') && Boolean(card.linkedCardId)) return true;
  const script = getCardScript(card);
  const hasOnPlay = Boolean(script?.onPlay && script.onPlay.length > 0);
  const eff = (card.effects ?? '').toLowerCase();
  const isDownsideOrAgingOnlyOnPlay =
    eff.includes('(play): exhaust this card') ||
    eff.includes('(play): if this card was played via aging') ||
    eff.includes('(play): unexhaust this card. gain 2 dur if this card was aged') ||
    eff.includes('more than 1 hp or more than 1 dur, destroy this card') ||
    eff.includes('obliterate a card with 2 or less hp');
  if (hasOnPlay && !isDownsideOrAgingOnlyOnPlay) return false;
  const costStr = (card.cost ?? '').trim();
  if (!costStr || costStr === '0' || costStr === '—') return false;
  return (
    isBuildingCard(card) ||
    (card.atk ?? 0) + (card.hp ?? 0) >= 4 ||
    Boolean(script?.abilities?.length) ||
    Boolean(script?.phaseAuto)
  );
}

/**
 * Exact maximum 1-to-1 bipartite matching between active controlled board cards (plus optional
 * extra cards being sequenced onto the field, e.g. Chimera + a 0-cost non-Zal ally) and the
 * 7 non-Zal factions. Mirrors `computeDistinctFieldFactionMatchCount` in the engine.
 */
export function computeFieldDistinctFactionMatchCount(
  state: MatchState,
  controller: PlayerId,
  extraFactionLists: NonZalFactionId[][] = []
): number {
  const controlledActive = collectControlledBoardCards(state, controller).filter(
    (b) => !isBoardCardInactive(b)
  );
  const adj: NonZalFactionId[][] = [
    ...controlledActive.map((inst) => NON_ZAL_FACTIONS.filter((f) => instHasFaction(inst, f))),
    ...extraFactionLists,
  ];
  const matchForFaction = new Map<NonZalFactionId, number>();
  const tryMatch = (idx: number, visited: Set<NonZalFactionId>): boolean => {
    for (const fac of adj[idx]) {
      if (visited.has(fac)) continue;
      visited.add(fac);
      const existing = matchForFaction.get(fac);
      if (existing === undefined || tryMatch(existing, visited)) {
        matchForFaction.set(fac, idx);
        return true;
      }
    }
    return false;
  };
  let matched = 0;
  for (let i = 0; i < adj.length; i++) {
    if (tryMatch(i, new Set())) {
      matched += 1;
    }
  }
  return matched;
}

export function isZalWatchtowerCard(card: CardDefinition): boolean {
  const eff = (card.effects ?? '').toLowerCase();
  return eff.includes('reveal x cards in an opponent');
}

export function isZalAcquireCard(card: CardDefinition): boolean {
  const eff = (card.effects ?? '').toLowerCase();
  return eff.includes('put into your hand a card in an opponent');
}

export function isZalMerchantCard(card: CardDefinition): boolean {
  const eff = (card.effects ?? '').toLowerCase();
  return (
    eff.includes('without triggering its (play) effects') &&
    eff.includes('reveal a card in a hand')
  );
}

export function isZalMysticCard(card: CardDefinition): boolean {
  const eff = (card.effects ?? '').toLowerCase();
  return eff.includes('lower the average cost of buildings by 1');
}

export function isZalManipulateCard(card: CardDefinition): boolean {
  const eff = (card.effects ?? '').toLowerCase();
  return eff.includes('gain the effects of an opponent') && eff.includes('faction rule');
}

export function isSorcerersSilenceLockdownCard(card: CardDefinition): boolean {
  const eff = (card.effects ?? '').toLowerCase();
  return eff.includes('cancel and prevent the effects of a minion or building');
}

export function isSorcerersMultiExhaustNumbCard(card: CardDefinition): boolean {
  const eff = (card.effects ?? '').toLowerCase();
  return eff.includes('exhaust up to 3 minions with 1 or less hp');
}

export function isUnplayableOffFactionCard(
  state: MatchState,
  player: PlayerState,
  card: CardDefinition
): boolean {
  if (card.isMpCard || card.faceState === 'HUSK' || card.faceState === 'VOID') return false;
  if (card.faction === 'Zal' || card.l0Override) return false;
  const reqTier = card.loyaltyLevel ?? 0;
  if (reqTier <= 0) return false;
  return !hasFactionAccess(player, card.faction, reqTier, undefined, state);
}

export function hasHighImpactOblivionTarget(p: PlayerState): boolean {
  for (let i = 0; i < p.oblivion.length; i++) {
    const c = p.oblivion[i];
    if (c.isMpCard) continue;
    const eff = (c.effects ?? '').toLowerCase();
    if (
      isHandBattleDamageFogCard(c) ||
      eff.includes('destroy') ||
      eff.includes('obliterate') ||
      eff.includes('deal ') ||
      eff.includes('draw 2') ||
      eff.includes('counter') ||
      (c.atk ?? 0) >= 3 ||
      analyzeSorcererMpNeeds(c).scalesWithMp
    ) {
      return true;
    }
  }
  return false;
}

export function canTempAbsorbUnitSwingBeforeRevert(
  state: MatchState,
  inst: BoardCardInstance
): boolean {
  if (state.activePlayer !== inst.controller) return false;
  if (inst.row !== 'front' || inst.exhausted || isBoardCardInactive(inst)) return false;
  return (
    state.phase === 'D' ||
    state.phase === 'G' ||
    state.phase === 'C' ||
    (state.phase === 'R' && state.players[inst.controller].extraCombatPhasesQueued > 0)
  );
}

export function hostHasPoppableFaceupMinion(inst: BoardCardInstance): boolean {
  for (let i = 0; i < inst.absorbedCards.length; i++) {
    const entry = inst.absorbedCards[i];
    if (entry.faceDownHusk) continue;
    const c = entry.card;
    if (!isMinionCard(c) || c.faceState === 'VOID' || c.faceState === 'HUSK') continue;
    if (isAbsorbPopFreeMinionCard(c)) continue;
    if ((c.effects ?? '').toLowerCase().includes('absorb all')) continue;
    return true;
  }
  return false;
}

export function isRepeatableConsumeGene(card: CardDefinition): boolean {
  return (
    hasCardGeneEffects(card) &&
    !isConsumeThreeGrowSelfDestructGene(card) &&
    /gene[^.\n]*consume\s+[1-9x]/i.test(card.effects ?? '')
  );
}

export function isMandatoryAutoConsumeGene(card: CardDefinition): boolean {
  return (
    hasCardGeneEffects(card) &&
    !isConsumeThreeGrowSelfDestructGene(card) &&
    /gene\s+[sdgcre]+\s*\(auto\)[^.\n]*consume\s+[1-9]/i.test(card.effects ?? '')
  );
}

/**
 * True ONLY for fragile / pure-Gene engine cards (e.g., Replicating Slimalgae, Failed Merge,
 * Evergrowing Dinomoss, Carnivorous Fungus) that WANT to be proactively tucked off the field
 * underneath a durable host — NEVER true for standalone on-field engines (Gene Converter,
 * Consumption Cube, Roaming Researcher, Violent Bunker, Queen Beever, Gene Vault, Bio Gel),
 * downside Front-Husk Genes (Amorphous Mass), 3-fuel self-destruct Genes (Ultimate Lifeform),
 * or >=2 ATK / >=3 HP fighters!
 */
export function isDedicatedTuckGeneCard(card: CardDefinition): boolean {
  if (!hasCardGeneEffects(card)) return false;
  if (hasEndPhaseFrontSelfHuskGene(card) || isConsumeThreeGrowSelfDestructGene(card)) {
    return false;
  }
  if ((card.atk ?? 0) >= 2) return false;
  if (card.hp !== null && card.hp >= 3) return false;
  if (card.dur !== null && card.dur >= 4) return false;

  const script = getCardScript(card);
  if (script?.hooks?.convertsAllControlledCostsToAbsorb) return false;
  const eff = (card.effects ?? '').toLowerCase();
  if (
    (eff.includes('convert') && eff.includes('gene hunters')) ||
    (eff.includes('search your deck') && eff.includes('absorb')) ||
    (eff.includes('highest stat') && eff.includes('absorb')) ||
    eff.includes('as husks') ||
    (eff.includes('create') && eff.includes('husk'))
  ) {
    return false;
  }

  const hasOnFieldActiveEngine =
    Boolean(script?.abilities && script.abilities.length > 0) || Boolean(script?.phaseAuto);
  if (!hasOnFieldActiveEngine) {
    return true;
  }
  return isMandatoryAutoConsumeGene(card) || isRepeatableConsumeGene(card);
}

/**
 * True for standalone on-field value/control/resource engines (e.g., Gene Converter, Roaming Researcher,
 * Queen Beever, Consumption Cube, Violent Bunker, Creature Launcher, Deconstructor, Collector, Recycler,
 * Pylon, Mana Battery, Immortal Mausoleum, Keep) that MUST stay on the field and never be carelessly eaten
 * as generic `PLAY_FROM_HAND_ABSORB` fodder!
 */
export function isPrimaryOnFieldEngine(card: CardDefinition, genome?: BotGenome): boolean {
  if (
    card.isMpCard ||
    card.faceState === 'HUSK' ||
    card.faceState === 'DRONE' ||
    card.faceState === 'CROWD_MEMBER' ||
    card.faceState === 'VOID'
  ) {
    return false;
  }
  if (!card.effects || card.effects.trim().length === 0) return false;
  if (isDedicatedTuckGeneCard(card)) return false;

  const script = getCardScript(card);
  if (script?.hooks?.convertsAllControlledCostsToAbsorb) return true;
  const eff = (card.effects ?? '').toLowerCase();
  if (
    (eff.includes('convert') && eff.includes('gene hunters')) ||
    (eff.includes('search your deck') && eff.includes('absorb')) ||
    (eff.includes('highest stat') && eff.includes('absorb')) ||
    eff.includes('as husks') ||
    (eff.includes('create') && eff.includes('husk')) ||
    eff.includes('would damage a building') ||
    (eff.includes('initialize') &&
      (eff.includes('draw ') || eff.includes('power') || eff.includes('drone') || eff.includes('repair')))
  ) {
    return true;
  }
  if (
    isBuildingCard(card) &&
    (Boolean(script?.abilities && script.abilities.length > 0) || Boolean(script?.phaseAuto))
  ) {
    return true;
  }
  if (genome) {
    const prior = lookupCardPrior(genome, card);
    if ((prior?.boardEngineBonus ?? 0) >= 3.5) return true;
  }
  return false;
}

export interface SorcererMpNeeds {
  /** Optimal attached MP ceiling when playing or batch-attaching */
  desired: number;
  /** Minimum fixed Drain cost (`>= 2` means attaching `1..fixedMinDrain-1` permanently bricks under SRR01!) */
  fixedMinDrain: number;
  /** True when board stats/survival scale continuously with attached MP (e.g., Immortal Construct) */
  scalesWithMp: boolean;
  /** True for Mimic-style Front-copy spells (which attach `HP - 1` MP from Hand on activation, wanting 0 pre-attached MP!) */
  isUntransformedCopySpell: boolean;
}

/**
 * Exact Sorcerers attached-MP analyzer obeying SRR01 (`ATTACH_MP_BATCH` only legal at `0` attached MP)
 * and the engine truth that non-Construct Sorcerers cards stay Active at `0` attached MP!
 */
export function analyzeSorcererMpNeeds(
  card: CardDefinition,
  options?: { isTransformedMimic?: boolean; opponentHasBuilding?: boolean }
): SorcererMpNeeds {
  const script = getCardScript(card);
  const eff = (card.effects ?? '').toLowerCase();

  const isCopySpell =
    !options?.isTransformedMimic &&
    (Boolean(
      script?.abilities?.some((a) => a.ops.some((op) => op.op === 'MIMIC_CHOOSE_FRONT_CARD'))
    ) ||
      eff.includes('choose a card with hp in any front'));
  if (isCopySpell) {
    return {
      desired: 0,
      fixedMinDrain: 0,
      scalesWithMp: false,
      isUntransformedCopySpell: true,
    };
  }

  // Conditional Building-damage Drain 1 (e.g., Deconstructor): only needs 1 MP when facing Buildings
  if (eff.includes('would damage a building')) {
    const wantBldgMp = options?.opponentHasBuilding ?? false;
    return {
      desired: wantBldgMp ? 1 : 0,
      fixedMinDrain: 0,
      scalesWithMp: false,
      isUntransformedCopySpell: false,
    };
  }

  // True MP-scaling constructs (Immortal Construct `isInactive` at 0 MP / X+1 stats, or explicit per-MP stat scaling)
  const scalesWithMp =
    Boolean(script?.hooks?.isInactive) ||
    /set\s+atk\s+and\s+hp\s+equal|for\s+each\s+(?:attached\s+)?mp|equal\s+to\s+(?:the\s+number\s+of\s+)?attached\s+mp/i.test(
      eff
    );
  const upToDrainNums = Array.from(eff.matchAll(/drain\s+up\s+to\s+(\d+)/gi)).map((m) =>
    parseInt(m[1], 10)
  );
  const fixedDrainNums = Array.from(eff.matchAll(/drain\s+(\d+)/gi)).map((m) =>
    parseInt(m[1], 10)
  );

  if (scalesWithMp) {
    return {
      desired: Math.max(5, ...upToDrainNums, ...fixedDrainNums),
      fixedMinDrain: 0,
      scalesWithMp: true,
      isUntransformedCopySpell: false,
    };
  }

  if (upToDrainNums.length > 0) {
    return {
      desired: Math.max(...upToDrainNums, ...fixedDrainNums),
      fixedMinDrain: 1,
      scalesWithMp: false,
      isUntransformedCopySpell: false,
    };
  }

  if (fixedDrainNums.length > 0) {
    return {
      desired: Math.max(...fixedDrainNums),
      fixedMinDrain: Math.min(...fixedDrainNums),
      scalesWithMp: false,
      isUntransformedCopySpell: false,
    };
  }

  // Non-Drain Sorcerers Minions, Buildings, & Spells (Assistant, Efficient Scholar, Mana Battery,
  // Puppeted Golem, Mana Leech, Starved Wraith, Overload, Regenerate) stay 100% Active at 0 attached MP!
  return {
    desired: 0,
    fixedMinDrain: 0,
    scalesWithMp: false,
    isUntransformedCopySpell: false,
  };
}

/**
 * True for one-shot self-obliterating board draw spells (e.g., Overload `S (Exh): Obliterate this card to draw 2 cards`).
 */
export function isOneShotSelfObliterateDrawSpell(card: CardDefinition): boolean {
  if (!isSpellCard(card)) return false;
  const eff = (card.effects ?? '').toLowerCase();
  return eff.includes('obliterate this card') && eff.includes('draw ');
}

/**
 * True for repeatable board `Drain K -> Draw 2` spells (e.g., Conjure `G/R (Exh): Drain 3 to draw 2 cards`).
 */
export function isBoardDrainDrawTwoSpell(card: CardDefinition): boolean {
  if (!isSpellCard(card)) return false;
  const eff = (card.effects ?? '').toLowerCase();
  return (
    eff.includes('drain') &&
    eff.includes('draw 2') &&
    !eff.includes('deal ') &&
    !eff.includes('destroy')
  );
}

/**
 * True for empty (`absorbedCards.length === 0`) 0-cost textless <=1-ATK starter bodies (e.g., Bio Gel, Fodder)
 * that serve as expendable Absorb starter fuel when no Husks are on the board yet!
 */
export function isExpendableEmptyStarterUnit(inst: BoardCardInstance): boolean {
  if (inst.absorbedCards.length > 0) return false;
  if (isPrimaryOnFieldEngine(inst.card) || hasCardGeneEffects(inst.card)) return false;
  if (inst.card.effects && inst.card.effects.trim().length > 0) return false;
  if ((inst.card.atk ?? 0) > 1 || (inst.card.hp ?? 0) > 3) return false;
  const c = parseCardCost(inst.card, 1);
  return (
    (c.kingdomLv ?? 0) === 0 &&
    c.sorcererMp === 0 &&
    c.arenaCheers === 0 &&
    c.arenaBoos === 0 &&
    c.arenaEitherCheerOrBoo === 0 &&
    c.machinePower === 0 &&
    c.reanimatorBury === 0 &&
    c.geneAbsorb === 0
  );
}

/**
 * Universal LR0 Cross-Faction Intent Checks:
 * Prevents decks that splash a 0-cost LR0 off-faction card (e.g., Opening Combatant, Inept Follower, Fodder)
 * from self-sabotaging by converting real cards into useless Crowd Members, dead MP, or Husks!
 */
export function playerWantsSorcererMp(
  state: MatchState,
  playerId: PlayerId,
  controlledBoard?: BoardCardInstance[]
): boolean {
  const p = state.players[playerId];
  if (
    (p.loyalty.Sorcerers ?? 0) >= 1 ||
    hasFactionAccess(p, 'Sorcerers', 1, 'SORCERERS_GR_DISCARD_3MP_DRAW_1', state) ||
    hasFactionAccess(p, 'Sorcerers', 1, undefined, state)
  ) {
    return true;
  }
  const declared = getDeclaredFactionCount(p);
  for (let i = 0; i < p.hand.length; i++) {
    const c = p.hand[i];
    if (c.isMpCard) continue;
    if (parseCardCost(c, declared).sorcererMp > 0) return true;
    const needs = analyzeSorcererMpNeeds(c);
    if (needs.desired > 0 || needs.scalesWithMp) return true;
  }
  const board = controlledBoard ?? collectControlledBoardCards(state, playerId);
  for (let i = 0; i < board.length; i++) {
    const b = board[i];
    const needs = analyzeSorcererMpNeeds(b.card, {
      isTransformedMimic: Boolean(b.mimicOriginalCard),
    });
    if (needs.desired > 0 || needs.scalesWithMp) return true;
  }
  return false;
}

export function playerWantsArenaCrowds(
  state: MatchState,
  playerId: PlayerId,
  controlledBoard?: BoardCardInstance[]
): boolean {
  const p = state.players[playerId];
  if ((p.loyalty.Arena ?? 0) >= 1 || hasFactionAccess(p, 'Arena', 1, undefined, state)) {
    return true;
  }
  const declared = getDeclaredFactionCount(p);
  for (let i = 0; i < p.hand.length; i++) {
    const c = p.hand[i];
    if (c.isMpCard) continue;
    const cost = parseCardCost(c, declared);
    if (cost.arenaCheers > 0 || cost.arenaBoos > 0 || cost.arenaEitherCheerOrBoo > 0) {
      return true;
    }
  }
  const board = controlledBoard ?? collectControlledBoardCards(state, playerId);
  for (let i = 0; i < board.length; i++) {
    const eff = (board[i].card.effects ?? '').toLowerCase();
    if (
      eff.includes('destroy all newly made cheers and boos') ||
      eff.includes('pay 8 cheers')
    ) {
      return true;
    }
  }
  return false;
}

export function playerWantsGeneHusks(
  state: MatchState,
  playerId: PlayerId,
  controlledBoard?: BoardCardInstance[]
): boolean {
  const p = state.players[playerId];
  if (
    (p.loyalty['Gene Hunters'] ?? 0) >= 1 ||
    hasFactionAccess(p, 'Gene Hunters', 1, undefined, state)
  ) {
    return true;
  }
  const declared = getDeclaredFactionCount(p);
  for (let i = 0; i < p.hand.length; i++) {
    const c = p.hand[i];
    if (!c.isMpCard && (parseCardCost(c, declared).geneAbsorb > 0 || hasCardGeneEffects(c))) {
      return true;
    }
  }
  const board = controlledBoard ?? collectControlledBoardCards(state, playerId);
  for (let i = 0; i < board.length; i++) {
    const b = board[i];
    if (getEffectiveHooksForInstance(b).some((h) => Boolean(h.convertsAllControlledCostsToAbsorb))) {
      return true;
    }
    if (
      hasCardGeneEffects(b.card) ||
      isTempAbsorbScalerCard(b.card) ||
      isAbsorbPopFreeMinionCard(b.card)
    ) {
      return true;
    }
    const bEff = (b.card.effects ?? '').toLowerCase();
    if (bEff.includes('search your deck') && bEff.includes('absorb')) {
      return true;
    }
    if (!areInstanceGeneEffectsSuppressed(b)) {
      const st = analyzeAbsorbedGeneStack(b);
      if (
        st.activeGeneCount > 0 ||
        st.mandatoryAutoConsumeCount > 0 ||
        st.repeatableConsumeGeneCount > 0
      ) {
        return true;
      }
    }
  }
  return false;
}

/**
 * True for 0-ATK passive Drone-sacrificing artillery buildings (e.g., 0/4 Drone Cannon) that deal 0 damage
 * once the opponent's 1/1 Drones and Collectors are cleared!
 */
export function isDroneDependentPassiveCannon(inst: BoardCardInstance): boolean {
  if ((inst.card.atk ?? 0) > 0 || (inst.currentAtk ?? 0) > 0) return false;
  const eff = (inst.card.effects ?? '');
  return /destroy\s+(?:1|a|an|one)(?:\s+of\s+your)?\s+drone/i.test(eff);
}

/**
 * True for high-priority Initialize resource/draw/spawner engines (e.g., 0/2 Collector `+3P & Draw 1`, Recycler, Pylon)
 * — explicitly excluding passive Drone-consuming cannons!
 */
export function isHighPriorityInitializeEngine(inst: BoardCardInstance): boolean {
  if (isBoardCardInactive(inst) || inst.effectsDisabled) return false;
  if (isDroneDependentPassiveCannon(inst)) return false;
  const eff = (inst.card.effects ?? '').toLowerCase();
  return (
    eff.includes('initialize') &&
    (eff.includes('draw ') || eff.includes('power') || eff.includes('drone'))
  );
}

export function isSelfFuelingGeneHost(inst: BoardCardInstance): boolean {
  if (inst.effectsDisabled || isBoardCardInactive(inst)) return false;
  if (/[se]\s*\(auto\)[^.\n]*absorb/i.test(inst.card.effects ?? '')) return true;
  if (areInstanceGeneEffectsSuppressed(inst)) return false;
  for (let i = 0; i < inst.absorbedCards.length; i++) {
    const entry = inst.absorbedCards[i];
    if (entry.faceDownHusk) continue;
    if (/[se]\s*\(auto\)[^.\n]*absorb/i.test(entry.card.effects ?? '')) return true;
  }
  return false;
}

export interface GeneStarterHuskPlan {
  wantedStarters: number;
  expendableBoardStarters: number;
  freeHandStarters: number;
  handHusks: number;
}

/**
 * Computes how many starter Absorb units (0..2) a Gene Hunters player needs to bridge via
 * `GENE_GR_HAND_TO_HUSK -> PLAY_FROM_HAND(Husk)` on Turns 1-3 to unlock A1 or A2 opening engines
 * (e.g., landing Turn-1 Replicating Slimalgae / Queen Beever / Roaming Researcher / Gene Converter
 * across a 5-ply 2-Husk chain when holding 0 free starters!).
 */
export function computeGeneStarterHuskTarget(
  state: MatchState,
  playerId: PlayerId,
  controlledBoard?: BoardCardInstance[]
): GeneStarterHuskPlan {
  const p = state.players[playerId];
  const board = controlledBoard ?? collectControlledBoardCards(state, playerId);
  if (!playerWantsGeneHusks(state, playerId, board)) {
    return { wantedStarters: 0, expendableBoardStarters: 0, freeHandStarters: 0, handHusks: 0 };
  }

  let expendableBoardStarters = 0;
  for (let i = 0; i < board.length; i++) {
    const b = board[i];
    if (
      b.card.faceState === 'HUSK' ||
      b.card.faceState === 'DRONE' ||
      isExpendableEmptyStarterUnit(b)
    ) {
      expendableBoardStarters += getAbsorbableUnitCountForInstance(b);
    }
  }

  const declared = getDeclaredFactionCount(p);
  let handHusks = 0;
  let realNonHusk = 0;
  let freeHandStarters = 0;
  let absorbCardCount = 0;
  let minNonScoopAbsorb = 99;
  let hasPriorityA2Engine = false;

  for (let i = 0; i < p.hand.length; i++) {
    const c = p.hand[i];
    if (c.isMpCard) continue;
    if (c.faceState === 'HUSK') {
      handHusks += 1;
      continue;
    }
    realNonHusk += 1;
    const cost = parseCardCost(c, declared);
    const totalNonAbsCost =
      (cost.kingdomLv ?? 0) +
      cost.sorcererMp +
      cost.arenaCheers +
      cost.arenaBoos +
      cost.arenaEitherCheerOrBoo +
      cost.machinePower +
      cost.reanimatorBury;
    if (cost.geneAbsorb === 0 && totalNonAbsCost === 0 && (isMinionCard(c) || isBuildingCard(c))) {
      freeHandStarters += 1;
    } else if (cost.geneAbsorb > 0) {
      absorbCardCount += 1;
      const eff = (c.effects ?? '').toLowerCase();
      if (!eff.includes('absorb all') && cost.geneAbsorb < minNonScoopAbsorb) {
        minNonScoopAbsorb = cost.geneAbsorb;
      }
      if (
        cost.geneAbsorb === 2 &&
        (isMandatoryAutoConsumeGene(c) ||
          isPrimaryOnFieldEngine(c) ||
          eff.includes('draw ') ||
          eff.includes('search your deck') ||
          eff.includes('as husks'))
      ) {
        hasPriorityA2Engine = true;
      }
    }
  }

  const openSlots =
    countOpenRegularSlots(state, playerId, 'front') +
    countOpenRegularSlots(state, playerId, 'back');
  const handMp = getHandMpCardsCount(p);
  const minKeepMp = hasFactionAccess(p, 'Sorcerers', 3, undefined, state) ? 3 : 2;
  const surplusMpForHusk = openSlots > 0 ? Math.max(0, handMp - minKeepMp) : 0;

  const totalAvailCards = realNonHusk + handHusks + surplusMpForHusk;
  let wantedStarters = 0;
  if (absorbCardCount > 0 && openSlots > 0) {
    if (
      minNonScoopAbsorb >= 2 &&
      totalAvailCards >= 3 &&
      freeHandStarters < 2
    ) {
      // All playable non-scoop cards require A2+: bridge all the way to 2 starters!
      wantedStarters = 2;
    } else if (
      hasPriorityA2Engine &&
      totalAvailCards >= 4 &&
      freeHandStarters < 2
    ) {
      // Holding a signature A2 engine (Slimalgae / Queen Beever / Researcher / Converter) with >= 4 cards:
      // bridge to 2 starters so Turn 1 lands the A2 engine!
      wantedStarters = 2;
    } else if (
      absorbCardCount >= 2 &&
      totalAvailCards >= 3 &&
      freeHandStarters === 0
    ) {
      wantedStarters = 1;
    }
  }
  wantedStarters = Math.min(wantedStarters, expendableBoardStarters + handHusks + openSlots);

  return {
    wantedStarters,
    expendableBoardStarters,
    freeHandStarters,
    handHusks,
  };
}

export interface AbsorbedGeneStackAnalysis {
  activeGeneCount: number;
  repeatableConsumeGeneCount: number;
  mandatoryAutoConsumeCount: number;
  consumeThreeGrowGeneCount: number;
  hasFrontSelfHuskGene: boolean;
  huskFuelCount: number;
  safeFuelBuffer: number;
}

/**
 * Inspects an instance's `absorbedCards` using the exact engine `consumeAttachedCards` FIFO rule:
 * facedown Husks are ALWAYS consumed first regardless of index, while face-up non-Gene cards
 * buffer a Gene engine only when positioned at an earlier index than the first Gene card.
 */
export function analyzeAbsorbedGeneStack(inst: BoardCardInstance): AbsorbedGeneStackAnalysis {
  let activeGeneCount = 0;
  let repeatableConsumeGeneCount = 0;
  let mandatoryAutoConsumeCount = 0;
  let consumeThreeGrowGeneCount = 0;
  let hasFrontSelfHuskGene = false;
  let huskFuelCount = 0;
  let firstGeneIdx = -1;

  for (let i = 0; i < inst.absorbedCards.length; i++) {
    const entry = inst.absorbedCards[i];
    if (entry.faceDownHusk) {
      huskFuelCount += 1;
      continue;
    }
    const isGene = Boolean(entry.allEffectsAsGene) || hasCardGeneEffects(entry.card);
    if (isGene) {
      if (firstGeneIdx === -1) firstGeneIdx = i;
      activeGeneCount += 1;
      if (isRepeatableConsumeGene(entry.card)) repeatableConsumeGeneCount += 1;
      if (isMandatoryAutoConsumeGene(entry.card)) mandatoryAutoConsumeCount += 1;
      if (isConsumeThreeGrowSelfDestructGene(entry.card)) consumeThreeGrowGeneCount += 1;
      if (hasEndPhaseFrontSelfHuskGene(entry.card)) hasFrontSelfHuskGene = true;
    }
  }

  let precedingNonGeneFuelCount = 0;
  if (firstGeneIdx > 0) {
    for (let i = 0; i < firstGeneIdx; i++) {
      const entry = inst.absorbedCards[i];
      if (!entry.faceDownHusk) {
        precedingNonGeneFuelCount += 1;
      }
    }
  }

  return {
    activeGeneCount,
    repeatableConsumeGeneCount,
    mandatoryAutoConsumeCount,
    consumeThreeGrowGeneCount,
    hasFrontSelfHuskGene,
    huskFuelCount,
    safeFuelBuffer: huskFuelCount + precedingNonGeneFuelCount,
  };
}

export function isGeneHostVulnerable(inst: BoardCardInstance): boolean {
  const effHp = getEffectiveBoardHp(inst);
  if (inst.currentDur !== null && inst.currentDur <= 1 && !isSelfFuelingGeneHost(inst)) {
    return true;
  }
  const eff = (inst.card.effects ?? '').toLowerCase();
  const hasArmorReduction =
    !inst.effectsDisabled &&
    (eff.includes('less damage') || eff.includes('reduce all damage'));
  if (inst.row === 'front' && effHp !== null && (hasArmorReduction ? effHp <= 1 : effHp <= 2)) {
    return true;
  }
  return false;
}

/**
 * Scores how suitable `inst` is to serve as a long-lived Gene host.
 * Strongly rejects Gene-suppressed hosts (Husks, Inactive units, Gene Wrangler, un-enabled Latent Potential)
 * and prefers high-HP/damage-reducing Front tanks or protected Back-row hosts with healthy DUR/HP.
 */
export function scoreGeneHostSuitability(
  state: MatchState,
  playerId: PlayerId,
  inst: BoardCardInstance
): number {
  if (areInstanceGeneEffectsSuppressed(inst)) return -95;
  const effHp = getEffectiveBoardHp(inst);
  const dur = inst.currentDur;
  const selfFuel = isSelfFuelingGeneHost(inst);
  if (dur !== null && dur <= 1 && !selfFuel) return -32;

  const p = state.players[playerId];
  const hasFrontCover = p.frontSlots.some(
    (s) =>
      s !== null &&
      s.instanceId !== inst.instanceId &&
      !isBoardCardInactive(s) &&
      (getEffectiveBoardHp(s) ?? 0) > 0
  );
  const eff = (inst.card.effects ?? '').toLowerCase();
  const hasDmgReduction =
    !inst.effectsDisabled &&
    (eff.includes('less damage') || eff.includes('reduce all damage') || eff.includes('prevent'));

  let score = 0;
  if (inst.row === 'back') {
    score += 18 + (hasFrontCover ? 10 : 2);
    score += Math.min(effHp ?? 3, 6) * 2.4;
    if (dur !== null) {
      score += Math.min(dur, 5) * 2.2;
    } else {
      score += 6;
    }
  } else {
    // Front row: want high-HP or damage-reducing tanks (0/6 Rotting Refuse, 1/4 Gene Purger, 3/2 armored Raptortoise, 1/3 Cacupine)
    if (effHp !== null && effHp <= 1) {
      score -= 14;
    } else if (effHp === 2 && !hasDmgReduction) {
      score -= 10;
    } else {
      score += 12 + Math.min(effHp ?? 3, 8) * 3.4;
    }
    if (dur !== null && dur <= 2 && !selfFuel) {
      score -= 8;
    }
  }
  if (hasDmgReduction) score += 11;
  if (selfFuel) score += 6;
  return score;
}

/**
 * Checks whether an Arena player can reach `(reqC, reqB, reqEither)` on the current turn using
 * existing pooled Cheers/Boos, unexhausted Crowd Members, active Cheer<->Boo replacement hooks,
 * and remaining 2:1 `ARENA_GR_*` conversions (`1/turn` at LR0-1, `2/turn` at L2+).
 */
export function canReachArenaCostThisTurn(
  state: MatchState,
  player: PlayerState,
  controlledBoard: BoardCardInstance[],
  readyCrowds: number,
  reqC: number,
  reqB: number,
  reqEither: number
): boolean {
  if (reqC <= 0 && reqB <= 0 && reqEither <= 0) return false;

  const cheers = Math.max(0, player.resources.arenaCheers);
  const boos = Math.max(0, player.resources.arenaBoos);
  const arTier = getEffectiveFactionTier(player, 'Arena', state) ?? 0;
  const maxConv = hasFactionAccess(player, 'Arena', 0, undefined, state)
    ? arTier >= 2
      ? 2
      : 1
    : 0;
  const usedConv =
    (player.optUsed['ARENA_GR_BOOS_TO_CHEER'] ?? 0) +
    (player.optUsed['ARENA_GR_CHEERS_TO_BOO'] ?? 0);
  const canConvertNow =
    !state.replyChain.active &&
    state.players[state.activePlayer] === player &&
    (state.phase === 'G' || state.phase === 'R');
  const remConv = canConvertNow ? Math.max(0, maxConv - usedConv) : 0;

  let boosBecomeCheers = false;
  let cheersBecomeBoos = false;
  for (let i = 0; i < controlledBoard.length; i++) {
    const b = controlledBoard[i];
    if (isBoardCardInactive(b) || b.effectsDisabled) continue;
    const eff = (b.card.effects ?? '').toLowerCase();
    if (eff.includes('newly created boos will now become cheers')) boosBecomeCheers = true;
    if (eff.includes('newly created cheers will now become boos')) cheersBecomeBoos = true;
  }

  const maxDirectCheers = cheers + (cheersBecomeBoos ? 0 : readyCrowds);
  const convToCheers = Math.min(
    remConv,
    Math.floor((boos + (cheersBecomeBoos ? readyCrowds : 0)) / 2)
  );
  const maxCheers = maxDirectCheers + convToCheers;

  const maxDirectBoos = boos + (boosBecomeCheers ? 0 : readyCrowds);
  const convToBoos = Math.min(
    remConv,
    Math.floor((cheers + (boosBecomeCheers ? readyCrowds : 0)) / 2)
  );
  const maxBoos = maxDirectBoos + convToBoos;

  if (reqEither > 0 && reqC === 0 && reqB === 0) {
    return maxCheers >= reqEither || maxBoos >= reqEither;
  }
  if (reqB === 0) return maxCheers >= reqC + reqEither;
  if (reqC === 0) return maxBoos >= reqB + reqEither;
  return (
    maxCheers >= reqC &&
    maxBoos >= reqB &&
    cheers + boos + readyCrowds >= reqC + reqB + reqEither
  );
}

export interface ArenaFrontCapInfo {
  arenaCap: number | null;
  activeArenaFront: number;
  openArenaFront: number;
}

export function getArenaActiveFrontSlotInfo(
  state: MatchState,
  playerId: PlayerId
): ArenaFrontCapInfo {
  const p = state.players[playerId];
  const arTier = getEffectiveFactionTier(p, 'Arena', state);
  const arenaCap = arTier === null ? null : arTier >= 3 ? 3 : 1;
  let activeArenaFront = 0;
  for (let i = 0; i < p.frontSlots.length; i++) {
    const slot = p.frontSlots[i];
    if (
      slot !== null &&
      slot.controller === playerId &&
      !isBoardCardInactive(slot) &&
      instHasFaction(slot, 'Arena') &&
      !slot.customFlags?.ignoreFrontCap
    ) {
      activeArenaFront += 1;
    }
  }
  return {
    arenaCap,
    activeArenaFront,
    openArenaFront: arenaCap === null ? 5 : Math.max(0, arenaCap - activeArenaFront),
  };
}

export interface DesiredArenaCrowdTarget {
  desiredCrowds: number;
  maxUsefulCrowds: number;
  maxArenaCost: number;
  hasTwelveBooApex: boolean;
  hasEightCostPayoff: boolean;
  hasSixCostPayoff: boolean;
}

/**
 * Dynamic curve-driven Crowd Member target:
 * Inspects our OWN remaining hand + deck multiset (unordered, zero top-deck peeking!)
 * so ultra-low-curve Agro stops at 2-3 Crowds while 8C Legends scale to 6-7 and
 * 12B double-Dinosaur shells scale smoothly up to 8-10 Crowds!
 */
export function computeDesiredArenaCrowdTarget(
  state: MatchState,
  playerId: PlayerId,
  genome: BotGenome = GUIDELINE_GENOME,
  matchup?: MatchupContext
): DesiredArenaCrowdTarget {
  const p = state.players[playerId];
  const declared = getDeclaredFactionCount(p);
  let maxArenaCost = 0;
  let apexTwelveCount = 0;
  let eightCostCount = 0;
  let sixCostCount = 0;

  const inspectCard = (c: CardDefinition) => {
    if (c.isMpCard || c.faceState === 'VOID') return;
    const base = c.originalFace ?? c;
    const parsed = parseCardCost(base, declared);
    const singleMax = Math.max(
      parsed.arenaCheers,
      parsed.arenaBoos,
      parsed.arenaEitherCheerOrBoo
    );
    if (singleMax > maxArenaCost) maxArenaCost = singleMax;
    if (singleMax >= 10) apexTwelveCount += 1;
    else if (singleMax >= 8) eightCostCount += 1;
    else if (singleMax >= 5) sixCostCount += 1;
  };

  for (let i = 0; i < p.hand.length; i++) inspectCard(p.hand[i]);
  for (let i = 0; i < p.deck.length; i++) inspectCard(p.deck[i]);

  const isSelfPerspective = matchup !== undefined && state.activePlayer === playerId;
  const isBlitzCrowd =
    (isSelfPerspective && matchup.selfProfile.crowdBuildStyle === 'BLITZ_LOW') ||
    (!isSelfPerspective && matchup?.oppProfile.crowdBuildStyle === 'BLITZ_LOW');

  let desiredCrowds: number;
  let maxUsefulCrowds: number;

  if (apexTwelveCount > 0) {
    desiredCrowds = apexTwelveCount >= 2 ? 8 : 7;
    maxUsefulCrowds = 10;
  } else if (eightCostCount > 0) {
    desiredCrowds = 6;
    maxUsefulCrowds = 8;
  } else if (sixCostCount > 0) {
    desiredCrowds = 5;
    maxUsefulCrowds = 6;
  } else if (isBlitzCrowd || maxArenaCost <= 3) {
    const baseBlitz = Math.max(2, Math.min(3, Math.round(genome.weights.arenaBlitzCrowdCap)));
    desiredCrowds = maxArenaCost <= 2 ? 2 : baseBlitz;
    maxUsefulCrowds = desiredCrowds + 1;
  } else {
    desiredCrowds = 3;
    maxUsefulCrowds = 4;
  }

  return {
    desiredCrowds,
    maxUsefulCrowds,
    maxArenaCost,
    hasTwelveBooApex: apexTwelveCount > 0,
    hasEightCostPayoff: eightCostCount > 0,
    hasSixCostPayoff: sixCostCount > 0,
  };
}

export interface IncomingOpponentTurnArenaProjection {
  expectedBoos: number;
  expectedCheers: number;
}

/**
 * Projects incoming Boos and Cheers likely to be earned during the opponent's upcoming turn:
 * - Passive opponent-phase Boo generators (`+1 Boo` at opponent Start & `+1 Boo` at opponent End)
 * - Vulnerable Front defenders (`1-3 HP`) facing ready/unexhausting opponent Front attackers
 * - Clown leave-field replacement (`+1 Cheer` instead of Boo)
 * - Active multi-DUR mood conversion spells (`DUR >= 2` survives our End phase into opponent's turn!)
 */
export function estimateIncomingOpponentTurnArenaResources(
  state: MatchState,
  playerId: PlayerId,
  controlledBoard?: BoardCardInstance[]
): IncomingOpponentTurnArenaProjection {
  const p = state.players[playerId];
  if (!hasFactionAccess(p, 'Arena', 1, undefined, state)) {
    return { expectedBoos: 0, expectedCheers: 0 };
  }
  const board = controlledBoard ?? collectControlledBoardCards(state, playerId);
  const opp = otherPlayer(playerId);
  const oppP = state.players[opp];

  let boosBecomeCheersNextTurn = false;
  let cheersBecomeBoosNextTurn = false;
  let passiveOppTurnBoos = 0;

  const frontDefenders: Array<{ hp: number; isClown: boolean }> = [];
  for (let i = 0; i < board.length; i++) {
    const b = board[i];
    if (isBoardCardInactive(b)) continue;
    if (!b.effectsDisabled) {
      const eff = (b.card.effects ?? '').toLowerCase();
      const survivesToOppTurn =
        state.activePlayer !== playerId || b.currentDur === null || b.currentDur >= 2;
      if (survivesToOppTurn) {
        if (eff.includes('newly created boos will now become cheers')) {
          boosBecomeCheersNextTurn = true;
        }
        if (eff.includes('newly created cheers will now become boos')) {
          cheersBecomeBoosNextTurn = true;
        }
      }
      if (eff.includes("opponent's start phase, gain 1 boo")) {
        passiveOppTurnBoos += 2;
      }
    }
    if (b.row === 'front' && !isCrowdMember(b)) {
      const hp = getEffectiveBoardHp(b);
      if (hp !== null && hp > 0) {
        frontDefenders.push({ hp, isClown: Boolean(b.customFlags?.isClown) });
      }
    }
  }

  let oppAtkPool = 0;
  let oppAttackers = 0;
  for (let i = 0; i < oppP.frontSlots.length; i++) {
    const ob = oppP.frontSlots[i];
    if (!ob || isBoardCardInactive(ob)) continue;
    const atk = getEffectiveBoardAtk(state, opp, ob) ?? 0;
    if (atk > 0) {
      oppAtkPool += atk;
      oppAttackers += 1;
    }
  }

  // Sort weakest Front blockers first to estimate conservative opponent Combat kills
  frontDefenders.sort((a, b) => a.hp - b.hp);
  let rawDeathBoos = 0;
  let rawDeathCheers = 0;
  let remAtk = oppAtkPool;
  let remSwings = oppAttackers;
  for (let i = 0; i < frontDefenders.length && remSwings > 0 && remAtk > 0; i++) {
    const def = frontDefenders[i];
    if (def.hp <= remAtk && def.hp <= 4) {
      if (def.isClown) rawDeathCheers += 1;
      else rawDeathBoos += 1;
      remAtk -= def.hp;
      remSwings -= 1;
    }
  }

  let totalBoos = passiveOppTurnBoos + Math.min(3, rawDeathBoos);
  let totalCheers = Math.min(3, rawDeathCheers);

  if (boosBecomeCheersNextTurn) {
    totalCheers += totalBoos;
    totalBoos = 0;
  } else if (cheersBecomeBoosNextTurn) {
    totalBoos += totalCheers;
    totalCheers = 0;
  }

  return {
    expectedBoos: Math.min(4, totalBoos),
    expectedCheers: Math.min(4, totalCheers),
  };
}

export interface ArenaTurnSpendStatus {
  canSpendAny: boolean;
  canSpendCheer: boolean;
  canSpendBoo: boolean;
  hasCrowdFueledScaler: boolean;
  hasLiveHighCheerBombNow: boolean;
  hasLiveHighBooBombNow: boolean;
  bestLiveBombReq: number;
  bestLiveBombColor: 'CHEER' | 'BOO' | null;
  maxSingleCheerReqNow: number;
  maxSingleBooReqNow: number;
  reservedFloatCrowds: number;
  nextTurnBombResource: 'CHEER' | 'BOO' | null;
  readyCrowds: number;
}

export function isSelfFieldWipeOnPlayCard(card: CardDefinition): boolean {
  const eff = (card.effects ?? '').toLowerCase();
  if (
    eff.includes('destroy all cards on your field') ||
    eff.includes('destroy all other cards on your field')
  ) {
    return true;
  }
  const script = getCardScript(card);
  return Boolean(script?.onPlay?.some((o) => o.op === 'DESTROY_ALL_OWN_BOARD'));
}

/**
 * Prevents playing a `"destroy all [other] cards on your field"` card FROM HAND when we already
 * control an active `>= 6 ATK` Front boss backed by live Crowd reserves (`>= 5` Crowds) or
 * another Front attacker (`>= 2 ATK`), or `>= 2` active `>= 6 ATK` Front bosses, unless an
 * opponent's Front board threatens unavoidable immediate lethal through our current Front wall.
 */
export function shouldBlockHandSelfFieldWipe(
  state: MatchState,
  playerId: PlayerId,
  card: CardDefinition,
  controlledBoard?: BoardCardInstance[]
): boolean {
  if (!isSelfFieldWipeOnPlayCard(card)) return false;
  const p = state.players[playerId];
  const board = controlledBoard ?? collectControlledBoardCards(state, playerId);

  let activeBossCount = 0;
  let primaryBossId: string | null = null;
  let ownCrowdCount = 0;
  let survivingFrontHpAfterWipe = card.hp ?? 0;
  let currentFrontHpSum = 0;

  for (let i = 0; i < board.length; i++) {
    const b = board[i];
    if (isCrowdMember(b)) {
      ownCrowdCount += 1;
      continue;
    }
    if (b.row === 'front' && !isBoardCardInactive(b)) {
      const bAtk = getEffectiveBoardAtk(state, playerId, b) ?? 0;
      const bHp = Math.max(0, getEffectiveBoardHp(b) ?? 0);
      currentFrontHpSum += bHp;
      const hooks = getEffectiveHooksForInstance(b);
      if (hooks.some((h) => h.immuneToDestroyEffects || h.immuneToAllCardEffects)) {
        survivingFrontHpAfterWipe += bHp;
      }
      if (bAtk >= 6) {
        activeBossCount += 1;
        if (primaryBossId === null) primaryBossId = b.instanceId;
      }
    }
  }

  if (activeBossCount === 0) return false;

  let otherControlledFrontAtk = 0;
  for (let i = 0; i < board.length; i++) {
    const b = board[i];
    if (
      b.row === 'front' &&
      !isBoardCardInactive(b) &&
      b.instanceId !== primaryBossId &&
      !b.customFlags?.isClown
    ) {
      otherControlledFrontAtk += getEffectiveBoardAtk(state, playerId, b) ?? 0;
    }
  }

  const wouldSelfWipeValue =
    activeBossCount >= 2 ||
    ownCrowdCount >= 5 ||
    otherControlledFrontAtk >= 2 ||
    (state.phase === 'R' && (p.extraCombatPhasesQueued ?? 0) === 0 && ownCrowdCount >= 2);
  if (!wouldSelfWipeValue) return false;

  const opp = otherPlayer(playerId);
  const oppP = state.players[opp];
  let oppFrontAttackers = 0;
  let oppFrontAtkSum = 0;
  for (let i = 0; i < oppP.frontSlots.length; i++) {
    const ob = oppP.frontSlots[i];
    if (!ob || isBoardCardInactive(ob)) continue;
    const oAtk = getEffectiveBoardAtk(state, opp, ob) ?? 0;
    if (oAtk > 0) {
      oppFrontAttackers += 1;
      oppFrontAtkSum += oAtk;
    }
  }
  const incomingBreaksCurrentWallForLethal =
    !p.preventBattleDamageUntilStart &&
    oppFrontAttackers >= 2 &&
    oppFrontAtkSum >= currentFrontHpSum + p.life;
  if (incomingBreaksCurrentWallForLethal && survivingFrontHpAfterWipe > currentFrontHpSum) {
    return false;
  }

  return true;
}

/**
 * Ranks Discard pile candidates for `PLAY_CROWD_MEMBERS_FROM_DISCARD` so high-impact Front/Any
 * Minion Headline bombs are ALWAYS placed into the Crowd row first (ready to flip via
 * `ARENA_D_HEADLINE` or free Headline effects), while non-minion fog/recursion spells stay in
 * Discard when `discard.length > maxTargets`.
 */
export function scoreDiscardToCrowdCandidate(
  card: CardDefinition,
  declaredFactionCount = 1
): number {
  if (card.isMpCard || card.faceState === 'VOID') return -50;
  const base = card.originalFace ?? card;
  const eff = (base.effects ?? '').toLowerCase();
  if (isMinionCard(base) && (base.region === 'Front' || base.region === 'Any')) {
    if (eff.includes('1 or less hp') && eff.includes('destroy 3')) {
      return 30;
    }
    if (isArenaSoloStageMinion(base)) {
      return 40;
    }
    const pc = parseCardCost(base, declaredFactionCount);
    const arenaReq = pc.arenaCheers + pc.arenaBoos + pc.arenaEitherCheerOrBoo;
    const atk = base.atk ?? 0;
    const hp = base.hp ?? 0;
    if (isArenaSelfWipeCrowdRefillFinisher(base)) {
      return 96 + atk * 2;
    }
    if (eff.includes('headline 1 for free')) {
      return 92 + atk * 2;
    }
    if (arenaReq >= 6 || atk >= 5) {
      return 74 + arenaReq * 2 + atk * 2 + hp;
    }
    return 46 + atk * 2.5 + hp + arenaReq;
  }
  if (isMinionCard(base)) {
    return 32 + (base.hp ?? 0);
  }
  if (
    isBattleBlockingCombatFogCard(base) ||
    (eff.includes('1/1 minions') && eff.includes('from your discard')) ||
    (base.effects ?? '').includes('(Dis)')
  ) {
    return 16;
  }
  return 24;
}

export function isArenaHandCardSpendableThisTurn(
  state: MatchState,
  playerId: PlayerId,
  card: CardDefinition,
  controlledBoard?: BoardCardInstance[],
  dangerHpThreshold = 4
): boolean {
  if (card.isMpCard || card.faceState === 'VOID') return false;
  const p = state.players[playerId];
  if (isUnplayableOffFactionCard(state, p, card)) return false;
  const board = controlledBoard ?? collectControlledBoardCards(state, playerId);
  const eff = (card.effects ?? '').toLowerCase();

  const hasActiveSoloStage = board.some(
    (b) => !isBoardCardInactive(b) && !b.effectsDisabled && isArenaSoloStageMinion(b.card)
  );
  if (hasActiveSoloStage && isMinionCard(card)) {
    return false;
  }

  if (isArenaExtraCombatSpell(card) && (state.activePlayer !== playerId || state.phase !== 'R')) {
    return false;
  }

  // During our own Combat phase (`C`), non-Combat-playable cards cannot be cast until Regroup (`R`),
  // so do not pre-tap Crowd Members mid-Combat before seeing actual battle outcomes & Cheer/Boo gains!
  if (
    state.activePlayer === playerId &&
    state.phase === 'C' &&
    !isCardCombatPlayable(card) &&
    !(state.replyChain.active && isCardRepliable(card))
  ) {
    return false;
  }

  // Discard-Clown summoner gate: do not tap Crowds to cast `Send in the Clowns` on 0-1 discard cards
  // unless 1 emergency Clown prevents opponent's board lethal on an empty Front!
  if (eff.includes('1/1 minions') && eff.includes('from your discard')) {
    const nonVoidDisc = p.discard.filter((dc) => dc.faceState !== 'VOID').length;
    if (nonVoidDisc === 0) return false;
    if (nonVoidDisc === 1) {
      const opp = otherPlayer(playerId);
      const oppAtk = state.players[opp].frontSlots.reduce(
        (sum, s) => sum + (s && !isBoardCardInactive(s) ? (getEffectiveBoardAtk(state, opp, s) ?? 0) : 0),
        0
      );
      const hasFrontBlocker = p.frontSlots.some(
        (s) => s !== null && !isBoardCardInactive(s) && (getEffectiveBoardHp(s) ?? 0) > 0
      );
      if (hasFrontBlocker || oppAtk < p.life) return false;
    }
  }

  // 1-HP multi-destroy sweeper (`Maneater`): do not tap Crowds for it when opponent has <= 1 target
  // and we would be forced to destroy our own minion/Crowd Member!
  if (eff.includes('1 or less hp') && eff.includes('destroy 3')) {
    const opp = otherPlayer(playerId);
    const oppP = state.players[opp];
    const oppLowHp = [...oppP.frontSlots, ...oppP.backSlots].filter(
      (b) => b !== null && getEffectiveBoardHp(b) !== null && (getEffectiveBoardHp(b) ?? 99) <= 1
    ).length;
    const ownNonClownMinions = board.filter(
      (b) => isMinionCard(b.card) && !b.customFlags?.isClown
    ).length;
    const ownClowns = board.filter((b) => Boolean(b.customFlags?.isClown)).length;
    if (oppLowHp === 0 && ownNonClownMinions > 0 && ownClowns === 0) return false;
    if (oppLowHp === 1 && ownNonClownMinions > 0 && ownClowns === 0) return false;
  }

  if (shouldBlockHandSelfFieldWipe(state, playerId, card, board)) {
    return false;
  }

  if (eff.includes('skip to your regroup phase') && state.activePlayer === playerId && state.phase === 'G') {
    const opp = otherPlayer(playerId);
    const oppP = state.players[opp];
    const isTurn1GoingFirstEmptyOpp =
      state.turnNumber === 1 &&
      state.firstPlayer === playerId &&
      [...oppP.frontSlots, ...oppP.backSlots].every((b) => b === null);
    if (!isTurn1GoingFirstEmptyOpp) {
      return false;
    }
  }

  if (isBattleBlockingCombatFogCard(card)) {
    if (state.activePlayer === playerId) {
      if (state.phase !== 'C') return false;
      const hasReadyAttacker = p.frontSlots.some(
        (b) =>
          b !== null &&
          !b.exhausted &&
          !isBoardCardInactive(b) &&
          (getEffectiveBoardAtk(state, playerId, b) ?? 0) > 0
      );
      if (hasReadyAttacker || p.life > dangerHpThreshold) return false;
    }
  }

  if (isBattleKillerOnlyBuffCard(card)) {
    const hasFriendlyLiveKiller = p.destroyedInBattleInstanceIdsThisTurn.some((id) =>
      board.some((b) => b.instanceId === id && !isBoardCardInactive(b))
    );
    if (!hasFriendlyLiveKiller) return false;
  }

  // Only gate on open row slots & Arena Front cap during Group / Regroup deployment phases!
  if (state.phase === 'G' || state.phase === 'R') {
    const frontInfo = getArenaActiveFrontSlotInfo(state, playerId);
    const blockedByArenaFrontCap =
      cardHasFaction(card, 'Arena') &&
      !doesCardIgnoreSlotLimit(card, 'front') &&
      frontInfo.arenaCap !== null &&
      frontInfo.activeArenaFront >= frontInfo.arenaCap;
    const canFront =
      (card.region === 'Front' || card.region === 'Any') &&
      !blockedByArenaFrontCap &&
      (countOpenBoardSlotsForRow(state, playerId, 'front') > 0 ||
        doesCardIgnoreSlotLimit(card, 'front'));
    const canBack =
      (card.region === 'Back' || card.region === 'Any') &&
      (countOpenBoardSlotsForRow(state, playerId, 'back') > 0 ||
        doesCardIgnoreSlotLimit(card, 'back'));
    if (!canFront && !canBack) return false;
  }

  return true;
}

export function evaluateArenaConversionRule(
  state: MatchState,
  playerId: PlayerId,
  ruleId: 'ARENA_GR_BOOS_TO_CHEER' | 'ARENA_GR_CHEERS_TO_BOO',
  dangerHpThreshold = 4
): { preScore: number; rolloutDelta: number } {
  const p = state.players[playerId];
  const board = collectControlledBoardCards(state, playerId);
  let boosBecomeCheers = false;
  let cheersBecomeBoos = false;
  let destroysNewResources = false;
  for (let i = 0; i < board.length; i++) {
    const b = board[i];
    if (isBoardCardInactive(b) || b.effectsDisabled) continue;
    const eff = (b.card.effects ?? '').toLowerCase();
    if (eff.includes('newly created boos will now become cheers')) boosBecomeCheers = true;
    if (eff.includes('newly created cheers will now become boos')) cheersBecomeBoos = true;
    if (eff.includes('destroy all newly made cheers and boos')) destroysNewResources = true;
  }

  // Hard guard against 2:1 self-burn into active mood-replacement / resource-destruction hooks!
  if (ruleId === 'ARENA_GR_CHEERS_TO_BOO' && boosBecomeCheers) {
    return { preScore: -95, rolloutDelta: -22.0 };
  }
  if (ruleId === 'ARENA_GR_BOOS_TO_CHEER' && cheersBecomeBoos) {
    return { preScore: -95, rolloutDelta: -22.0 };
  }
  if (destroysNewResources) {
    return { preScore: -65, rolloutDelta: -15.0 };
  }

  const destColor: 'CHEER' | 'BOO' = ruleId === 'ARENA_GR_BOOS_TO_CHEER' ? 'CHEER' : 'BOO';
  const cheers = Math.max(0, p.resources.arenaCheers);
  const boos = Math.max(0, p.resources.arenaBoos);

  if (state.activePlayer !== playerId) {
    const tapPlan = scoreOpponentTurnArenaCrowdResource(state, playerId);
    if (tapPlan.preferred !== destColor) {
      return { preScore: -55, rolloutDelta: -12.0 };
    }
    const declared = getDeclaredFactionCount(p);
    let srcDemand = 0;
    for (let i = 0; i < p.hand.length; i++) {
      const hc = p.hand[i];
      if (hc.isMpCard) continue;
      const pc = parseCardCost(hc, declared);
      srcDemand += destColor === 'CHEER' ? pc.arenaBoos : pc.arenaCheers;
    }
    if (srcDemand === 0 && (destColor === 'CHEER' ? boos : cheers) >= 4) {
      return { preScore: 30, rolloutDelta: 2.5 };
    }
    return { preScore: -45, rolloutDelta: -10.0 };
  }

  // Own turn (Group / Regroup): convert 2:1 ONLY when converting unlocks a playable hand card
  // that cannot be reached by existing destination pool + direct Crowd Member taps alone,
  // AND without breaking reachability of a higher-cost playable source-color card!
  const readyCrowds = board.filter((b) => isCrowdMember(b) && !b.exhausted).length;
  const directMaxCheers = cheers + (cheersBecomeBoos ? 0 : readyCrowds);
  const directMaxBoos = boos + (boosBecomeCheers ? 0 : readyCrowds);
  const declared = getDeclaredFactionCount(p);

  const simCheersAfter = destColor === 'CHEER' ? cheers + 1 : Math.max(0, cheers - 2);
  const simBoosAfter = destColor === 'BOO' ? boos + 1 : Math.max(0, boos - 2);
  const simPlayerAfter: PlayerState = {
    ...p,
    resources: {
      ...p.resources,
      arenaCheers: simCheersAfter,
      arenaBoos: simBoosAfter,
    },
    optUsed: {
      ...p.optUsed,
      [ruleId]: (p.optUsed[ruleId] ?? 0) + 1,
    },
  };

  let maxPlayableSrcBroken = 0;
  let maxPlayableDestUnlocked = 0;

  for (let i = 0; i < p.hand.length; i++) {
    const c = p.hand[i];
    if (!isArenaHandCardSpendableThisTurn(state, playerId, c, board, dangerHpThreshold)) {
      continue;
    }
    const cost = parseCardCost(c, declared);
    const totalReq = cost.arenaCheers + cost.arenaBoos + cost.arenaEitherCheerOrBoo;
    if (totalReq <= 0) continue;

    const reachableBefore = canReachArenaCostThisTurn(
      state,
      p,
      board,
      readyCrowds,
      cost.arenaCheers,
      cost.arenaBoos,
      cost.arenaEitherCheerOrBoo
    );
    const reachableAfter = canReachArenaCostThisTurn(
      state,
      simPlayerAfter,
      board,
      readyCrowds,
      cost.arenaCheers,
      cost.arenaBoos,
      cost.arenaEitherCheerOrBoo
    );

    if (reachableBefore && !reachableAfter && totalReq > maxPlayableSrcBroken) {
      maxPlayableSrcBroken = totalReq;
    }

    if (reachableAfter) {
      const reachableWithoutAnyConversion =
        cost.arenaEitherCheerOrBoo > 0 && cost.arenaCheers === 0 && cost.arenaBoos === 0
          ? directMaxCheers >= cost.arenaEitherCheerOrBoo ||
            directMaxBoos >= cost.arenaEitherCheerOrBoo
          : directMaxCheers >=
              cost.arenaCheers + (cost.arenaBoos === 0 ? cost.arenaEitherCheerOrBoo : 0) &&
            directMaxBoos >=
              cost.arenaBoos + (cost.arenaCheers === 0 ? cost.arenaEitherCheerOrBoo : 0) &&
            cheers + boos + readyCrowds >= totalReq;

      const needsDestConversion =
        !reachableWithoutAnyConversion &&
        (destColor === 'CHEER'
          ? cost.arenaCheers > 0 ||
            (cost.arenaEitherCheerOrBoo > 0 && directMaxBoos < cost.arenaEitherCheerOrBoo)
          : cost.arenaBoos > 0 ||
            (cost.arenaEitherCheerOrBoo > 0 && directMaxCheers < cost.arenaEitherCheerOrBoo));

      if (needsDestConversion && totalReq > maxPlayableDestUnlocked) {
        maxPlayableDestUnlocked = totalReq;
      }
    }
  }

  if (maxPlayableDestUnlocked > 0 && maxPlayableDestUnlocked >= maxPlayableSrcBroken) {
    return { preScore: maxPlayableDestUnlocked >= 6 ? 38 : 32, rolloutDelta: 0 };
  }

  return { preScore: -75, rolloutDelta: -16.5 };
}

export interface DrawPhaseHeadlineCrowdTarget {
  instanceId: string;
  reqCheers: number;
  reqBoos: number;
  color: 'CHEER' | 'BOO';
  atk: number;
}

/**
 * Detects when `ARENA_D_HEADLINE` (`Arena [L2]`) can flip a high-impact facedown Crowd Member
 * (`8C Fan Favorite`, `12B Desperation Dinosaur` when 0 bosses are on Front, or `>= 6`-cost threat
 * when hand lacks Front attackers) in Draw phase (`D`) by tapping other unexhausted Crowd Members first!
 */
export function findDrawPhaseHeadlineCrowdBomb(
  state: MatchState,
  playerId: PlayerId,
  controlledBoard?: BoardCardInstance[]
): DrawPhaseHeadlineCrowdTarget | null {
  if (state.activePlayer !== playerId || state.phase !== 'D') return null;
  const p = state.players[playerId];
  if (!hasFactionAccess(p, 'Arena', 2, undefined, state)) return null;
  const dUses = (p.optUsed['ARENA_D_SIDELINE'] ?? 0) + (p.optUsed['ARENA_D_HEADLINE'] ?? 0);
  if (dUses >= 1) return null;

  const board = controlledBoard ?? collectControlledBoardCards(state, playerId);
  if (
    board.some(
      (b) => !isBoardCardInactive(b) && !b.effectsDisabled && isArenaSoloStageMinion(b.card)
    )
  ) {
    return null;
  }

  const readyCrowds = board.filter((b) => isCrowdMember(b) && !b.exhausted).length;
  const declared = getDeclaredFactionCount(p);
  let activeDinoCount = 0;
  let vulnerableNonClownFrontAtk = 0;
  for (let i = 0; i < board.length; i++) {
    const b = board[i];
    if (b.row !== 'front' || isBoardCardInactive(b)) continue;
    if (isArenaSelfWipeCrowdRefillFinisher(b.card)) {
      activeDinoCount += 1;
    }
    const hooks = getEffectiveHooksForInstance(b);
    const isDestroyImmune = hooks.some(
      (h) => h.immuneToDestroyEffects || h.immuneToAllCardEffects
    );
    if (!b.customFlags?.isClown && !isDestroyImmune) {
      vulnerableNonClownFrontAtk += getEffectiveBoardAtk(state, playerId, b) ?? 0;
    }
  }
  const handHasBigMinion = p.hand.some((hc) => {
    if (hc.isMpCard || !isMinionCard(hc)) return false;
    if (shouldBlockHandSelfFieldWipe(state, playerId, hc, board)) return false;
    const pc = parseCardCost(hc, declared);
    return pc.arenaCheers + pc.arenaBoos + pc.arenaEitherCheerOrBoo >= 6;
  });

  let best: DrawPhaseHeadlineCrowdTarget | null = null;
  let bestPriority = -1;

  for (let i = 0; i < p.backSlots.length; i++) {
    const b = p.backSlots[i];
    if (!b || !isCrowdMember(b)) continue;
    const under = b.card.originalFace ?? b.card;
    if (!isMinionCard(under)) continue;
    const uEff = (under.effects ?? '').toLowerCase();
    if (uEff.includes('1 or less hp') && uEff.includes('destroy 3')) continue;

    // Skip Unique minions already active faceup on our Front/Back
    if (
      under.type.toLowerCase().includes('unique') &&
      board.some((x) => !isCrowdMember(x) && !isBoardCardInactive(x) && x.card.name === under.name)
    ) {
      continue;
    }

    const isFreeHeadlineLegend = uEff.includes('headline 1 for free');
    const isSelfWipeDino = isArenaSelfWipeCrowdRefillFinisher(under);
    // Destroy-immune Front bosses survive a 2nd Dinosaur's `(Play)` board wipe, allowing both
    // Dinosaurs to swing in Combat and refill up to 16 Crowd Members!
    if (isSelfWipeDino && (activeDinoCount >= 2 || vulnerableNonClownFrontAtk >= 4)) {
      continue;
    }

    const pc = parseCardCost(under, declared);
    const totalReq = pc.arenaCheers + pc.arenaBoos + pc.arenaEitherCheerOrBoo;
    if (totalReq < 6) continue;
    if (!isFreeHeadlineLegend && !isSelfWipeDino && handHasBigMinion) continue;

    // `canPayHeadlineCrowdMemberCost` allows tapping `b` itself for +1 resource before Headlining it
    // (and `headlineBoardCard` unexhausts `b` onto Front), so full `readyCrowds` is available!
    const availCrowds = readyCrowds;
    const reqC = pc.arenaCheers + (pc.arenaBoos === 0 ? pc.arenaEitherCheerOrBoo : 0);
    let color: 'CHEER' | 'BOO' | null = null;
    let targetC = pc.arenaCheers;
    let targetB = pc.arenaBoos;
    if (pc.arenaEitherCheerOrBoo > 0 && pc.arenaCheers === 0 && pc.arenaBoos === 0) {
      const canBoo = canReachArenaCostThisTurn(
        state,
        p,
        board,
        availCrowds,
        0,
        pc.arenaEitherCheerOrBoo,
        0
      );
      const canCheer = canReachArenaCostThisTurn(
        state,
        p,
        board,
        availCrowds,
        pc.arenaEitherCheerOrBoo,
        0,
        0
      );
      const needB = Math.max(0, pc.arenaEitherCheerOrBoo - p.resources.arenaBoos);
      const needC = Math.max(0, pc.arenaEitherCheerOrBoo - p.resources.arenaCheers);
      if (canBoo && (!canCheer || needB <= needC)) {
        color = 'BOO';
        targetB = pc.arenaEitherCheerOrBoo;
      } else if (canCheer) {
        color = 'CHEER';
        targetC = pc.arenaEitherCheerOrBoo;
      }
    } else if (canReachArenaCostThisTurn(state, p, board, availCrowds, reqC, pc.arenaBoos, 0)) {
      color = pc.arenaCheers >= pc.arenaBoos ? 'CHEER' : 'BOO';
    }
    if (!color) continue;

    const prio =
      (isFreeHeadlineLegend ? 100 : isSelfWipeDino ? 94 : 60) +
      (under.atk ?? 0) * 3 +
      (b.exhausted ? 4 : 0);
    if (prio > bestPriority) {
      bestPriority = prio;
      best = {
        instanceId: b.instanceId,
        reqCheers: targetC,
        reqBoos: targetB,
        color,
        atk: under.atk ?? 0,
      };
    }
  }

  return best;
}

/**
 * Evaluates whether tapping unexhausted Crowd Members on the player's OWN turn has a worthwhile
 * immediate payoff vs. floating `reservedFloatCrowds` unexhausted into the opponent's turn to
 * lock in a 2-turn double-tap `8C` (Fan Favorite) or `12B` (Desperation Dinosaur) bomb turn!
 */
export function hasSpendableArenaTargetThisTurn(
  state: MatchState,
  playerId: PlayerId,
  controlledBoard?: BoardCardInstance[],
  dangerHpThreshold = 4
): ArenaTurnSpendStatus {
  const p = state.players[playerId];
  const board = controlledBoard ?? collectControlledBoardCards(state, playerId);
  let totalCrowds = 0;
  let readyCrowds = 0;
  let hasCrowdFueledScaler = false;
  let hasFanFavoriteOnBoard = false;
  let boosBecomeCheers = false;
  let cheersBecomeBoos = false;
  let hasActiveSoloStage = false;
  for (let i = 0; i < board.length; i++) {
    const inst = board[i];
    if (isCrowdMember(inst)) {
      totalCrowds += 1;
      if (!inst.exhausted) readyCrowds += 1;
    }
    if (!isBoardCardInactive(inst) && !inst.effectsDisabled) {
      const eff = (inst.card.effects ?? '').toLowerCase();
      if (eff.includes('destroy all newly made cheers and boos')) {
        hasCrowdFueledScaler = true;
      }
      if (eff.includes('pay 8 cheers to replay this card')) {
        hasFanFavoriteOnBoard = true;
      }
      if (eff.includes('newly created boos will now become cheers')) {
        boosBecomeCheers = true;
      }
      if (eff.includes('newly created cheers will now become boos')) {
        cheersBecomeBoos = true;
      }
      if (isArenaSoloStageMinion(inst.card)) {
        hasActiveSoloStage = true;
      }
    }
  }

  if (hasCrowdFueledScaler) {
    return {
      canSpendAny: true,
      canSpendCheer: true,
      canSpendBoo: true,
      hasCrowdFueledScaler: true,
      hasLiveHighCheerBombNow: false,
      hasLiveHighBooBombNow: false,
      bestLiveBombReq: 0,
      bestLiveBombColor: null,
      maxSingleCheerReqNow: 99,
      maxSingleBooReqNow: 99,
      reservedFloatCrowds: 0,
      nextTurnBombResource: null,
      readyCrowds,
    };
  }

  if (state.activePlayer === playerId && state.phase === 'D') {
    const dBomb = findDrawPhaseHeadlineCrowdBomb(state, playerId, board);
    if (dBomb) {
      const req = Math.max(dBomb.reqCheers, dBomb.reqBoos);
      return {
        canSpendAny: true,
        canSpendCheer: dBomb.color === 'CHEER',
        canSpendBoo: dBomb.color === 'BOO',
        hasCrowdFueledScaler: false,
        hasLiveHighCheerBombNow: dBomb.color === 'CHEER',
        hasLiveHighBooBombNow: dBomb.color === 'BOO',
        bestLiveBombReq: req,
        bestLiveBombColor: dBomb.color,
        maxSingleCheerReqNow: dBomb.reqCheers,
        maxSingleBooReqNow: dBomb.reqBoos,
        reservedFloatCrowds: 0,
        nextTurnBombResource: null,
        readyCrowds,
      };
    }
    return {
      canSpendAny: false,
      canSpendCheer: false,
      canSpendBoo: false,
      hasCrowdFueledScaler: false,
      hasLiveHighCheerBombNow: false,
      hasLiveHighBooBombNow: false,
      bestLiveBombReq: 0,
      bestLiveBombColor: null,
      maxSingleCheerReqNow: 0,
      maxSingleBooReqNow: 0,
      reservedFloatCrowds: 0,
      nextTurnBombResource: null,
      readyCrowds,
    };
  }

  const declared = getDeclaredFactionCount(p);
  let pureCheerDemand = 0;
  let pureBooDemand = 0;
  for (let i = 0; i < p.hand.length; i++) {
    const hc = p.hand[i];
    if (hc.isMpCard) continue;
    const pc = parseCardCost(hc, declared);
    pureCheerDemand += pc.arenaCheers;
    pureBooDemand += pc.arenaBoos;
  }
  const preferBooForEither =
    cheersBecomeBoos ||
    (!boosBecomeCheers &&
      (p.resources.arenaBoos > p.resources.arenaCheers ||
        (p.resources.arenaBoos === p.resources.arenaCheers && pureBooDemand > pureCheerDemand)));

  const incoming = estimateIncomingOpponentTurnArenaResources(state, playerId, board);
  const arTier = getEffectiveFactionTier(p, 'Arena', state) ?? 0;
  const maxConv = hasFactionAccess(p, 'Arena', 0, undefined, state)
    ? arTier >= 2
      ? 2
      : 1
    : 0;
  const opp = otherPlayer(playerId);
  const oppFrontAtk = state.players[opp].frontSlots.reduce(
    (sum, s) => sum + (s && !isBoardCardInactive(s) ? (getEffectiveBoardAtk(state, opp, s) ?? 0) : 0),
    0
  );
  const hasOwnFrontBlocker = p.frontSlots.some(
    (s) => s !== null && !isBoardCardInactive(s) && (getEffectiveBoardHp(s) ?? 0) > 0
  );
  const facingUnblockedLethal = !hasOwnFrontBlocker && oppFrontAtk >= p.life && oppFrontAtk > 0;

  let canSpendCheer = false;
  let canSpendBoo = false;
  let hasLiveHighCheerBombNow = false;
  let hasLiveHighBooBombNow = false;
  let bestLiveBombReq = 0;
  let bestLiveBombColor: 'CHEER' | 'BOO' | null = null;
  let maxSingleCheerReqNow = 0;
  let maxSingleBooReqNow = 0;
  let bestFloatBombReq = 0;
  let minNextTurnBombNeed = Infinity;
  let nextTurnBombResource: 'CHEER' | 'BOO' | null = null;

  const registerLiveBomb = (req: number, color: 'CHEER' | 'BOO') => {
    if (color === 'CHEER') hasLiveHighCheerBombNow = true;
    else hasLiveHighBooBombNow = true;
    if (req > bestLiveBombReq) {
      bestLiveBombReq = req;
      bestLiveBombColor = color;
    }
  };

  for (let i = 0; i < p.hand.length; i++) {
    const c = p.hand[i];
    if (c.isMpCard) continue;
    const cost = parseCardCost(c, declared);
    const totalReq = cost.arenaCheers + cost.arenaBoos + cost.arenaEitherCheerOrBoo;
    if (totalReq === 0) continue;

    const isHighPayoff =
      totalReq >= 6 || (totalReq === 5 && isArenaSoloStageMinion(c));

    const playableThisTurn = isArenaHandCardSpendableThisTurn(
      state,
      playerId,
      c,
      board,
      dangerHpThreshold
    );
    const reachableNow =
      playableThisTurn &&
      canReachArenaCostThisTurn(
        state,
        p,
        board,
        readyCrowds,
        cost.arenaCheers,
        cost.arenaBoos,
        cost.arenaEitherCheerOrBoo
      );
    if (reachableNow) {
      if (cost.arenaCheers > 0) {
        canSpendCheer = true;
        const cReq = cost.arenaCheers + (cost.arenaBoos === 0 ? cost.arenaEitherCheerOrBoo : 0);
        if (cReq > maxSingleCheerReqNow) maxSingleCheerReqNow = cReq;
        if (isHighPayoff) registerLiveBomb(totalReq, 'CHEER');
      }
      if (cost.arenaBoos > 0) {
        canSpendBoo = true;
        const bReq = cost.arenaBoos + (cost.arenaCheers === 0 ? cost.arenaEitherCheerOrBoo : 0);
        if (bReq > maxSingleBooReqNow) maxSingleBooReqNow = bReq;
        if (isHighPayoff) registerLiveBomb(totalReq, 'BOO');
      }
      if (cost.arenaEitherCheerOrBoo > 0 && cost.arenaCheers === 0 && cost.arenaBoos === 0) {
        const reqEither = cost.arenaEitherCheerOrBoo;
        const canCheerEither = canReachArenaCostThisTurn(
          state,
          p,
          board,
          readyCrowds,
          reqEither,
          0,
          0
        );
        const canBooEither = canReachArenaCostThisTurn(
          state,
          p,
          board,
          readyCrowds,
          0,
          reqEither,
          0
        );
        const needB = Math.max(0, reqEither - p.resources.arenaBoos);
        const needC = Math.max(0, reqEither - p.resources.arenaCheers);
        const wantBooEither =
          cheersBecomeBoos ||
          (!boosBecomeCheers && (needB < needC || (needB === needC && preferBooForEither)));
        if (wantBooEither && canBooEither) {
          canSpendBoo = true;
          if (reqEither > maxSingleBooReqNow) maxSingleBooReqNow = reqEither;
          if (isHighPayoff) registerLiveBomb(totalReq, 'BOO');
        } else if (canCheerEither) {
          canSpendCheer = true;
          if (reqEither > maxSingleCheerReqNow) maxSingleCheerReqNow = reqEither;
          if (isHighPayoff) registerLiveBomb(totalReq, 'CHEER');
        } else if (canBooEither) {
          canSpendBoo = true;
          if (reqEither > maxSingleBooReqNow) maxSingleBooReqNow = reqEither;
          if (isHighPayoff) registerLiveBomb(totalReq, 'BOO');
        }
      }
    } else if (
      !(hasActiveSoloStage && isMinionCard(c)) &&
      !isBattleBlockingCombatFogCard(c) &&
      (totalReq >= 6 || (totalReq === 5 && isArenaSoloStageMinion(c))) &&
      readyCrowds > 0 &&
      !facingUnblockedLethal &&
      (p.life > Math.min(2, dangerHpThreshold) || hasOwnFrontBlocker)
    ) {
      const bombIsBoo =
        cost.arenaBoos > 0 || (cost.arenaEitherCheerOrBoo > 0 && preferBooForEither);
      const sidelineNextD = p.hand.length >= 2 ? 1 : 0;
      const incSame = bombIsBoo ? incoming.expectedBoos : incoming.expectedCheers;
      const incOther = bombIsBoo ? incoming.expectedCheers : incoming.expectedBoos;
      const projectedNextTurn =
        readyCrowds +
        totalCrowds +
        sidelineNextD +
        incSame +
        Math.min(maxConv, Math.floor(incOther / 2));
      const minCrowdBase = totalReq >= 10 ? 4 : 3;
      // Float unexhausted Crowds into opponent's turn whenever doing so reaches a 6C/6B/8C/8B/12B
      // payoff next turn (or gets a 12B apex within 1 Boo of next-turnShowoff/Rile/trade completion)!
      const reachesNextTurn =
        projectedNextTurn >= totalReq || (totalReq >= 10 && totalCrowds >= 4 && projectedNextTurn >= totalReq - 2);
      if (totalCrowds >= minCrowdBase && reachesNextTurn) {
        const needFloated = Math.min(
          readyCrowds,
          Math.max(1, totalReq - totalCrowds - sidelineNextD - incSame)
        );
        if (
          totalReq > bestFloatBombReq ||
          (totalReq === bestFloatBombReq && needFloated < minNextTurnBombNeed)
        ) {
          bestFloatBombReq = totalReq;
          minNextTurnBombNeed = needFloated;
          nextTurnBombResource = bombIsBoo ? 'BOO' : 'CHEER';
        }
      }
    }
  }

  let reservedFloatCrowds = Number.isFinite(minNextTurnBombNeed) ? minNextTurnBombNeed : 0;

  // Open-Front Chump-Blocker Allowance during Multi-Turn Crowd Float:
  // Never float 100% of Crowds behind an EMPTY Front (`!hasOwnFrontBlocker`) into `>= 2` enemy Front ATK
  // when spending 1-3 Crowds on an early blocker (`2B Tired Combatant`, `2C Event Organizer`, `3B Clowns`)
  // saves 3-6 player HP AND refunds +1 Boo / +3 Cheers on opponent's turn when it dies blocking!
  if (
    reservedFloatCrowds > 0 &&
    !hasLiveHighCheerBombNow &&
    !hasLiveHighBooBombNow &&
    !hasOwnFrontBlocker &&
    oppFrontAtk >= 2 &&
    readyCrowds >= 2
  ) {
    let minBlockerDeficit = Infinity;
    for (let i = 0; i < p.hand.length; i++) {
      const hc = p.hand[i];
      if (!isArenaHandCardSpendableThisTurn(state, playerId, hc, board, dangerHpThreshold)) {
        continue;
      }
      const hEff = (hc.effects ?? '').toLowerCase();
      const isFrontDef =
        (isMinionCard(hc) && (hc.region === 'Front' || hc.region === 'Any')) ||
        (hEff.includes('1/1 minions') && hEff.includes('from your discard'));
      if (!isFrontDef) continue;
      const hCost = parseCardCost(hc, declared);
      const hTotal = hCost.arenaCheers + hCost.arenaBoos + hCost.arenaEitherCheerOrBoo;
      const maxBlockerCost = oppFrontAtk >= 4 ? 3 : 2;
      if (hTotal <= 0 || hTotal > maxBlockerCost) continue;
      if (
        !canReachArenaCostThisTurn(
          state,
          p,
          board,
          readyCrowds,
          hCost.arenaCheers,
          hCost.arenaBoos,
          hCost.arenaEitherCheerOrBoo
        )
      ) {
        continue;
      }
      const crowdDef =
        Math.max(0, hCost.arenaCheers - p.resources.arenaCheers) +
        Math.max(0, hCost.arenaBoos - p.resources.arenaBoos) +
        Math.max(
          0,
          hCost.arenaEitherCheerOrBoo -
            (preferBooForEither ? p.resources.arenaBoos : p.resources.arenaCheers)
        );
      if (crowdDef > 0 && crowdDef < minBlockerDeficit) {
        minBlockerDeficit = crowdDef;
      }
    }
    if (minBlockerDeficit <= 3 && readyCrowds >= minBlockerDeficit) {
      reservedFloatCrowds = Math.min(
        reservedFloatCrowds,
        Math.max(0, readyCrowds - minBlockerDeficit)
      );
    }
  }

  // Whenever `reservedFloatCrowds > 0` (and no >=6-cost bomb is ALREADY castable right now!),
  // strictly cap own-turn Crowd spending to `spareCrowds = Math.max(0, readyCrowds - reservedFloatCrowds)`
  // so mediocre 1-3 cost fillers NEVER dip into the floated Crowds needed for next turn's finisher!
  if (reservedFloatCrowds > 0 && !hasLiveHighCheerBombNow && !hasLiveHighBooBombNow) {
    const spareCrowds = Math.max(0, readyCrowds - reservedFloatCrowds);
    let canSpendWithoutDipping = false;
    let canCheerSpare = false;
    let canBooSpare = false;
    let maxSpareCheerReq = 0;
    let maxSpareBooReq = 0;
    for (let i = 0; i < p.hand.length; i++) {
      const c = p.hand[i];
      if (!isArenaHandCardSpendableThisTurn(state, playerId, c, board, dangerHpThreshold)) {
        continue;
      }
      const cost = parseCardCost(c, declared);
      if (cost.arenaCheers === 0 && cost.arenaBoos === 0 && cost.arenaEitherCheerOrBoo === 0) {
        continue;
      }
      if (
        canReachArenaCostThisTurn(
          state,
          p,
          board,
          spareCrowds,
          cost.arenaCheers,
          cost.arenaBoos,
          cost.arenaEitherCheerOrBoo
        )
      ) {
        canSpendWithoutDipping = true;
        if (cost.arenaCheers > 0) {
          canCheerSpare = true;
          const cReq = cost.arenaCheers + (cost.arenaBoos === 0 ? cost.arenaEitherCheerOrBoo : 0);
          if (cReq > maxSpareCheerReq) maxSpareCheerReq = cReq;
        }
        if (cost.arenaBoos > 0) {
          canBooSpare = true;
          const bReq = cost.arenaBoos + (cost.arenaCheers === 0 ? cost.arenaEitherCheerOrBoo : 0);
          if (bReq > maxSpareBooReq) maxSpareBooReq = bReq;
        }
        if (cost.arenaEitherCheerOrBoo > 0 && cost.arenaCheers === 0 && cost.arenaBoos === 0) {
          const needB = Math.max(0, cost.arenaEitherCheerOrBoo - p.resources.arenaBoos);
          const needC = Math.max(0, cost.arenaEitherCheerOrBoo - p.resources.arenaCheers);
          const wantBoo =
            cheersBecomeBoos ||
            (!boosBecomeCheers && (needB < needC || (needB === needC && preferBooForEither)));
          if (wantBoo) {
            canBooSpare = true;
            if (cost.arenaEitherCheerOrBoo > maxSpareBooReq) {
              maxSpareBooReq = cost.arenaEitherCheerOrBoo;
            }
          } else {
            canCheerSpare = true;
            if (cost.arenaEitherCheerOrBoo > maxSpareCheerReq) {
              maxSpareCheerReq = cost.arenaEitherCheerOrBoo;
            }
          }
        }
      }
    }
    if (boosBecomeCheers && canCheerSpare) canBooSpare = false;
    if (cheersBecomeBoos && canBooSpare) canCheerSpare = false;
    return {
      canSpendAny: canSpendWithoutDipping,
      canSpendCheer: canCheerSpare,
      canSpendBoo: canBooSpare,
      hasCrowdFueledScaler: false,
      hasLiveHighCheerBombNow,
      hasLiveHighBooBombNow,
      bestLiveBombReq,
      bestLiveBombColor,
      maxSingleCheerReqNow: maxSpareCheerReq,
      maxSingleBooReqNow: maxSpareBooReq,
      reservedFloatCrowds,
      nextTurnBombResource,
      readyCrowds,
    };
  }

  // Only tap 8C for an already-on-board `pay 8 cheers to replay` legend during an active opponent Reply stack!
  if (
    hasFanFavoriteOnBoard &&
    state.replyChain.active &&
    state.replyChain.items.some((it) => it.actor !== playerId) &&
    canReachArenaCostThisTurn(state, p, board, readyCrowds, 8, 0, 0)
  ) {
    canSpendCheer = true;
    if (maxSingleCheerReqNow < 8) maxSingleCheerReqNow = 8;
  }

  // When a >=6-cost bomb IS reachable right now on this turn, focus our own-turn Crowd taps
  // strictly into that bomb's color so we don't split taps into the wrong resource!
  if (bestLiveBombColor === 'BOO') {
    canSpendCheer = false;
    maxSingleCheerReqNow = 0;
  } else if (bestLiveBombColor === 'CHEER') {
    canSpendBoo = false;
    maxSingleBooReqNow = 0;
  } else if (hasLiveHighBooBombNow && !hasLiveHighCheerBombNow) {
    canSpendCheer = false;
    maxSingleCheerReqNow = 0;
  } else if (hasLiveHighCheerBombNow && !hasLiveHighBooBombNow) {
    canSpendBoo = false;
    maxSingleBooReqNow = 0;
  }
  if (boosBecomeCheers && canSpendCheer) {
    canSpendBoo = false;
  } else if (cheersBecomeBoos && canSpendBoo) {
    canSpendCheer = false;
  }

  return {
    canSpendAny: canSpendCheer || canSpendBoo,
    canSpendCheer,
    canSpendBoo,
    hasCrowdFueledScaler: false,
    hasLiveHighCheerBombNow,
    hasLiveHighBooBombNow,
    bestLiveBombReq,
    bestLiveBombColor,
    maxSingleCheerReqNow,
    maxSingleBooReqNow,
    reservedFloatCrowds,
    nextTurnBombResource,
    readyCrowds,
  };
}

export function isArenaSelfWipeCrowdRefillFinisher(card: CardDefinition): boolean {
  const eff = (card.effects ?? '').toLowerCase();
  return eff.includes('play crowd members from your discard equal to the damage');
}

export interface OpponentTurnArenaCrowdPlan {
  preferred: 'CHEER' | 'BOO' | null;
  cheerScore: number;
  booScore: number;
}

/**
 * Determines whether opponent-turn `EXHAUST_CROWD_MEMBER` banking should concentrate into `BOO` or `CHEER`
 * so `12B` Desperation Dinosaur / `8C` Fan Favorite double-tap bomb turns never get starved by a 38/38 tie
 * or leftover small Cheer pools!
 */
export function scoreOpponentTurnArenaCrowdResource(
  state: MatchState,
  playerId: PlayerId
): OpponentTurnArenaCrowdPlan {
  const p = state.players[playerId];
  const opp = otherPlayer(playerId);
  const oppP = state.players[opp];
  const declared = getDeclaredFactionCount(p);
  const board = collectControlledBoardCards(state, playerId);
  const totalCrowds = board.filter((s) => isCrowdMember(s)).length;
  const readyCrowds = board.filter((s) => isCrowdMember(s) && !s.exhausted).length;
  const cheers = Math.max(0, p.resources.arenaCheers);
  const boos = Math.max(0, p.resources.arenaBoos);
  let boosBecomeCheers = false;
  let cheersBecomeBoos = false;
  for (let i = 0; i < board.length; i++) {
    const b = board[i];
    if (isBoardCardInactive(b) || b.effectsDisabled) continue;
    const eff = (b.card.effects ?? '').toLowerCase();
    if (eff.includes('newly created boos will now become cheers')) boosBecomeCheers = true;
    if (eff.includes('newly created cheers will now become boos')) cheersBecomeBoos = true;
  }

  let cheerDemand = 0;
  let booDemand = 0;
  let maxSingleCheer = 0;
  let maxSingleBoo = 0;
  for (let i = 0; i < p.hand.length; i++) {
    const c = p.hand[i];
    if (c.isMpCard) continue;
    const parsed = parseCardCost(c, declared);
    cheerDemand += parsed.arenaCheers + parsed.arenaEitherCheerOrBoo;
    booDemand += parsed.arenaBoos + parsed.arenaEitherCheerOrBoo;
    if (parsed.arenaCheers > maxSingleCheer) maxSingleCheer = parsed.arenaCheers;
    if (parsed.arenaBoos > maxSingleBoo) maxSingleBoo = parsed.arenaBoos;
  }

  // 1. Immediate Opponent-Turn Reactive / Combat-Fog (`XC or XB` / `(Re)`) Priority:
  //    2:1 `ARENA_GR_*` conversions are illegal on the opponent's turn! Whenever a reactive card
  //    in hand can be funded right now on the opponent's turn, align Crowd taps strictly with
  //    whichever existing pool (`boos` vs `cheers` + active mood) requires FEWER taps!
  if (state.activePlayer !== playerId && readyCrowds > 0 && state.phase !== 'E') {
    let oppPendingAtk = 0;
    for (const it of state.replyChain.items) {
      if (it.kind === 'DECLARE_ATTACK' && it.actor === opp) {
        const attF = [...oppP.frontSlots, ...oppP.backSlots].find(
          (s) => s !== null && s.instanceId === it.attackerInstanceId
        );
        oppPendingAtk += attF ? (getEffectiveBoardAtk(state, opp, attF) ?? 0) : 0;
      }
    }
    const oppReadyAtk = oppP.frontSlots.reduce(
      (sum, s) =>
        sum +
        (s && !s.exhausted && !isBoardCardInactive(s)
          ? (getEffectiveBoardAtk(state, opp, s) ?? 0)
          : 0),
      0
    );
    const totalOppCombatAtk = oppPendingAtk + oppReadyAtk;
    const oppTotalFrontAtk = oppP.frontSlots.reduce(
      (sum, s) =>
        sum + (s && !isBoardCardInactive(s) ? (getEffectiveBoardAtk(state, opp, s) ?? 0) : 0),
      0
    );

    let bestReactiveColor: 'CHEER' | 'BOO' | null = null;
    let bestReactiveReq = 0;
    let bestReactiveNeed = Infinity;

    for (let i = 0; i < p.hand.length; i++) {
      const c = p.hand[i];
      if (c.isMpCard || c.faceState === 'VOID' || isUnplayableOffFactionCard(state, p, c)) continue;
      if (!isCardRepliable(c)) continue;
      if (isBattleBlockingCombatFogCard(c)) {
        if (state.phase === 'R') continue;
        if (state.phase === 'C') {
          const wantsFogNow =
            totalOppCombatAtk >= p.life ||
            totalOppCombatAtk >= 3 ||
            (totalOppCombatAtk >= 2 && p.life <= 7);
          if (!wantsFogNow) continue;
        } else if (oppTotalFrontAtk < 2 && p.life > 7) {
          continue;
        }
      } else if (isBattleKillerOnlyBuffCard(c)) {
        const hasKiller = p.destroyedInBattleInstanceIdsThisTurn.some((id) =>
          board.some((b) => b.instanceId === id && !isBoardCardInactive(b))
        );
        if (!hasKiller) continue;
      }

      const parsed = parseCardCost(c, declared);
      const totalReq = parsed.arenaCheers + parsed.arenaBoos + parsed.arenaEitherCheerOrBoo;
      if (totalReq <= 0) continue;

      if (parsed.arenaEitherCheerOrBoo > 0 && parsed.arenaCheers === 0 && parsed.arenaBoos === 0) {
        const req = parsed.arenaEitherCheerOrBoo;
        const needB = boosBecomeCheers ? (boos >= req ? 0 : Infinity) : Math.max(0, req - boos);
        const needC = cheersBecomeBoos ? (cheers >= req ? 0 : Infinity) : Math.max(0, req - cheers);
        const minNeed = Math.min(needB, needC);
        if (minNeed > 0 && minNeed <= readyCrowds) {
          const pickBoo =
            needB < needC ||
            (needB === needC && (cheersBecomeBoos || (!boosBecomeCheers && booDemand >= cheerDemand)));
          const chosenNeed = pickBoo ? needB : needC;
          if (
            totalReq > bestReactiveReq ||
            (totalReq === bestReactiveReq && chosenNeed < bestReactiveNeed)
          ) {
            bestReactiveReq = totalReq;
            bestReactiveNeed = chosenNeed;
            bestReactiveColor = pickBoo ? 'BOO' : 'CHEER';
          }
        }
      } else if (parsed.arenaBoos > 0 && parsed.arenaCheers === 0) {
        const reqB = parsed.arenaBoos + parsed.arenaEitherCheerOrBoo;
        const needB = boosBecomeCheers ? Infinity : Math.max(0, reqB - boos);
        if (needB > 0 && needB <= readyCrowds && totalReq >= bestReactiveReq) {
          bestReactiveReq = totalReq;
          bestReactiveNeed = needB;
          bestReactiveColor = 'BOO';
        }
      } else if (parsed.arenaCheers > 0 && parsed.arenaBoos === 0) {
        const reqC = parsed.arenaCheers + parsed.arenaEitherCheerOrBoo;
        const needC = cheersBecomeBoos ? Infinity : Math.max(0, reqC - cheers);
        if (needC > 0 && needC <= readyCrowds && totalReq >= bestReactiveReq) {
          bestReactiveReq = totalReq;
          bestReactiveNeed = needC;
          bestReactiveColor = 'CHEER';
        }
      }
    }

    if (bestReactiveColor === 'BOO') {
      return { preferred: 'BOO', booScore: 52, cheerScore: 14 };
    }
    if (bestReactiveColor === 'CHEER') {
      return { preferred: 'CHEER', cheerScore: 52, booScore: 14 };
    }
  }

  const arTier = getEffectiveFactionTier(p, 'Arena', state) ?? 0;
  const maxConv = hasFactionAccess(p, 'Arena', 0, undefined, state)
    ? arTier >= 2
      ? 2
      : 1
    : 0;
  const sidelineAllowance = p.hand.length >= 2 ? 1 : 0;
  const incoming = estimateIncomingOpponentTurnArenaResources(state, playerId, board);
  const maxNextTurnCheers =
    cheers +
    readyCrowds +
    totalCrowds +
    sidelineAllowance +
    incoming.expectedCheers +
    Math.min(maxConv, Math.floor((boos + incoming.expectedBoos) / 2));
  const maxNextTurnBoos =
    boos +
    readyCrowds +
    totalCrowds +
    sidelineAllowance +
    incoming.expectedBoos +
    Math.min(maxConv, Math.floor((cheers + incoming.expectedCheers) / 2));

  let hasHighBooApex = false;
  let maxBooBombReq = 0;
  let bestReachableColor: 'CHEER' | 'BOO' | null = null;
  let bestBombCost = 0;
  let bestBombDeficit = Infinity;

  for (let i = 0; i < p.hand.length; i++) {
    const c = p.hand[i];
    if (c.isMpCard) continue;
    if (shouldBlockHandSelfFieldWipe(state, playerId, c, board)) continue;
    const parsed = parseCardCost(c, declared);

    if (parsed.arenaBoos >= 10 && totalCrowds >= 3) {
      hasHighBooApex = true;
      if (parsed.arenaBoos > maxBooBombReq) maxBooBombReq = parsed.arenaBoos;
    }
    if (parsed.arenaBoos >= 6 && parsed.arenaBoos <= maxNextTurnBoos) {
      const def = Math.max(0, parsed.arenaBoos - boos);
      if (
        parsed.arenaBoos > bestBombCost ||
        (parsed.arenaBoos === bestBombCost && def <= bestBombDeficit)
      ) {
        bestBombCost = parsed.arenaBoos;
        bestBombDeficit = def;
        bestReachableColor = 'BOO';
      }
    }
    if (parsed.arenaCheers >= 6 && parsed.arenaCheers <= maxNextTurnCheers) {
      const def = Math.max(0, parsed.arenaCheers - cheers);
      if (
        parsed.arenaCheers > bestBombCost ||
        (parsed.arenaCheers === bestBombCost && def < bestBombDeficit)
      ) {
        bestBombCost = parsed.arenaCheers;
        bestBombDeficit = def;
        bestReachableColor = 'CHEER';
      }
    }
    if (
      parsed.arenaEitherCheerOrBoo >= 6 &&
      parsed.arenaCheers === 0 &&
      parsed.arenaBoos === 0 &&
      Math.max(maxNextTurnCheers, maxNextTurnBoos) >= parsed.arenaEitherCheerOrBoo
    ) {
      const defB = Math.max(0, parsed.arenaEitherCheerOrBoo - boos);
      const defC = Math.max(0, parsed.arenaEitherCheerOrBoo - cheers);
      const wantBooSide =
        cheersBecomeBoos ||
        (!boosBecomeCheers &&
          (defB < defC ||
            (defB === defC && maxNextTurnBoos >= maxNextTurnCheers && booDemand >= cheerDemand)));
      const def = wantBooSide ? defB : defC;
      if (parsed.arenaEitherCheerOrBoo > bestBombCost) {
        bestBombCost = parsed.arenaEitherCheerOrBoo;
        bestBombDeficit = def;
        bestReachableColor = wantBooSide ? 'BOO' : 'CHEER';
      }
    }
  }

  // Holding a 12B apex finisher with >= 5 Crowds: concentrate floated taps into BOO until 12B is secured!
  if (hasHighBooApex && boos < maxBooBombReq) {
    return { preferred: 'BOO', booScore: 46, cheerScore: 18 };
  }
  if (bestReachableColor === 'BOO') {
    return { preferred: 'BOO', booScore: 44, cheerScore: 18 };
  }
  if (bestReachableColor === 'CHEER') {
    return { preferred: 'CHEER', cheerScore: 44, booScore: 18 };
  }

  const remBooNeed = Math.max(0, booDemand - boos);
  const remCheerNeed = Math.max(0, cheerDemand - cheers);
  if (remBooNeed > 0 && (remBooNeed > remCheerNeed || (remBooNeed === remCheerNeed && maxSingleBoo >= maxSingleCheer))) {
    return { preferred: 'BOO', booScore: 42, cheerScore: cheerDemand > 0 ? 24 : 18 };
  }
  if (remCheerNeed > 0) {
    return { preferred: 'CHEER', cheerScore: 42, booScore: booDemand > 0 ? 24 : 18 };
  }
  if (booDemand > 0 && booDemand >= cheerDemand) {
    return { preferred: 'BOO', booScore: 38, cheerScore: cheerDemand > 0 ? 26 : 20 };
  }
  if (cheerDemand > 0) {
    return { preferred: 'CHEER', cheerScore: 38, booScore: booDemand > 0 ? 26 : 20 };
  }
  return { preferred: null, cheerScore: 20, booScore: 20 };
}

export function countOpenBoardSlotsForRow(
  state: MatchState,
  playerId: PlayerId,
  row: 'front' | 'back'
): number {
  return countOpenRegularSlots(state, playerId, row);
}

function countOpenRegularSlots(
  state: MatchState,
  playerId: PlayerId,
  row: 'front' | 'back'
): number {
  const p = state.players[playerId];
  const cap = getRowSlotCapacity(state, p, row);
  const slots = row === 'front' ? p.frontSlots : p.backSlots;
  let open = 0;
  for (let i = 0; i < cap; i++) {
    if ((slots[i] ?? null) === null) open += 1;
  }
  return open;
}

/**
 * 1. Kingdom Economy:
 * - kingdomLv tempo (diminishing returns past LV6)
 * - playedMaxKingdomLvThisTurn progress toward End-phase auto level-up
 * - T1-T3 consistent leveling bonus
 * - Orphan S (Use) penalty when unable to also level up at E
 * - curve-matched Kingdom cards in hand & activePayDiscount (Quarry / Wealth)
 */
export function evaluateKingdomEconomy(
  state: MatchState,
  playerId: PlayerId,
  controlled?: BoardCardInstance[],
  genome: BotGenome = GUIDELINE_GENOME,
  _matchup?: MatchupContext
): number {
  const p = state.players[playerId];
  if (!hasFactionAccess(p, 'Kingdom', 0, undefined, state)) return 0;

  const w = genome.weights;
  let score = 0;
  const lv = p.resources.kingdomLv;
  const isDeclaredKingdomCore = (p.loyalty.Kingdom ?? 0) >= 2;
  let maxHandKingdomLv = isDeclaredKingdomCore ? 6 : 1;
  for (let i = 0; i < p.hand.length; i++) {
    const hc = p.hand[i];
    if (hc.isMpCard || !cardHasFaction(hc, 'Kingdom')) continue;
    const hLv = parseKingdomLevelCost(hc.cost);
    if (hLv !== null && hLv > maxHandKingdomLv) {
      maxHandKingdomLv = hLv;
    }
  }
  const targetLvCap = isDeclaredKingdomCore
    ? Math.min(9, Math.max(6, maxHandKingdomLv))
    : Math.min(9, Math.max(1, maxHandKingdomLv));
  // Core tempo value of Kingdom LV (extends smoothly up to LV8-9 when holding Castle / Firestorm,
  // while non-Kingdom Purity/Chimera LR0 splashes cap LV value strictly at their actual hand Kingdom LV!)
  const coreLv = Math.min(lv, targetLvCap);
  const extraLv = Math.max(0, lv - targetLvCap);
  score += (coreLv - 1) * 5.2 + (isDeclaredKingdomCore ? extraLv * 2.2 : 0);

  // Progress toward End-phase auto level-up this turn
  const hasLeveledOrWillAutoLevel =
    p.kingdomLeveledThisTurn ||
    (state.activePlayer === playerId && p.playedMaxKingdomLvThisTurn >= lv);

  if (isDeclaredKingdomCore || lv < targetLvCap) {
    if (p.kingdomLeveledThisTurn) {
      score += 2.4;
    } else if (state.activePlayer === playerId && p.playedMaxKingdomLvThisTurn >= lv) {
      score += 5.4;
    }
  }

  // Designer guideline: Turn 1-3 consistent natural curve leveling is critical
  // (do not double-count S (Use) draw/combat skips here so Even Kingdom doesn't starve itself of cards)
  if (
    state.turnNumber <= 3 &&
    hasLeveledOrWillAutoLevel &&
    !p.kingdomSkippedBattleAndDraw &&
    w.kingdomEarlyLevelBonus > 0
  ) {
    score += w.kingdomEarlyLevelBonus;
  }

  // Curve-matched Kingdom cards in hand
  let curveMatches = 0;
  let prevLvMatches = 0;
  let hasNextOrCurrentLvKingdomInHand = false;
  for (let i = 0; i < p.hand.length; i++) {
    const c = p.hand[i];
    if (c.isMpCard || !cardHasFaction(c, 'Kingdom')) continue;
    const cardLv = parseKingdomLevelCost(c.cost);
    if (cardLv === null) continue;
    if (cardLv >= lv) {
      hasNextOrCurrentLvKingdomInHand = true;
    }
    if (cardLv <= lv) {
      score += 1.4;
      curveMatches += 1;
      if (cardLv === lv - 1) prevLvMatches += 1;
    } else if (cardLv === lv + 1) {
      score += 0.9;
    } else if (cardLv > lv + 2 && !isDeclaredKingdomCore) {
      score -= 0.7;
    }
  }

  // Active Pay discount (e.g., Quarry / Wealth)
  if (p.activePayDiscount && p.activePayDiscount.amount > 0) {
    const usableMult = curveMatches > 0 || p.hand.some((c) => !c.isMpCard) ? 2.4 : 0.8;
    score += p.activePayDiscount.amount * usableMult;
  }

  // Kingdom L2 S (Use) skips BOTH Draw phase AND Combat phase this turn!
  // Designer guideline: NEVER trigger S (Use) unless you can ALSO level up at E this turn
  // ("Even Kingdom" double-leveling).
  if (p.kingdomSkippedBattleAndDraw && state.activePlayer === playerId && state.phase !== 'E') {
    const board = controlled ?? collectControlledBoardCards(state, playerId);
    let frontAtk = 0;
    for (let i = 0; i < board.length; i++) {
      const b = board[i];
      if (b.row === 'front' && !isBoardCardInactive(b) && (b.currentAtk ?? 0) > 0) {
        frontAtk += b.currentAtk ?? 0;
      }
    }

    // After S (Use), lv has already incremented by 1. To ALSO level at E (either via Auto play
    // or E Discard Level), we need playedMaxKingdomLvThisTurn >= lv OR a Kingdom card in hand
    // with LV >= lv.
    const canAlsoLevelAtE =
      p.playedMaxKingdomLvThisTurn >= lv || hasNextOrCurrentLvKingdomInHand;

    const safeToPushHighLv =
      maxHandKingdomLv >= 8 &&
      lv <= targetLvCap &&
      frontAtk <= 2 &&
      p.life > (_matchup?.dangerHpThreshold ?? 4);
    const lostCombatPenalty = frontAtk * (safeToPushHighLv ? 1.6 : 3.5);

    if (!canAlsoLevelAtE && w.kingdomOrphanSUsePenalty > 0) {
      // Orphan S (Use): skipped Draw + Combat and CANNOT even double-level at E!
      score -= w.kingdomOrphanSUsePenalty + lostCombatPenalty + (p.hand.length <= 3 ? 6.0 : 3.5);
    } else if (canAlsoLevelAtE && w.kingdomOrphanSUsePenalty > 0) {
      // Valid Even Kingdom double-level line: worthwhile early (LV <= 4) OR when pushing toward
      // LV8-9 closers (Castle / Firestorm) at safe HP without forfeiting heavy Front combat!
      const lostDrawPenalty = p.hand.length <= 3 ? 7.2 : safeToPushHighLv ? 3.8 : 4.6;
      const hadCurvePenalty = prevLvMatches > 0 ? (safeToPushHighLv ? 1.8 : 3.8) : 0;
      const doubleLevelCredit =
        (prevLvMatches === 0 && lv <= 4 && p.hand.length >= 4) || safeToPushHighLv ? 2.4 : 0.0;
      score += doubleLevelCredit - lostDrawPenalty - lostCombatPenalty - hadCurvePenalty;
    } else {
      // Baseline behavior (gen-000)
      const lostDrawPenalty = p.hand.length <= 3 ? 7.5 : 4.8;
      const hadCurvePenalty = prevLvMatches > 0 ? 3.5 : 0;
      score -= lostDrawPenalty + lostCombatPenalty + hadCurvePenalty;
    }
  }

  return score * w.kingdomWeight;
}

/**
 * 2. Sorcerers Economy:
 * - Hand MP buffer (sweet spot 3..7, penalize 0 MP when holding Sorcerers)
 * - Early draw greed (T1-T4) & Mana Battery reserve MP
 * - Attached MP on active Drain / MP-scaling units
 * - Unproductive recursion cycle penalty & Oblivion fuel
 */
export function evaluateSorcerersEconomy(
  state: MatchState,
  playerId: PlayerId,
  controlled?: BoardCardInstance[],
  genome: BotGenome = GUIDELINE_GENOME,
  _matchup?: MatchupContext
): number {
  const p = state.players[playerId];
  if (!hasFactionAccess(p, 'Sorcerers', 0, undefined, state)) return 0;

  const w = genome.weights;
  let score = 0;
  const handMp = getHandMpCardsCount(p);
  const discardMp = p.discard.filter((c) => c.isMpCard).length;
  const faceupCount = p.hand.length - handMp;
  const board = controlled ?? collectControlledBoardCards(state, playerId);
  const wantsMp = playerWantsSorcererMp(state, playerId, board);
  if (!wantsMp) {
    // Non-Sorcerers deck with incidental LR0 access (e.g. 0-cost Inept Follower splash):
    // MP cards already contribute 0 in evaluateHandAndDeck, so returning 0 here denies all MP bonus
    // without making an opponent think stripping an MP card from our hand "helps" us!
    return 0;
  }
  const hasSorcL1 = hasFactionAccess(p, 'Sorcerers', 1, undefined, state);
  const hasSorcNeed =
    p.hand.some((c) => !c.isMpCard && cardHasFaction(c, 'Sorcerers')) ||
    board.some((b) => instHasFaction(b, 'Sorcerers'));

  let totalAttachedMp = 0;
  for (let i = 0; i < board.length; i++) {
    totalAttachedMp += board[i].attachedMp.length;
  }

  // Hand MP buffer: builds cleanly to 3 recoverable MP (the Sorcerers L3 draw floor & core spell threshold),
  // then tapers 4th-6th MP when `faceupCount <= 1` so Turn 1 never converts its entire spell hand into MP!
  if (handMp === 0 && (!hasSorcL1 || discardMp === 0) && totalAttachedMp === 0 && hasSorcNeed) {
    score -= 3.5;
  } else if (handMp <= 3) {
    score += handMp * 3.55;
  } else if (handMp === 4) {
    score += 10.65 + (faceupCount >= 2 ? 3.45 : faceupCount === 1 ? 1.9 : 1.1);
  } else if (handMp === 5) {
    const fourth = faceupCount >= 2 ? 3.45 : faceupCount === 1 ? 1.9 : 1.1;
    score += 10.65 + fourth + (faceupCount >= 2 ? 3.1 : 1.05);
  } else if (handMp <= 7) {
    const baseFive = faceupCount >= 2 ? 17.2 : faceupCount === 1 ? 13.6 : 12.8;
    const midRate = faceupCount >= 2 ? 1.7 : 0.75;
    score += baseFive + (handMp - 5) * midRate;
  } else {
    score += 20.6 + (handMp - 7) * 0.25;
  }

  // Sorcerers L1 D (Auto) returns ALL MP cards in Discard to Hand every Draw phase:
  // value Discard MP as next-turn recoverable MP (slightly below live Hand MP so MP isn't wasted,
  // without penalizing actually casting Sorcerers spells!).
  if (hasSorcL1 && discardMp > 0) {
    score += Math.min(discardMp, 6) * 2.45 + Math.max(0, discardMp - 6) * 0.4;
  }

  // Encourage keeping playable non-MP spells/minions in hand (rewards 3MP -> Draw 1 when empty-handed!)
  if (faceupCount === 0 && handMp >= 2) {
    score -= 4.0;
  } else if (faceupCount === 1 && handMp >= 4) {
    score -= 1.8;
  }

  // Designer guideline: T1-T4 Sorcerers greed for draw & card flow while growing MP.
  // Count live board deployments + recoverable Discard MP alongside Hand so playing cards on T1-T4 isn't penalized!
  if (w.sorcerersEarlyDrawGreed > 0 && state.turnNumber <= 4) {
    const activeFlow = Math.min(
      p.hand.length + (hasSorcL1 ? discardMp : 0) + board.length + totalAttachedMp,
      8
    );
    score += activeFlow * (w.sorcerersEarlyDrawGreed * 0.4);
    if (handMp + (hasSorcL1 ? discardMp : 0) >= 3 && p.deck.length >= 6) {
      score += w.sorcerersEarlyDrawGreed * 0.35;
    }
  }

  // Reserve MP from Mana Battery HP >= 2
  const reserveHp = getManaBatteryReserveHp(p);
  const safeBatteryMp = reserveHp > 0 ? Math.max(0, reserveHp - 1) : 0;
  if (reserveHp > 0) {
    score += safeBatteryMp * 1.15 + 2.0;
  }

  // Sorcerers L3+ skips the normal Draw-phase 1-card draw (phases.ts: Sorcerers L3 -1 draw),
  // relying on `3 MP -> Draw 1` + `Sorcerers L1 D (Auto)` Discard-MP recovery as its permanent draw engine!
  // Never strand ourselves at 0 playable non-MP hand cards AND < 3 recoverable MP (Hand MP + Discard MP + safe Battery)!
  if (hasFactionAccess(p, 'Sorcerers', 3, undefined, state)) {
    const recoverableMp = handMp + discardMp + safeBatteryMp;
    const hasActiveOverloadOrDraw = board.some((b) => {
      if (isBoardCardInactive(b) || b.effectsDisabled) return false;
      if (isOneShotSelfObliterateDrawSpell(b.card)) return true;
      if (
        !b.exhausted &&
        isOblivionToHandRetrieveSpell(b.card) &&
        p.oblivion.length > 0 &&
        b.attachedMp.length + handMp + safeBatteryMp >= 3
      ) {
        return true;
      }
      const bEff = (b.card.effects ?? '').toLowerCase();
      if (!bEff.includes('draw ')) return false;
      if (bEff.includes('drain ')) {
        const reqDrain = Math.max(1, analyzeSorcererMpNeeds(b.card).fixedMinDrain);
        return b.attachedMp.length + handMp + safeBatteryMp >= reqDrain;
      }
      return true;
    });
    if (faceupCount === 0 && !hasActiveOverloadOrDraw && recoverableMp < 3 && p.deck.length > 0) {
      score -= (3 - recoverableMp) * 7.5;
    }
  }

  const oppId: PlayerId = playerId === 'P1' ? 'P2' : 'P1';
  const oppHasBuilding = [...state.players[oppId].frontSlots, ...state.players[oppId].backSlots].some(
    (b) => b !== null && isBuildingCard(b.card)
  );

  // Attached MP on active Drain / MP-scaling board units + sub-threshold SRR01 anti-brick check
  for (let i = 0; i < board.length; i++) {
    const inst = board[i];
    if (isBoardCardInactive(inst)) continue;

    const attCount = inst.attachedMp.length;
    if (attCount > 0) {
      const mpNeeds = analyzeSorcererMpNeeds(inst.card, {
        isTransformedMimic: Boolean(inst.mimicOriginalCard),
        opponentHasBuilding: oppHasBuilding,
      });
      if (mpNeeds.scalesWithMp) {
        score += Math.min(attCount, 6) * 3.8 + Math.max(0, attCount - 6) * 0.8;
      } else if (mpNeeds.fixedMinDrain >= 2 && attCount < mpNeeds.fixedMinDrain) {
        // Sub-threshold attached MP (`0 < attCount < fixedMinDrain`, even if Mana Battery is currently alive!)
        // permanently locks out `ATTACH_MP_BATCH` under SRR01 once Battery leaves: award near-zero MP value!
        score += attCount * 0.2;
      } else if (isBoardDrainDrawTwoSpell(inst.card)) {
        // Pure `Drain 3 -> Draw 2` spells (e.g. Conjure): value attached MP slightly above Discard MP (2.75 > 2.45)
        // so firing `Drain 3 -> Draw 2` ALWAYS nets a huge positive gain (+7.5) instead of hoarding attached MP!
        const usefulCap = mpNeeds.desired;
        score += Math.min(attCount, usefulCap) * 2.75 + Math.max(0, attCount - usefulCap) * 0.45;
      } else if (isOblivionToHandRetrieveSpell(inst.card)) {
        // `E (Exh): Drain 3 -> Return Oblivion card to Hand` (Reconstitute):
        // Before End phase (while unexhausted and Oblivion has targets), value up-to-3 attached MP above
        // Hand MP (3.95 > 3.55) so 2-ply Group/Regroup search eagerly fuels it; during End phase (or once
        // exhausted), value at 2.65 (> 2.45 Discard MP) so draining 3 MP to retrieve to Hand always fires!
        const usefulCap = mpNeeds.desired;
        const readyPreEnd =
          !inst.exhausted &&
          !inst.effectsDisabled &&
          p.oblivion.length > 0 &&
          state.activePlayer === playerId &&
          state.phase !== 'E';
        const perMpVal = readyPreEnd ? 3.95 : 2.65;
        score += Math.min(attCount, usefulCap) * perMpVal + Math.max(0, attCount - usefulCap) * 0.45;
      } else if (mpNeeds.desired > 0) {
        const eff = inst.card.effects.toLowerCase();
        const usefulCap = eff.includes('(use)') ? Math.min(mpNeeds.desired + 1, 5) : mpNeeds.desired;
        score += Math.min(attCount, usefulCap) * 3.8 + Math.max(0, attCount - usefulCap) * 0.65;
      } else if (Boolean(inst.mimicOriginalCard)) {
        // Transformed Mimic uses its attached MP as a passive destruction-prevention shield (reverts to Back on destroy)!
        score += Math.min(attCount, 1) * 3.25 + Math.max(0, attCount - 1) * 0.65;
      } else {
        // Non-Drain minions & untransformed Mimic do not benefit from trapping Hand MP!
        score += Math.min(attCount, 3) * 0.45;
      }
    }

    // Penalize sitting on negative-engine recursion spells ONLY when Oblivion is empty and deck is healthy
    if (w.sorcerersCycleLoopPenalty > 0 && p.oblivion.length === 0) {
      const prior = lookupCardPrior(genome, inst.card);
      if (prior && (prior.boardEngineBonus ?? 0) < 0 && p.deck.length > 10) {
        score -= w.sorcerersCycleLoopPenalty * 0.35;
      }
    }
  }

  // Oblivion fuel: keep non-draw `(Obl)` replay spells valued at 1.4, while draw-2 `E (Obl)` return-to-hand
  // spells only score 0.15 in Oblivion so returning them to Hand at End phase is strictly net-positive!
  const oblLen = p.oblivion.length;
  if (oblLen > 0) {
    score += Math.min(oblLen, 8) * 0.1;
    let nonReturnOblCount = 0;
    let returnHandOblCount = 0;
    for (let i = 0; i < oblLen; i++) {
      const obc = p.oblivion[i];
      if (obc.effects.includes('(Obl)')) {
        if (isOneShotSelfObliterateDrawSpell(obc)) {
          returnHandOblCount += 1;
        } else {
          nonReturnOblCount += 1;
        }
      }
    }
    score += Math.min(nonReturnOblCount, 3) * 1.4 + Math.min(returnHandOblCount, 2) * 0.15;
  }

  return score * w.sorcerersWeight;
}

/**
 * 3. Arena Economy:
 * - Crowd Member count (capped at 1-3 for BLITZ_LOW decks, 4 for COMBO_HIGH)
 * - Cheer / Boo pool alignment with hand costs on own turn AND opponent-turn banking!
 * - Sidelined opponent threats waiting to return to Front
 * - Front-cap (1 vs 3) efficiency & overflow loss avoidance
 */
export function evaluateArenaEconomy(
  state: MatchState,
  playerId: PlayerId,
  controlled?: BoardCardInstance[],
  genome: BotGenome = GUIDELINE_GENOME,
  matchup?: MatchupContext
): number {
  const p = state.players[playerId];
  if (!hasFactionAccess(p, 'Arena', 0, undefined, state)) return 0;

  const w = genome.weights;
  let score = 0;
  const board = controlled ?? collectControlledBoardCards(state, playerId);

  let crowdCount = 0;
  let readyCrowds = 0;
  let sidelinedThreats = 0;
  for (let i = 0; i < board.length; i++) {
    const inst = board[i];
    if (isCrowdMember(inst)) {
      crowdCount += 1;
      if (!inst.exhausted) readyCrowds += 1;
    } else if (inst.customFlags?.sidelinedOpponentCard) {
      sidelinedThreats += 1;
      score += 3.0 + (inst.card.atk ?? 0) * 0.6 + (inst.card.hp ?? 0) * 0.4;
    }
  }

  // Cheer / Boo demand from hand (checked before crowdCap so 8C / 12B ramp decks scale to 6-7 Crowds!)
  const declaredCount = getDeclaredFactionCount(p);
  let wantCheer = 0;
  let wantBoo = 0;
  let wantEither = 0;
  let maxSingleArenaCost = 0;
  for (let i = 0; i < p.hand.length; i++) {
    const c = p.hand[i];
    if (c.isMpCard) continue;
    const parsed = parseCardCost(c, declaredCount);
    wantCheer += parsed.arenaCheers;
    wantBoo += parsed.arenaBoos;
    wantEither += parsed.arenaEitherCheerOrBoo;
    const singleMax = Math.max(
      parsed.arenaCheers,
      parsed.arenaBoos,
      parsed.arenaEitherCheerOrBoo
    );
    if (singleMax > maxSingleArenaCost) maxSingleArenaCost = singleMax;
  }

  const wantsCrowds = playerWantsArenaCrowds(state, playerId, board);
  if (!wantsCrowds) {
    // Non-Arena deck with incidental LR0 access (e.g. 0-cost Opening Combatant splash in Gene Converter!):
    // Crowd Members already contribute 0 board presence, so returning 0 Crowd bonus denies sidelining!
    return score * w.arenaWeight;
  }

  // Dynamic curve-driven Crowd Member scaling:
  // Blitz Agro peaks at 2-3 Crowds, Midrange/Legends at 5-6, and 12B double-Dino Ramp scales up to 8-10!
  const crowdTarget = computeDesiredArenaCrowdTarget(state, playerId, genome, matchup);
  const isLowCurveCrowd = crowdTarget.desiredCrowds <= 3;
  const perCrowdValue = isLowCurveCrowd ? 3.2 : 5.05;
  const scoreCrowdCount = (count: number): number => {
    const base = Math.min(count, crowdTarget.desiredCrowds);
    const mid = Math.max(
      0,
      Math.min(count, crowdTarget.maxUsefulCrowds) - crowdTarget.desiredCrowds
    );
    const far = Math.max(0, count - crowdTarget.maxUsefulCrowds);
    return (
      (base * perCrowdValue + mid * (perCrowdValue * 0.56) + far * 0.55) * w.arenaCrowdWeight
    );
  };
  score += scoreCrowdCount(crowdCount);

  // Pre-Combat (`S` / `D` / `G`) Imminent Crowd-Refill Credit:
  // Unexhausted Front `play crowd members from your discard equal to the damage` finishers
  // (whether deployed in Group OR flipped in Draw via `ARENA_D_HEADLINE` alongside a 1st Dinosaur!)
  // refill up to `min(readyRefillAtk, eligibleDiscard)` Crowd Members in Combat (`C`).
  // Crediting 85% in `S`/`D`/`G` (and 0% in `C`, where attacking realizes 100% real Crowds!)
  // eliminates 1-ply Crowd-wipe blindness without creating any Combat pass cliff!
  if (
    state.activePlayer === playerId &&
    (state.phase === 'S' || state.phase === 'D' || state.phase === 'G' || state.phase === 'R') &&
    !p.kingdomSkippedBattleAndDraw &&
    p.cannotAttackUntilStartOf === null
  ) {
    const isThisTurnPreCombat =
      state.phase === 'S' ||
      state.phase === 'D' ||
      state.phase === 'G' ||
      (state.phase === 'R' && (p.extraCombatPhasesQueued ?? 0) > 0);
    const opp = otherPlayer(playerId);
    const oppP = state.players[opp];
    const turn1NoTarget =
      isThisTurnPreCombat &&
      state.turnNumber === 1 &&
      state.firstPlayer === playerId &&
      [...oppP.frontSlots, ...oppP.backSlots].every((s) => s === null);
    if ((!oppP.preventBattleDamageUntilStart || !isThisTurnPreCombat) && !turn1NoTarget) {
      let readyRefillAtk = 0;
      for (let i = 0; i < p.frontSlots.length; i++) {
        const inst = p.frontSlots[i];
        if (
          inst &&
          (!inst.exhausted || !isThisTurnPreCombat) &&
          !isBoardCardInactive(inst) &&
          !inst.effectsDisabled &&
          isArenaSelfWipeCrowdRefillFinisher(inst.card)
        ) {
          readyRefillAtk += Math.max(0, getEffectiveBoardAtk(state, playerId, inst) ?? 0);
        }
      }
      if (readyRefillAtk > 0) {
        const eligibleDiscard = p.discard.filter(
          (dc) => !dc.isMpCard && dc.faceState !== 'VOID'
        ).length;
        const expectedRefill = Math.min(readyRefillAtk, eligibleDiscard);
        if (expectedRefill > 0) {
          const imminentCrowdGain = Math.max(
            0,
            scoreCrowdCount(crowdCount + expectedRefill) - scoreCrowdCount(crowdCount)
          );
          const refillDiscount = isThisTurnPreCombat ? 0.85 : 0.58;
          const entersUnexhaustedBonus = hasFactionAccess(p, 'Arena', 2, undefined, state)
            ? expectedRefill * (isThisTurnPreCombat ? 0.75 : 0.45)
            : 0;
          score += imminentCrowdGain * refillDiscount + entersUnexhaustedBonus;
        }
      }
    }
  }

  const cheers = Math.max(0, p.resources.arenaCheers);
  const boos = Math.max(0, p.resources.arenaBoos);
  const dHeadlineBomb =
    state.activePlayer === playerId && state.phase === 'D'
      ? findDrawPhaseHeadlineCrowdBomb(state, playerId, board)
      : null;
  if (dHeadlineBomb) {
    wantCheer = Math.max(wantCheer, dHeadlineBomb.reqCheers);
    wantBoo = Math.max(wantBoo, dHeadlineBomb.reqBoos);
  }
  // Active player in D (with Headline bomb), G, C, or R can spend Cheers/Boos THIS turn!
  const canSpendThisTurn =
    state.activePlayer === playerId &&
    (state.phase === 'G' ||
      state.phase === 'C' ||
      state.phase === 'R' ||
      (state.phase === 'D' && dHeadlineBomb !== null));

  const alignedCheers = Math.min(cheers, wantCheer + wantEither);
  const excessCheers = Math.max(0, cheers - alignedCheers);
  const alignedBoos = Math.min(
    boos,
    wantBoo + Math.max(0, wantEither - Math.max(0, alignedCheers - wantCheer))
  );
  const excessBoos = Math.max(0, boos - alignedBoos);

  if (canSpendThisTurn) {
    const dangerHp = matchup?.dangerHpThreshold ?? 4;
    const spendStatus = hasSpendableArenaTargetThisTurn(state, playerId, board, dangerHp);
    // Continuous unexhausted Crowd potential (`1.15` + `0.40` presence = `1.55` tap cost) with
    // zero discontinuity when unlocking a live bomb, monotonic `+0.40..+0.60` gain per spendable tap,
    // and deficit-only `-3.4` wall below `reservedFloatCrowds`!
    score += readyCrowds * 1.15;
    if (
      spendStatus.reservedFloatCrowds > 0 &&
      !spendStatus.hasLiveHighBooBombNow &&
      !spendStatus.hasLiveHighCheerBombNow
    ) {
      const floatFloor = Math.min(crowdCount, spendStatus.reservedFloatCrowds);
      const shortfall = Math.max(0, floatFloor - readyCrowds);
      score -= shortfall * 3.4;
    }
    const spendRate = state.phase === 'R' ? 1.95 : 2.15;
    if (spendStatus.canSpendAny) {
      const ownAlignedCheers = spendStatus.hasCrowdFueledScaler
        ? alignedCheers
        : Math.min(cheers, spendStatus.maxSingleCheerReqNow);
      const ownExcessCheers = Math.max(0, cheers - ownAlignedCheers);
      const ownAlignedBoos = spendStatus.hasCrowdFueledScaler
        ? alignedBoos
        : Math.min(boos, spendStatus.maxSingleBooReqNow);
      const ownExcessBoos = Math.max(0, boos - ownAlignedBoos);
      score += ownAlignedCheers * spendRate + Math.min(ownExcessCheers, 3) * 0.45;
      score += ownAlignedBoos * spendRate + Math.min(ownExcessBoos, 3) * 0.45;
      if (spendStatus.bestLiveBombReq >= 5) {
        const focusNow =
          spendStatus.bestLiveBombColor === 'BOO'
            ? ownAlignedBoos
            : spendStatus.bestLiveBombColor === 'CHEER'
              ? ownAlignedCheers
              : Math.max(ownAlignedCheers, ownAlignedBoos);
        score += Math.min(focusNow, spendStatus.bestLiveBombReq) * 0.55;
      }
    } else {
      if (state.phase === 'C') {
        score += alignedCheers * 1.65 + Math.min(excessCheers, 3) * 0.35;
        score += alignedBoos * 1.65 + Math.min(excessBoos, 3) * 0.35;
      }
      if (wantCheer + wantBoo + wantEither > 0 && spendStatus.reservedFloatCrowds === 0) {
        score += readyCrowds * 1.25;
      }
    }
  } else if (state.activePlayer !== playerId && w.arenaOpponentTurnBankBonus > 0) {
    const highPayoffBoost = Math.max(maxSingleArenaCost, crowdTarget.maxArenaCost) >= 8 ? 1.28 : 1.0;
    const bankRate = w.arenaOpponentTurnBankBonus * 0.56 * highPayoffBoost;
    const tapPlan = scoreOpponentTurnArenaCrowdResource(state, playerId);
    const focusPool =
      tapPlan.preferred === 'BOO'
        ? alignedBoos
        : tapPlan.preferred === 'CHEER'
          ? alignedCheers
          : Math.max(alignedCheers, alignedBoos);
    const directionalBonus =
      maxSingleArenaCost >= 6
        ? tapPlan.preferred === 'BOO'
          ? alignedBoos * 0.48
          : tapPlan.preferred === 'CHEER'
            ? alignedCheers * 0.48
            : 0
        : 0;
    const concentrationBonus = focusPool >= 3 ? (focusPool - 2) * 0.32 : 0;
    score +=
      (alignedCheers + alignedBoos) * bankRate +
      directionalBonus +
      concentrationBonus +
      Math.min(excessCheers + excessBoos, 3) * (bankRate * 0.45);
  }

  // Front-cap & temporary over-cap Headlining efficiency:
  // Before Regroup (`D`, `G`, `C`), temporarily Headlining attackers past Front cap is LEGAL and PROFITABLE
  // because they get to attack in Combat (lethal, profitable trades back under cap, or End-phase +Boo/+Cheer pop)!
  // Only penalize 0-ATK non-attackers overflowing pre-Combat, or valuable excess Front units still stranded in R/E!
  const rowFrontCap = getRowSlotCapacity(state, p, 'front');
  const arenaFrontInfo = getArenaActiveFrontSlotInfo(state, playerId);
  let nonIgnoredFront = 0;
  let zeroAtkFrontOverflow = 0;
  let expendableOneHpFront = 0;
  for (let i = 0; i < p.frontSlots.length; i++) {
    const inst = p.frontSlots[i];
    if (!inst) continue;
    if (!doesInstanceIgnoreSlotLimit(inst, 'front')) {
      nonIgnoredFront += 1;
    }
    const fAtk = getEffectiveBoardAtk(state, playerId, inst) ?? 0;
    const fHp = getEffectiveBoardHp(inst) ?? 0;
    if (fAtk === 0 && Boolean(inst.customFlags?.tempHeadlineHp)) {
      zeroAtkFrontOverflow += 1;
    } else if (Boolean(inst.customFlags?.isClown) || (fAtk <= 1 && fHp <= 1)) {
      expendableOneHpFront += 1;
    }
  }
  const excessRow = Math.max(0, nonIgnoredFront - rowFrontCap);
  const excessArena =
    arenaFrontInfo.arenaCap !== null
      ? Math.max(0, arenaFrontInfo.activeArenaFront - arenaFrontInfo.arenaCap)
      : 0;
  const totalExcess = Math.max(excessRow, excessArena);

  if (totalExcess > 0) {
    const preCombatCanAttack =
      state.activePlayer === playerId &&
      (state.phase === 'D' || state.phase === 'G' || state.phase === 'C') &&
      !p.kingdomSkippedBattleAndDraw &&
      p.cannotAttackUntilStartOf === null;
    if (preCombatCanAttack) {
      score -= zeroAtkFrontOverflow * 6.5 + Math.max(0, totalExcess - zeroAtkFrontOverflow) * 0.6;
    } else if ((p.extraCombatPhasesQueued ?? 0) > 0) {
      score -= zeroAtkFrontOverflow * 5.0;
    } else {
      const softPopExcess = Math.min(totalExcess, expendableOneHpFront + zeroAtkFrontOverflow);
      const hardLossExcess = Math.max(0, totalExcess - softPopExcess);
      score -= hardLossExcess * 6.8 + softPopExcess * 1.4;
    }
  } else if (rowFrontCap === 1 && nonIgnoredFront === 1 && sidelinedThreats === 0) {
    score += 0.6;
  }

  return score * w.arenaWeight;
}

/**
 * 4. Machines Economy:
 * - Permanent Material ramp (with anti-hoard penalty when board is empty/thin!)
 * - Pool Power vs Stored Power (strongly values Stored > Unstored before End phase)
 * - Drone swarm momentum & Store capacity utilization
 */
export function evaluateMachinesEconomy(
  state: MatchState,
  playerId: PlayerId,
  controlled?: BoardCardInstance[],
  genome: BotGenome = GUIDELINE_GENOME,
  _matchup?: MatchupContext
): number {
  const p = state.players[playerId];
  if (!hasFactionAccess(p, 'Machines', 0, undefined, state)) return 0;

  const w = genome.weights;
  let score = 0;
  const material = Math.max(0, p.resources.machineMaterial);
  const poolPower = Math.max(0, p.resources.machinePower);
  const storedPower = getStoredMachinePowerInState(state, playerId);

  const board = controlled ?? collectControlledBoardCards(state, playerId);
  let droneCount = 0;
  let activeFrontCount = 0;
  let totalStoreCap = 0;
  let initializeEngineCount = 0;

  for (let i = 0; i < board.length; i++) {
    const inst = board[i];
    const inactive = isBoardCardInactive(inst);
    if (inst.card.faceState === 'DRONE') {
      droneCount += 1;
    }
    if (inst.row === 'front' && !inactive) {
      activeFrontCount += 1;
    }
    const cap = getStoreCapacityForInstance(inst);
    if (cap > 0) {
      totalStoreCap += cap;
    }
    if (!inactive && inst.card.effects.toLowerCase().includes('initialize')) {
      initializeEngineCount += 1;
    }
  }

  // Permanent Material ramp (diminishing sharply above 5 so Drones beat excess hoarding)
  score += Math.min(material, 5) * 2.8 + Math.max(0, material - 5) * 0.6;

  // Designer guideline: penalize Material Hoard / Hand-Cap Bleed anti-pattern!
  const isEndRisk =
    state.activePlayer !== playerId || state.phase === 'R' || state.phase === 'E';
  if (w.machinesMaterialHoardPenalty > 0 && material >= 5) {
    const boardThin = activeFrontCount + droneCount <= 1;
    if (boardThin) {
      score -= (material - 4) * w.machinesMaterialHoardPenalty;
    }
    const nonMpHand = p.hand.filter((c) => !c.isMpCard).length;
    const handLimit = getEndPhaseHandLimit(p, state);
    if (isEndRisk && nonMpHand > handLimit) {
      score -= (nonMpHand - handLimit) * (w.machinesMaterialHoardPenalty * 1.15);
    }
  }

  // Stored Power persists across turns while Pool Power clears at End phase.
  // Keep marginal Power value realistic (1.35/P up to 6, 0.65/P for 7..10) so storing unused
  // Power before End phase is still strongly rewarded (+1.10/P vs pool), without pricing out
  // 6P-10P payoff spells & minions (e.g. removal, global ATK boosters, heavy bodies)!
  const poolWeight = isEndRisk ? 0.25 : 0.95;
  const storedCore = Math.min(storedPower, 6);
  const storedMid = Math.min(Math.max(0, storedPower - 6), 4);
  const storedHigh = Math.max(0, storedPower - 10);
  score += storedCore * 1.35 + storedMid * 0.65 + storedHigh * 0.2;
  score += Math.min(poolPower, 10) * poolWeight;

  // Drone army & Store capacity utilization
  score +=
    (Math.min(droneCount, 5) * 1.9 + Math.max(0, droneCount - 5) * 0.6) *
    w.machinesDroneWeight;
  score += Math.min(totalStoreCap, 8) * 1.1;
  if (totalStoreCap > 0 && storedPower > 0) {
    score += Math.min(1, storedPower / totalStoreCap) * 1.5;
  }

  // Early Initialize acceleration bonus
  if (w.machinesInitAccelBonus > 0 && state.turnNumber <= 4 && initializeEngineCount > 0) {
    score += Math.min(initializeEngineCount, 2) * (w.machinesInitAccelBonus * 0.7);
  }

  return score * w.machinesWeight;
}

/**
 * 5. Chronites Economy:
 * - chroniteCn pool + set-aside CN cards
 * - Past/Future board coverage & Aging/Revert DUR timing
 * - Avoidable full-row Age/Revert collision penalty
 * - Early draw/engine setup bonus & L4 protection awareness
 */
export function evaluateChronitesEconomy(
  state: MatchState,
  playerId: PlayerId,
  controlled?: BoardCardInstance[],
  genome: BotGenome = GUIDELINE_GENOME,
  _matchup?: MatchupContext
): number {
  const p = state.players[playerId];
  if (!hasFactionAccess(p, 'Chronites', 0, undefined, state)) return 0;

  const w = genome.weights;
  let score = 0;
  const cnPool = Math.max(0, p.resources.chroniteCn);
  const setAsideCount = p.chroniteSetAsideCards.length;

  score += Math.min(cnPool, 6) * 2.4 + Math.max(0, cnPool - 6) * 0.8;
  score += Math.min(setAsideCount, 5) * 3.1;

  // L4 protection awareness: keeping set-aside cards fuels L4
  const tier = getEffectiveFactionTier(p, 'Chronites', state) ?? 0;
  if (tier >= 4 && setAsideCount > 0) {
    score += 1.6;
  }

  // Past/Future board coverage & Aging/Revert DUR collision check
  const board = controlled ?? collectControlledBoardCards(state, playerId);
  const openFront = countOpenRegularSlots(state, playerId, 'front');
  const openBack = countOpenRegularSlots(state, playerId, 'back');

  let pastCount = 0;
  let futureCount = 0;
  let agingIntoFrontSoon = 0;
  let agingHeraldOnDestroySoon = 0;
  let revertingIntoBackSoon = 0;
  let chronEngineCount = 0;

  for (let i = 0; i < board.length; i++) {
    const inst = board[i];
    if (!instHasFaction(inst, 'Chronites') || isBoardCardInactive(inst)) continue;

    const eff = inst.card.effects.toLowerCase();
    if (eff.includes('draw ') || eff.includes('herald')) {
      chronEngineCount += 1;
    }

    if (inst.row === 'back') {
      pastCount += 1;
      if (inst.card.linkedCardId && inst.currentDur !== null) {
        if (inst.currentDur === 1) {
          agingIntoFrontSoon += 1;
          if (eff.includes('destroyed') && eff.includes('herald')) {
            agingHeraldOnDestroySoon += 1;
          }
          if (openFront > 0 || w.chronitesFullRowAgePenalty === 0) {
            score += 2.0;
          }
        } else if (inst.currentDur === 2) {
          score += 1.0;
        }
      }
    } else {
      futureCount += 1;
      if (inst.card.linkedCardId && inst.currentDur !== null) {
        if (inst.currentDur >= 2) {
          score += 1.1;
        } else if (inst.currentDur === 1) {
          revertingIntoBackSoon += 1;
          score -= 0.7;
        }
      }
    }
  }

  // Designer guideline: penalize heading into a full-row 1-DUR Age/Revert self-destruction!
  // Soften penalty for Past units with on-destroy Herald payoffs (which still cycle value even if Front is full).
  if (w.chronitesFullRowAgePenalty > 0) {
    const ageOverflow = Math.max(0, agingIntoFrontSoon - openFront);
    const revertOverflow = Math.max(0, revertingIntoBackSoon - openBack);
    if (ageOverflow > 0) {
      const softCount = Math.min(ageOverflow, agingHeraldOnDestroySoon);
      const hardCount = ageOverflow - softCount;
      score -=
        hardCount * w.chronitesFullRowAgePenalty +
        softCount * (w.chronitesFullRowAgePenalty * 0.35);
    }
    if (revertOverflow > 0) {
      score -= revertOverflow * (w.chronitesFullRowAgePenalty * 0.85);
    }
  }

  // Early draw/Herald engine priority
  if (w.chronitesEarlyDrawBonus > 0 && state.turnNumber <= 4) {
    if (chronEngineCount > 0) {
      score += Math.min(chronEngineCount, 2) * (w.chronitesEarlyDrawBonus * 0.65);
    }
    const nonMpHand = p.hand.filter((c) => !c.isMpCard).length;
    if (nonMpHand === 0) {
      score -= w.chronitesEarlyDrawBonus * 1.2;
    }
  }

  if (pastCount > 0 && futureCount > 0) {
    score += 2.2;
  }

  return score * w.chronitesWeight;
}

/**
 * 6. Reanimators Economy:
 * - Discard pile depth toward 8-card threshold (floor(discard / 8))
 * - Living Bury draw procs on own turn
 * - Burying "can't be played from hand" cards into Discard
 * - Deck-out reshuffle wipe guard when holding a large Discard pile
 */
export function evaluateReanimatorsEconomy(
  state: MatchState,
  playerId: PlayerId,
  controlled?: BoardCardInstance[],
  genome: BotGenome = GUIDELINE_GENOME,
  _matchup?: MatchupContext
): number {
  const p = state.players[playerId];
  if (!hasFactionAccess(p, 'Reanimators', 0, undefined, state)) return 0;

  const w = genome.weights;
  let score = 0;
  const discLen = p.discard.length;
  // Preserve FULL value of a stacked Discard even when deck is low so triggering a self-reshuffle
  // (which empties Discard back to 0) is NEVER rewarded by a vanishing cliff penalty!
  const fullThresholds = Math.min(Math.floor(discLen / 8), 3);
  const partialProgress = discLen < 24 ? discLen % 8 : 0;
  score += fullThresholds * 5.2 + partialProgress * 0.55;

  // Modest cushion nudge when deck is tiny (strictly smaller than one Discard threshold!)
  // so the bot avoids gratuitous self-mill without ever preferring a reshuffle wipe.
  if (w.reanimatorsReshuffleRiskPenalty > 0 && discLen >= 8 && p.deck.length <= 3) {
    const cushionPenalty = Math.min(
      2.6,
      (4 - p.deck.length) * Math.min(w.reanimatorsReshuffleRiskPenalty * 0.055, 0.85)
    );
    score -= cushionPenalty;
  }

  // Designer guideline: reward farming Living Bury draw procs on own turn
  if (
    w.reanimatorsLivingBuryBonus > 0 &&
    state.activePlayer === playerId &&
    p.livingBuryDrawsThisTurn > 0
  ) {
    score += Math.min(p.livingBuryDrawsThisTurn, 2) * w.reanimatorsLivingBuryBonus;
  }

  // Living cards in hand (free draw when buried on own turn) & unplayable-from-hand cards
  for (let i = 0; i < p.hand.length; i++) {
    const c = p.hand[i];
    if (c.hasLiving) score += 1.9;
    if (w.reanimatorsDiscardPlayableFodderBonus > 0 && isCantPlayFromHandCard(c)) {
      // Stranded in hand: slight penalty so Burying it into Discard is rewarded
      score -= w.reanimatorsDiscardPlayableFodderBonus * 0.55;
    }
  }

  const board = controlled ?? collectControlledBoardCards(state, playerId);
  for (let i = 0; i < board.length; i++) {
    if (board[i].card.hasLiving) score += 1.0;
  }

  // Reanimate-eligible high-value targets in Discard (fast scan, top 6)
  const tier = getEffectiveFactionTier(p, 'Reanimators', state) ?? 0;
  if (discLen > 0) {
    const targetMult = tier >= 1 ? 1.0 : 0.45;
    let bestTargetsSum = 0;
    let unplayableInDiscardCount = 0;
    let counted = 0;
    for (let i = discLen - 1; i >= 0 && counted < 6; i--) {
      const c = p.discard[i];
      if (c.isMpCard) continue;
      if (isCantPlayFromHandCard(c)) {
        unplayableInDiscardCount += 1;
      }
      if (!isMinionCard(c)) continue;
      if ((c.hp ?? 0) <= 0 && (c.atk ?? 0) <= 0) continue;
      bestTargetsSum += 1.0 + (c.atk ?? 0) * 0.4 + (c.hp ?? 0) * 0.3;
      counted += 1;
    }
    score += bestTargetsSum * 0.55 * targetMult;
    if (w.reanimatorsDiscardPlayableFodderBonus > 0 && unplayableInDiscardCount > 0) {
      score += Math.min(unplayableInDiscardCount, 3) * (w.reanimatorsDiscardPlayableFodderBonus * 0.5);
    }
  }

  return score * w.reanimatorsWeight;
}

/**
 * 7. Gene Hunters Economy:
 * - Controlled Absorbable units & Husk readiness
 * - Row placement discipline: fragile Back engines in Back, Husks/tanks in Front
 * - Husk pop-out insurance on big minions & absorbed Gene count
 */
export function evaluateGeneHuntersEconomy(
  state: MatchState,
  playerId: PlayerId,
  controlled?: BoardCardInstance[],
  genome: BotGenome = GUIDELINE_GENOME,
  _matchup?: MatchupContext
): number {
  const p = state.players[playerId];
  if (!hasFactionAccess(p, 'Gene Hunters', 0, undefined, state)) return 0;

  const w = genome.weights;
  let score = 0;
  const board = controlled ?? collectControlledBoardCards(state, playerId);
  const tier = getEffectiveFactionTier(p, 'Gene Hunters', state) ?? 0;
  const declaredCount = getDeclaredFactionCount(p);

  let hasAbsorbPayoffInHand = false;
  let absorbDemandInHand = 0;
  let nonGhHandCards = 0;
  let handHusks = 0;
  let realNonHuskHandCards = 0;
  for (let i = 0; i < p.hand.length; i++) {
    const c = p.hand[i];
    if (c.faceState === 'HUSK') {
      handHusks += 1;
    } else if (!c.isMpCard) {
      realNonHuskHandCards += 1;
      if (!cardHasFaction(c, 'Gene Hunters')) {
        nonGhHandCards += 1;
      }
      if (parseCardCost(c, declaredCount).geneAbsorb > 0) {
        hasAbsorbPayoffInHand = true;
        absorbDemandInHand += 1;
      }
    }
  }

  const wantsAbsorbFuel = playerWantsGeneHusks(state, playerId, board);

  let totalAbsorbUnits = 0;
  let boardHusks = 0;
  let expendableStartersOnBoard = 0;
  let hasActiveGeneConverter = false;
  let hasActiveGeneOrConsumeHost = false;
  let hasActiveBoardValueEngine = false;
  let activeFrontSelfHuskTriggers = 0;
  for (let i = 0; i < board.length; i++) {
    const inst = board[i];
    const inactive = isBoardCardInactive(inst);
    totalAbsorbUnits += getAbsorbableUnitCountForInstance(inst);
    if (
      inst.card.faceState === 'HUSK' ||
      inst.card.faceState === 'DRONE' ||
      isExpendableEmptyStarterUnit(inst)
    ) {
      expendableStartersOnBoard += 1;
    }
    if (!inactive && !inst.effectsDisabled) {
      if (Boolean(getCardScript(inst.card)?.hooks?.convertsAllControlledCostsToAbsorb)) {
        hasActiveGeneConverter = true;
        hasActiveBoardValueEngine = true;
      }
      const bEff = (inst.card.effects ?? '').toLowerCase();
      if (
        bEff.includes('as husks') ||
        (bEff.includes('search your deck') && bEff.includes('absorb')) ||
        (bEff.includes('initialize') && bEff.includes('draw '))
      ) {
        hasActiveBoardValueEngine = true;
      }
    }

    if (inst.card.faceState === 'HUSK') {
      boardHusks += 1;
      // Designer guideline: chump Husks belong in Front to block
      if (w.geneBackEnginePlacementBonus > 0 && inst.row === 'front' && !inactive) {
        score += 0.7;
      }
    } else if (!inactive) {
      const eff = (inst.card.effects ?? '').toLowerCase();
      // Designer guideline: put fragile Any-row utility/draw engines in Back when Front has cover
      // (avoid starving Front of all blockers in fast/mirror races!)
      if (w.geneBackEnginePlacementBonus > 0) {
        const prior = lookupCardPrior(genome, inst.card);
        const isFragileBackEngine =
          Boolean(prior?.fragileBackEngine) ||
          (inst.card.region === 'Any' &&
            (inst.card.atk ?? 0) <= 1 &&
            (eff.includes('draw ') || eff.includes('convert') || eff.includes('search your deck')));
        if (isFragileBackEngine) {
          const hasFrontCover = p.frontSlots.some(
            (s) => s !== null && s.instanceId !== inst.instanceId && !isBoardCardInactive(s)
          );
          score +=
            inst.row === 'back'
              ? hasFrontCover
                ? w.geneBackEnginePlacementBonus * 0.6
                : w.geneBackEnginePlacementBonus * 0.25
              : hasFrontCover
                ? -w.geneBackEnginePlacementBonus * 0.35
                : 0;
        }
      }

      // Pre-loading 1 Husk underneath an empty deck-to-absorb tutor engine (e.g., Roaming Researcher)
      // means its upcoming S (Auto) can tutor Replicating Slimalgae right before D phase without self-eating!
      if (
        !inst.effectsDisabled &&
        eff.includes('search your deck') &&
        eff.includes('absorb') &&
        inst.absorbedCards.length > 0 &&
        inst.absorbedCards.some((e) => e.faceDownHusk)
      ) {
        score += 2.2;
      }
      // Sustain Gene Converter safely in Back with healthy HP/DUR
      if (
        !inst.effectsDisabled &&
        eff.includes('convert') &&
        eff.includes('gene hunters') &&
        inst.row === 'back' &&
        (getEffectiveBoardHp(inst) ?? 3) >= 2 &&
        (inst.currentDur ?? 3) >= 2
      ) {
        score += 3.0;
      }

      // Leaving a fragile dedicated Tuck-Gene engine (e.g., Slimalgae, Failed Merge, Dinomoss, Fungus)
      // sitting untucked on field invites cheap removal/combat loss instead of activating its Gene!
      if (
        isDedicatedTuckGeneCard(inst.card) &&
        inst.absorbedCards.length === 0 &&
        ((getEffectiveBoardHp(inst) ?? 1) <= 2 || (inst.currentDur !== null && inst.currentDur <= 2))
      ) {
        score -= 2.6;
      }

      // Bounded Dual-Mode Setup Potential for Front temp-absorb cleavers (`Ultimate Lifeform`):
      // Rewards landing cheaply in Front on 2 expendable starters/Husks (`absorbedCards.length >= 2` unlocks
      // 1+2=3 Line-B `Gene S (Auto): Consume 3 -> +2/+2` tuck AND next-turn unexhausted Line-A cleave!),
      // strictly capped at 2 absorbed cards so it NEVER incentivizes wiping >=3-card boards or eating a 1st Husk!
      if (!inst.effectsDisabled && isTempAbsorbScalerCard(inst.card)) {
        if (!inst.exhausted || inst.absorbedCards.length >= 2) {
          const cappedSetupMass = Math.min(inst.absorbedCards.length, 2);
          if (inst.row === 'front') {
            score += 8.5 + cappedSetupMass * 3.6;
          } else if (tier >= 3) {
            score += 1.5 + cappedSetupMass * 1.2;
          }
        } else if (inst.row === 'front') {
          score += 1.5;
        }
      }

      if (inst.absorbedCards.length > 0) {
        const geneSuppressed = areInstanceGeneEffectsSuppressed(inst);
        const stack = analyzeAbsorbedGeneStack(inst);
        if (!geneSuppressed && (stack.activeGeneCount > 0 || stack.repeatableConsumeGeneCount > 0)) {
          hasActiveGeneOrConsumeHost = true;
          if (stack.mandatoryAutoConsumeCount > 0) {
            hasActiveBoardValueEngine = true;
          }
        }
        if (!geneSuppressed && stack.hasFrontSelfHuskGene) {
          activeFrontSelfHuskTriggers += 1;
        }
        const liveScoopCleaveNow =
          (eff.includes('absorb all') || isTempAbsorbScalerCard(inst.card)) &&
          canTempAbsorbUnitSwingBeforeRevert(state, inst);
        for (let j = 0; j < inst.absorbedCards.length; j++) {
          const entry = inst.absorbedCards[j];
          if (entry.faceDownHusk) {
            score += wantsAbsorbFuel ? (liveScoopCleaveNow ? 3.3 : 1.35) : 0.3;
          } else {
            const isStolenEnemy = entry.originalOwner !== playerId;
            const isDedicatedGene =
              Boolean(entry.allEffectsAsGene) || isDedicatedTuckGeneCard(entry.card);
            const isSwallowedOwnPrimaryEngine =
              !isStolenEnemy && isPrimaryOnFieldEngine(entry.card, genome);
            if (isStolenEnemy || isDedicatedGene) {
              score += geneSuppressed ? -2.4 : 4.8;
            } else if (isSwallowedOwnPrimaryEngine) {
              // Never reward swallowing our own live Gene Converter / Researcher / Queen Beever / Cube / Deconstructor!
              score += 0.4;
            } else if (isConsumeThreeGrowSelfDestructGene(entry.card)) {
              // Scored explicitly below based on `inst.absorbedCards.length >= 3` fuel safety!
              score += geneSuppressed ? 0.5 : 1.5;
            } else if (hasEndPhaseFrontSelfHuskGene(entry.card)) {
              // Downside `Gene E (Auto): Turn a minion in your Front into a Husk` is NOT a beneficial Gene!
              score += geneSuppressed ? 1.1 : 0.2;
            } else if (hasCardGeneEffects(entry.card)) {
              score += geneSuppressed ? -1.6 : 2.1;
            } else {
              // Only award +3.3 absorbed-mass bonus when an unexhausted Front temp-absorb cleaver (Line A)
              // can ACTUALLY swing before its Start-phase revert! Exhausted/Regroup/Back scoops get 1.15.
              score += wantsAbsorbFuel ? (liveScoopCleaveNow ? 3.3 : 1.15) : 0.25;
            }
          }
        }

        // Fuel-buffer & Slimalgae / Ultimate Lifeform Gene S (Auto) anti-self-cannibalization rule:
        if (!geneSuppressed && stack.activeGeneCount > 0) {
          const selfFuel = isSelfFuelingGeneHost(inst);
          if (stack.consumeThreeGrowGeneCount > 0) {
            // `Gene S (Auto): Consume 3, then gain 2 ATK and 2 HP. If you can't Consume 3, destroy this card instead`!
            // Permanent no-DUR Front minions (e.g., Raptortoise / Cacupine) convert an exhausted `UL + 2 Husks` stack
            // into permanent +2/+2 stats before UL's temp stats revert or its 2-DUR clock expires!
            if (inst.absorbedCards.length < 3 && !selfFuel) {
              score -= 20.0;
            } else {
              const permHostBonus = inst.currentDur === null ? 21.5 : 17.5;
              score += permHostBonus + (stack.safeFuelBuffer >= 3 ? 4.5 : 0);
            }
          }
          if (stack.mandatoryAutoConsumeCount > 0) {
            if (stack.safeFuelBuffer >= 2) {
              score += 5.4;
            } else if (stack.safeFuelBuffer === 1) {
              score += 3.6;
            } else if (!selfFuel) {
              score -= 4.4;
            }
          } else if (stack.repeatableConsumeGeneCount > 0) {
            score += Math.min(stack.safeFuelBuffer, 2) * 2.2;
          }

          // Reward healthy hosts & nudge migration off 1-2 HP Front / 1-DUR expiring hosts
          const beneficialGenes = Math.max(
            0,
            stack.activeGeneCount - (stack.hasFrontSelfHuskGene ? 1 : 0)
          );
          if (beneficialGenes > 0) {
            if (isGeneHostVulnerable(inst)) {
              score -= beneficialGenes * 3.1;
            } else {
              score += Math.min(beneficialGenes, 3) * 1.4;
            }
          }
        }

        // Designer guideline: value Husk pop-out insurance on tall minions
        if (
          w.geneHuskPopoutInsurance > 0 &&
          stack.huskFuelCount > 0 &&
          ((inst.currentAtk ?? 0) >= 3 || (inst.currentHp ?? 0) >= 3)
        ) {
          score += w.geneHuskPopoutInsurance;
        }
      }
    }
  }

  // `Gene E (Auto): Turn a minion in your Front into a Husk` lone-boss protection:
  // If active and Front contains >= 1 valuable minion with NO expendable Front Husk/fodder beside it,
  // End phase will forcibly turn our valuable Front boss into a 0/1 Husk!
  if (activeFrontSelfHuskTriggers > 0) {
    let expendableFrontMinions = 0;
    let valuableFrontMinions = 0;
    for (let i = 0; i < p.frontSlots.length; i++) {
      const f = p.frontSlots[i];
      if (!f || f.card.faceState === 'VOID' || !isMinionCard(f.card)) continue;
      const fAtk = getEffectiveBoardAtk(state, playerId, f) ?? 0;
      const fHp = getEffectiveBoardHp(f) ?? 1;
      const isExpendable =
        f.card.faceState === 'HUSK' ||
        f.card.faceState === 'DRONE' ||
        isExpendableEmptyStarterUnit(f) ||
        (fAtk <= 1 &&
          fHp <= 2 &&
          f.absorbedCards.length === 0 &&
          !isPrimaryOnFieldEngine(f.card, genome));
      if (isExpendable) {
        expendableFrontMinions += 1;
      } else if (
        fAtk >= 2 ||
        fHp >= 3 ||
        f.absorbedCards.length >= 2 ||
        isPrimaryOnFieldEngine(f.card, genome)
      ) {
        valuableFrontMinions += 1;
      }
    }
    if (valuableFrontMinions >= 1 && expendableFrontMinions < activeFrontSelfHuskTriggers) {
      score -= (activeFrontSelfHuskTriggers - expendableFrontMinions) * 18.5;
    }
  }

  if (wantsAbsorbFuel) {
    score += Math.min(totalAbsorbUnits, 8) * 1.35;
    score += Math.min(boardHusks, 3) * 1.9;
    // Reward landing Gene Converter BEFORE playing remaining 0-cost/converted non-GH cantrip triggers!
    if (hasActiveGeneConverter && nonGhHandCards > 0) {
      score += Math.min(nonGhHandCards, 3) * 1.9;
    }

    // Turn 1-2 Hand-Reserve Discipline: don't dump realNonHuskHandCards to 0 on extra vanilla bodies
    // without an active repeatable draw/value engine once >= 2 Front blockers are already on the field!
    if (
      state.turnNumber <= 2 &&
      !hasActiveBoardValueEngine &&
      realNonHuskHandCards === 0 &&
      handHusks === 0
    ) {
      const frontBlockerCount = p.frontSlots.filter(
        (s) => s !== null && !isBoardCardInactive(s) && (getEffectiveBoardHp(s) ?? 0) > 0
      ).length;
      if (frontBlockerCount >= 2) {
        score -= 4.8;
      }
    }

    const huskPlan = computeGeneStarterHuskTarget(state, playerId, board);
    if (huskPlan.wantedStarters > 0) {
      // Monotonic 5-ply starter ladder (`0 -> 1 HandHusk -> 1 BoardHusk -> 1B+1H -> 2 BoardHusks -> Play A2`):
      // deployed starters toward `wantedStarters` score strictly above handHusks so every ply increases!
      const deployedProgress = Math.min(
        huskPlan.wantedStarters,
        huskPlan.expendableBoardStarters
      );
      const remainingWanted = Math.max(0, huskPlan.wantedStarters - deployedProgress);
      const bridgedHandHusks = Math.min(remainingWanted, handHusks);
      const extraHandHusks = Math.max(0, handHusks - bridgedHandHusks);
      score += deployedProgress * 2.2 + bridgedHandHusks * 3.6 + Math.min(extraHandHusks, 1) * 1.1;
    } else if (realNonHuskHandCards > 0 || hasActiveGeneOrConsumeHost) {
      score += Math.min(handHusks, 2) * 1.1;
    } else {
      score -= handHusks * 1.5;
    }
  } else {
    // Non-Gene decks with incidental LR0 access shouldn't turn good cards into Husks
    score -= handHusks * 1.8;
  }

  return score * w.geneHuntersWeight;
}

/**
 * 8. Zal Economy:
 * - Purity / Void readiness (Void cards valuable with Purity granter, penalized without)
 * - pendingCostReduction & buildingCostReductionUntilStartOf
 * - allFactionsL0, Tax efficiency, & early draw/control engine setup
 */
export function evaluateZalEconomy(
  state: MatchState,
  playerId: PlayerId,
  controlled?: BoardCardInstance[],
  genome: BotGenome = GUIDELINE_GENOME,
  _matchup?: MatchupContext
): number {
  const p = state.players[playerId];
  const opp = otherPlayer(playerId);
  const oppP = state.players[opp];
  const board = controlled ?? collectControlledBoardCards(state, playerId);
  const hasZalPresence =
    p.usesZal ||
    p.allFactionsL0 ||
    p.pendingCostReduction !== null ||
    p.buildingCostReductionUntilStartOf !== null ||
    (p.grantedFactionRules?.length ?? 0) > 0 ||
    oppP.extraDiscardCostUntilStartOf === playerId ||
    (oppP.suppressedFactionTiers?.length ?? 0) > 0 ||
    oppP.cannotAttackTargetPlayerUntilStartOf?.blockedTargetPlayer === playerId ||
    oppP.forcedOpponentRuleActivation?.controller === playerId ||
    board.some((b) => b.card.faction === 'Zal') ||
    p.hand.some(
      (c) =>
        c.faction === 'Zal' ||
        c.faceState === 'VOID' ||
        c.l0Override ||
        Boolean(c.allFactionsL0Permanent)
    );
  if (!hasZalPresence) return 0;

  const w = genome.weights;
  let score = 0;
  const oppBoard = collectControlledBoardCards(state, opp);

  let oppTotalAtk = 0;
  let oppNonZalAttackers = 0;
  let oppOneAtkNonZalSwarm = 0;
  for (let i = 0; i < oppBoard.length; i++) {
    const ob = oppBoard[i];
    if (isBoardCardInactive(ob)) continue;
    const atk = getEffectiveBoardAtk(state, opp, ob) ?? 0;
    const isNonZal = !cardHasFaction(ob.card, 'Zal');
    if (atk > 0 || (isNonZal && (ob.card.atk ?? 0) > 0)) {
      oppTotalAtk += atk;
      if (isNonZal) {
        oppNonZalAttackers += 1;
        if ((ob.card.atk ?? 0) === 1 || ob.card.faceState === 'DRONE') {
          oppOneAtkNonZalSwarm += 1;
        }
      }
    }
  }

  let hasPurityGranter = false;
  let hasZalMerchant = false;
  let activeZalEngines = 0;
  for (let i = 0; i < board.length; i++) {
    const inst = board[i];
    if (inst.effectsDisabled || isBoardCardInactive(inst)) continue;
    if (isActivePurityTokenGranter(inst)) {
      hasPurityGranter = true;
    }
    if (
      isZalCellCard(inst.card) &&
      inst.banishedUnder.some((be) => be.originalOwner === playerId && isZalPurityCard(be.card))
    ) {
      hasPurityGranter = true;
      activeZalEngines += 1;
    }
    if (isZalMerchantCard(inst.card)) {
      hasZalMerchant = true;
    }
    if (isZalMonolithCard(inst.card)) {
      if (inst.row === 'front' && oppNonZalAttackers > 0) {
        score +=
          4.2 +
          Math.min(oppNonZalAttackers, 4) * 1.6 +
          Math.min(oppOneAtkNonZalSwarm, 3) * 0.9;
      } else if (inst.row === 'back') {
        const oppSpellHeavy =
          (oppP.loyalty.Sorcerers ?? 0) >= 2 || (oppP.loyalty.Chronites ?? 0) >= 2;
        const oppIsNonZal = getDeclaredFactionCount(oppP) > 0;
        score += oppSpellHeavy ? 4.2 : oppIsNonZal ? 2.6 : 1.0;
      }
    }
    if (inst.card.faction === 'Zal') {
      const eff = inst.card.effects.toLowerCase();
      if (eff.includes('draw ') || eff.includes('cost') || eff.includes('purity')) {
        activeZalEngines += 1;
      }
    }
  }

  let voidInHand = 0;
  let lackedLoyaltyInHand = 0;
  let l0Overrides = 0;
  let zalHandCards = 0;
  let holdingAcquire = false;
  for (let i = 0; i < p.hand.length; i++) {
    const c = p.hand[i];
    if (c.faceState === 'VOID') voidInHand += 1;
    else if (isUnplayableOffFactionCard(state, p, c)) lackedLoyaltyInHand += 1;
    if (c.l0Override) l0Overrides += 1;
    if (c.faction === 'Zal' && !c.isMpCard) zalHandCards += 1;
    if (isZalAcquireCard(c)) holdingAcquire = true;
  }

  const myDeclaredCount = getDeclaredFactionCount(p);
  if (hasPurityGranter) {
    const tokenFuel = Math.min(voidInHand + lackedLoyaltyInHand, 4);
    score += myDeclaredCount === 0 ? 4.0 + tokenFuel * 2.8 : 2.5 + tokenFuel * 2.0;
  } else if (voidInHand > 0) {
    score -= voidInHand * 1.5;
  }

  if (p.pendingCostReduction && p.pendingCostReduction.amount > 0) {
    score += p.pendingCostReduction.amount * 2.8;
  }
  if (p.buildingCostReductionUntilStartOf && p.buildingCostReductionUntilStartOf.amount > 0) {
    score += p.buildingCostReductionUntilStartOf.amount * 2.0;
  }

  if (p.allFactionsL0) {
    score += 3.5;
  }
  score += Math.min(l0Overrides, 4) * 1.1;

  // Tax opponent handplays (`Subjugate` extra discard cost until our next Start phase)
  if (oppP.extraDiscardCostUntilStartOf === playerId) {
    const oppIsFloodFaction =
      (oppP.loyalty.Machines ?? 0) >= 2 ||
      (oppP.loyalty.Chronites ?? 0) >= 2 ||
      (oppP.loyalty['Gene Hunters'] ?? 0) >= 2 ||
      (oppP.loyalty.Reanimators ?? 0) >= 2 ||
      (oppP.loyalty.Kingdom ?? 0) >= 2;
    score +=
      11.5 +
      (state.turnNumber <= 3 ? 4.5 : 1.5) +
      (oppIsFloodFaction ? 4.0 : 0) +
      Math.min(oppP.hand.length, 5) * 0.9;
  }

  // Suppressed opponent L4/L3 faction rules (`Outlaw`)
  // (Kingdom and Chronites have no meaningful [L3] faction rule suppression payoff)
  if (oppP.suppressedFactionTiers && oppP.suppressedFactionTiers.length > 0) {
    for (let i = 0; i < oppP.suppressedFactionTiers.length; i++) {
      const sup = oppP.suppressedFactionTiers[i];
      if (sup.tier === 4 && (oppP.loyalty[sup.faction] ?? 0) >= 4) {
        score += 12.5 - ((p.loyalty[sup.faction] ?? 0) >= 4 ? 10.0 : 0);
      } else if (
        sup.tier === 3 &&
        sup.faction !== 'Kingdom' &&
        sup.faction !== 'Chronites' &&
        (oppP.loyalty[sup.faction] ?? 0) >= 3
      ) {
        score += 11.2 - ((p.loyalty[sup.faction] ?? 0) >= 3 ? 9.5 : 0);
      }
    }
  }

  // Borrowed opponent faction rules (`Manipulate E (Exh)` -> `p.grantedFactionRules` until our next End)
  if (p.grantedFactionRules && p.grantedFactionRules.length > 0) {
    const seenGrants = new Set<string>();
    for (let i = 0; i < p.grantedFactionRules.length; i++) {
      const g = p.grantedFactionRules[i];
      const key = `${g.ruleId}`;
      if (seenGrants.has(key)) continue;
      seenGrants.add(key);
      if (
        key === 'TIER:Kingdom:4' ||
        key === 'TIER:Arena:3' ||
        key === 'TIER:Chronites:2' ||
        key === 'TIER:Machines:3'
      ) {
        score += 9.0;
      } else if (key === 'TIER:Kingdom:2') {
        score += p.resources.kingdomLv >= 4 ? 6.2 : 0.2;
      } else if (key === 'TIER:Sorcerers:1') {
        score += playerWantsSorcererMp(state, playerId, board) || p.discard.some((c) => c.isMpCard) ? 5.8 : 0.2;
      } else if (key === 'TIER:Reanimators:3') {
        score += p.discard.length > 0 || (p.loyalty.Reanimators ?? 0) >= 1 ? 5.8 : 1.0;
      } else if (key === 'MACHINES_E_DISCARD_DRONE') {
        score += p.discard.length > 0 ? 5.8 : 1.2;
      } else if (key === 'MACHINES_S_GENERATE' || key === 'TIER:Machines:0') {
        score += 4.8;
      } else if (key === 'TIER:Sorcerers:3') {
        score += playerWantsSorcererMp(state, playerId, board) ? 6.0 : -7.5;
      } else if (key === 'TIER:Reanimators:0') {
        score -= 5.5;
      } else if (!key.startsWith('TIER:')) {
        score += 1.8;
      } else {
        score += 2.5;
      }
    }
  }

  // Active attack lock on opponent (`Stall`) — only valuable when opponent actually fields real ATK!
  if (oppP.cannotAttackTargetPlayerUntilStartOf?.blockedTargetPlayer === playerId) {
    if (oppTotalAtk >= 2) {
      score += 8.5 + Math.min(oppTotalAtk, 8) * 0.7;
    }
  }

  // Forced opponent faction rule (`Manipulate E (Exh)`): reward disruptive rules, penalize gifting upside!
  if (oppP.forcedOpponentRuleActivation?.controller === playerId) {
    const forcedId = oppP.forcedOpponentRuleActivation.ruleId;
    if (
      forcedId === 'MACHINES_S_GENERATE' ||
      forcedId === 'MACHINES_E_DISCARD_DRONE' ||
      forcedId === 'KINGDOM_E_DISCARD_LEVEL' ||
      forcedId === 'CHRONITES_C_PAST_ATTACK'
    ) {
      score -= 9.5;
    } else if (forcedId === 'KINGDOM_S_LEVEL_UP') {
      score += 9.5;
    } else {
      score += 5.5;
    }
  }

  // Publicly revealed cards in opponent's hand (`Zal Watchtower S (Exh)` -> `Acquire` / `Zal Merchant`)
  let revealedOppCards = 0;
  for (let i = 0; i < oppP.hand.length; i++) {
    if (oppP.hand[i].revealedInHand) revealedOppCards += 1;
  }
  if (revealedOppCards > 0) {
    const perReveal = holdingAcquire || hasZalMerchant ? 1.35 : 0.35;
    score += Math.min(revealedOppCards, 4) * perReveal;
  }

  // Tax efficiency: fewer declared factions reduces Zal T costs
  if (zalHandCards > 0) {
    const declared = getDeclaredFactionCount(p);
    if (declared <= 2) score += 1.4;
  }

  // Designer guideline: reward early Zal draw/control engine setup
  if (w.zalEngineSetupBonus > 0 && activeZalEngines > 0) {
    score += Math.min(activeZalEngines, 2) * (w.zalEngineSetupBonus * 0.65);
  }

  return score * w.zalWeight;
}

/**
 * Combined fast faction economy evaluator for a single player.
 */
export function evaluatePlayerFactionEconomies(
  state: MatchState,
  playerId: PlayerId,
  controlled?: BoardCardInstance[],
  genome: BotGenome = GUIDELINE_GENOME,
  matchup?: MatchupContext
): number {
  const board = controlled ?? collectControlledBoardCards(state, playerId);
  return (
    evaluateKingdomEconomy(state, playerId, board, genome, matchup) +
    evaluateSorcerersEconomy(state, playerId, board, genome, matchup) +
    evaluateArenaEconomy(state, playerId, board, genome, matchup) +
    evaluateMachinesEconomy(state, playerId, board, genome, matchup) +
    evaluateChronitesEconomy(state, playerId, board, genome, matchup) +
    evaluateReanimatorsEconomy(state, playerId, board, genome, matchup) +
    evaluateGeneHuntersEconomy(state, playerId, board, genome, matchup) +
    evaluateZalEconomy(state, playerId, board, genome, matchup)
  );
}
