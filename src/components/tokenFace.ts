import { createSeedDataset } from '../data/tabs';
import { isHiddenCard } from '../engine/projection';
import type {
  BoardCardInstance,
  CardDefinition,
  PlayerState,
} from '../engine/types';
import { ZAL_GENERATOR_SPELL_CARD_ID, getDeclaredFactionCount } from '../engine/zal';

export type TokenKind =
  | 'MP'
  | 'CROWD_MEMBER'
  | 'DRONE'
  | 'HUSK'
  | 'VOID'
  | 'CLOWN'
  | 'PURITY_TOKEN'
  | 'ZAL_BARRACKS_RECRUIT'
  | 'ZAL_GENERATOR_SPELL';

export interface ResolveTokenFaceOptions {
  card: CardDefinition;
  inst?: BoardCardInstance | null;
  ownerPlayer?: PlayerState | null;
  cardCatalog?: ReadonlyMap<string, CardDefinition> | null;
}

export interface ResolvedTokenFaceInfo {
  /** True when the active face is a token or cardback (never true for normal cards or SR010 Mimic). */
  isToken: boolean;
  tokenKind: TokenKind | null;
  /** True when the active token face uses a synthetic placeholder face (Clown, Purity, Recruit, Generator Spell). */
  isPlaceholderFace: boolean;
  /** Active face display name ("Clown", "Crowd Member", "Purity Token", etc.). */
  displayName: string;
  /** Short pill badge ("Clown", "Crowd", "Purity", "Recruit", "Gen Spell", "Drone", "Husk", "Void", "MP", or null). */
  tokenBadge: string | null;
  /** Canonical card type shown on tile/inspector (Hard UI Guardrail #3). */
  displayType: string;
  /** Active face rules/effects text (never leaks underlying printed text onto a token face). */
  displayEffects: string;
  /** CardDefinition representing the ACTIVE face for <RemnantsCard /> & resolveCardArtTransform(). */
  activeFaceCard: CardDefinition;
  /** Optional explicit tile banner image URL when activeFaceCard renders without raster art in <RemnantsCard /> (e.g. ZLB01). */
  tileArtOverrideUrl: string | null;
  /** Pristine printed CardDefinition of "The Other Side" (token back's original card, linked Chronites Past/Future face, or original Mimic card). */
  otherSideCard: CardDefinition | null;
  /** Section heading for the other side ("Other Side (Original Card)", "Other Side (Future Face)", "Other Side (Past Face)", or "Original Card (Mimic)"). */
  otherSideHeading: string | null;
  /** Optional active-face label for 2-up hover headers ("Active Face (Token)", "Active Face (Past)", "Active Face (Future)", etc.). */
  activeSideLabel?: string | null;
  /** True ONLY for actual Mimic copying an active board card — NEVER true for Clowns or other tokens. */
  isTrueMimic: boolean;
}

let lazySeedCatalog: Map<string, CardDefinition> | null = null;

function getFallbackSeedCatalog(): ReadonlyMap<string, CardDefinition> {
  if (!lazySeedCatalog) {
    const ds = createSeedDataset();
    lazySeedCatalog = new Map<string, CardDefinition>(ds.cards.map((c) => [c.id, c]));
  }
  return lazySeedCatalog;
}

const SYNTHETIC_TOKEN_IDS = new Set<string>([
  'SRB01',
  'MCB01',
  'GHB01',
  'ARB01',
  'ZLB01',
  'TOKEN_CLOWN',
  'TOKEN_PURITY',
  'TOKEN_ZAL_RECRUIT',
  ZAL_GENERATOR_SPELL_CARD_ID,
]);

/**
 * Detects whether a card/instance is a Clown token (AR028 Send in the Clowns),
 * checked strictly BEFORE any `mimicOriginalCard` check so Clowns never display as "Mimic".
 */
export function isClownTokenInstance(
  card: CardDefinition,
  inst?: BoardCardInstance | null
): boolean {
  if (card.id === 'TOKEN_CLOWN') return true;
  return Boolean(inst?.customFlags?.isClownToken || inst?.customFlags?.isClown);
}

/**
 * Detects whether a card/instance is a Purity Token (ZL003 Experiment: Purity),
 * handling both `inst.customFlags.isPurityToken` and live `stack.ts` instances
 * where `card.originalFace` is set onto an effectless 1/1 or 2/2 Cost-0 Front Minion.
 */
export function isPurityTokenInstance(
  card: CardDefinition,
  inst?: BoardCardInstance | null
): boolean {
  if (card.id === 'TOKEN_PURITY') return true;
  if (inst?.customFlags?.isPurityToken) return true;
  if (isClownTokenInstance(card, inst)) return false;
  if (card.isMpCard || (card.faceState && card.faceState !== 'NORMAL')) return false;
  if (!card.originalFace) return false;
  return (
    card.type === 'Minion' &&
    card.region === 'Front' &&
    card.cost === '0' &&
    card.effects === '' &&
    (card.atk === 1 || card.atk === 2) &&
    card.hp === card.atk
  );
}

/**
 * Detects whether a card/instance is a Zal Barracks 1/2 effectless Recruit token (ZL013).
 */
export function isZalBarracksTokenInstance(
  card: CardDefinition,
  inst?: BoardCardInstance | null
): boolean {
  if (card.id === 'TOKEN_ZAL_RECRUIT') return true;
  if (inst?.customFlags?.isBarracksToken || inst?.customFlags?.isZalBarracksToken) return true;
  if (isClownTokenInstance(card, inst) || isPurityTokenInstance(card, inst)) return false;
  if (card.isMpCard || (card.faceState && card.faceState !== 'NORMAL')) return false;
  if (!card.originalFace) return false;
  return (
    card.type === 'Minion' &&
    card.region === 'Front' &&
    card.cost === '0' &&
    card.effects === '' &&
    card.atk === 1 &&
    card.hp === 2
  );
}

/**
 * Detects whether a card/instance is a Zal Generator 3-SPD Back Spell token (ZL018).
 */
export function isZalGeneratorSpellToken(
  card: CardDefinition,
  inst?: BoardCardInstance | null
): boolean {
  return (
    card.id === ZAL_GENERATOR_SPELL_CARD_ID ||
    Boolean(inst?.customFlags?.isGeneratorSpellToken)
  );
}

/**
 * Unwraps nested `originalFace` / `mimicOriginalCard` references and restores the pristine
 * printed `CardDefinition` from `cardCatalog` (falling back to the canonical seed catalog)
 * so in-place token stat/cost/effect mutations never corrupt "The Other Side".
 */
export function resolvePristineOriginalCard(
  rawCandidate: CardDefinition | null | undefined,
  cardCatalog?: ReadonlyMap<string, CardDefinition> | null
): CardDefinition | null {
  if (!rawCandidate || isHiddenCard(rawCandidate)) return null;

  let base: CardDefinition = rawCandidate;
  let depth = 0;
  while (base.originalFace && !isHiddenCard(base.originalFace) && depth < 8) {
    base = base.originalFace;
    depth += 1;
  }

  if (isHiddenCard(base)) return null;

  if (base.id && !SYNTHETIC_TOKEN_IDS.has(base.id)) {
    const catalogHit =
      cardCatalog?.get(base.id) ?? getFallbackSeedCatalog().get(base.id);
    if (catalogHit) {
      return {
        ...catalogHit,
        isMpCard: false,
        faceState: 'NORMAL',
        originalFace: undefined,
      };
    }
  }

  if (SYNTHETIC_TOKEN_IDS.has(base.id)) {
    return null;
  }

  return {
    ...base,
    isMpCard: false,
    faceState: 'NORMAL',
    originalFace: undefined,
  };
}

function resolvePurityBaselineStat(
  card: CardDefinition,
  inst?: BoardCardInstance | null,
  ownerPlayer?: PlayerState | null
): 1 | 2 {
  if (card.effects === '' && (card.atk === 1 || card.atk === 2) && card.hp === card.atk) {
    return card.atk;
  }
  if (ownerPlayer) {
    return getDeclaredFactionCount(ownerPlayer) === 0 ? 2 : 1;
  }
  if (inst && inst.maxHp === 2 && inst.currentAtk === 2) {
    return 2;
  }
  return 1;
}

function buildMpFaceCard(): CardDefinition {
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

function buildCrowdMemberFaceCard(): CardDefinition {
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

function buildDroneFaceCard(): CardDefinition {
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

function buildHuskFaceCard(): CardDefinition {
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

function buildVoidFaceCard(): CardDefinition {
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

function buildClownPlaceholderFaceCard(): CardDefinition {
  return {
    num: 'TOKEN_CLOWN',
    id: 'TOKEN_CLOWN',
    linkedCardId: null,
    layout: 'Text',
    name: 'Clown',
    faction: 'Arena',
    region: 'Front',
    type: 'Minion',
    loyaltyLevel: 0,
    cost: '0',
    atk: 1,
    hp: 1,
    spd: null,
    dur: null,
    effects: '(Auto): Create a Cheer instead of a Boo when this card leaves the field',
    source: 'seed',
  };
}

function buildPurityPlaceholderFaceCard(stat: 1 | 2): CardDefinition {
  return {
    num: 'TOKEN_PURITY',
    id: 'TOKEN_PURITY',
    linkedCardId: null,
    layout: 'Textless',
    name: 'Purity Token',
    faction: 'Zal',
    region: 'Front',
    type: 'Minion',
    loyaltyLevel: null,
    cost: '0',
    atk: stat,
    hp: stat,
    spd: null,
    dur: null,
    effects: '',
    source: 'seed',
  };
}

function buildBarracksRecruitPlaceholderFaceCard(): CardDefinition {
  return {
    num: 'TOKEN_ZAL_RECRUIT',
    id: 'TOKEN_ZAL_RECRUIT',
    linkedCardId: null,
    layout: 'Textless',
    name: 'Barracks Recruit',
    faction: 'Zal',
    region: 'Front',
    type: 'Minion',
    loyaltyLevel: null,
    cost: '0',
    atk: 1,
    hp: 2,
    spd: null,
    dur: null,
    effects: '',
    source: 'seed',
  };
}

function buildGeneratorSpellPlaceholderFaceCard(): CardDefinition {
  return {
    num: 'TOKEN_ZAL_GENERATOR',
    id: ZAL_GENERATOR_SPELL_CARD_ID,
    linkedCardId: null,
    layout: 'Text',
    name: 'Generator Spell',
    faction: 'Zal',
    region: 'Back',
    type: 'Spell',
    loyaltyLevel: null,
    cost: '0',
    atk: null,
    hp: null,
    spd: 3,
    dur: null,
    effects:
      '(Auto): Does not count toward slot limit.\nG/R (Use): Destroy self → -1 avg cost next play.',
    source: 'seed',
  };
}

/**
 * Canonical Track 4 resolver for active token/cardback faces, placeholder faces for
 * un-faced tokens (Clown, Purity Token, Barracks Recruit, Generator Spell), and
 * pristine "Other Side" card inspection across Board, Hand, Hover, and Inspector surfaces.
 */
export function resolveTokenFace({
  card,
  inst = null,
  ownerPlayer = null,
  cardCatalog = null,
}: ResolveTokenFaceOptions): ResolvedTokenFaceInfo {
  if (isHiddenCard(card)) {
    return {
      isToken: false,
      tokenKind: null,
      isPlaceholderFace: false,
      displayName: 'Hidden Card',
      tokenBadge: null,
      displayType: 'Hidden',
      displayEffects: '',
      activeFaceCard: card,
      tileArtOverrideUrl: null,
      otherSideCard: null,
      otherSideHeading: null,
      isTrueMimic: false,
    };
  }

  // 1. Sorcerers MP Card (established cardback SRB01)
  if (card.isMpCard || card.faceState === 'MP') {
    const otherSide = resolvePristineOriginalCard(
      card.originalFace ?? inst?.mimicOriginalCard ?? card,
      cardCatalog
    );
    return {
      isToken: true,
      tokenKind: 'MP',
      isPlaceholderFace: false,
      displayName: 'MP Card',
      tokenBadge: 'MP',
      displayType: 'MP',
      displayEffects:
        'Sorcerers Magic Point (inactive while in play; spend or attach to fuel Sorcerers cards).',
      activeFaceCard: buildMpFaceCard(),
      tileArtOverrideUrl: '/cards/SRB01.png',
      otherSideCard: otherSide,
      otherSideHeading: otherSide ? 'Other Side (Original Card)' : null,
      isTrueMimic: false,
    };
  }

  // 2. Arena Clown Token (AR028 Send in the Clowns) — MUST precede mimicOriginalCard checks!
  if (isClownTokenInstance(card, inst)) {
    const otherSide = resolvePristineOriginalCard(
      inst?.mimicOriginalCard ?? card.originalFace ?? card,
      cardCatalog
    );
    return {
      isToken: true,
      tokenKind: 'CLOWN',
      isPlaceholderFace: true,
      displayName: 'Clown',
      tokenBadge: 'Clown',
      displayType: 'Minion',
      displayEffects: '(Auto): Create a Cheer instead of a Boo when this card leaves the field',
      activeFaceCard: buildClownPlaceholderFaceCard(),
      tileArtOverrideUrl: '/cards/TOKEN_CLOWN.svg',
      otherSideCard: otherSide,
      otherSideHeading: otherSide ? 'Other Side (Original Card)' : null,
      isTrueMimic: false,
    };
  }

  // 3. Arena Crowd Member (established cardback ARB01)
  if (card.faceState === 'CROWD_MEMBER') {
    const otherSide = resolvePristineOriginalCard(
      card.originalFace ?? inst?.mimicOriginalCard ?? card,
      cardCatalog
    );
    return {
      isToken: true,
      tokenKind: 'CROWD_MEMBER',
      isPlaceholderFace: false,
      displayName: 'Crowd Member',
      tokenBadge: 'Crowd',
      displayType: 'Minion',
      displayEffects:
        '(Exh): Gain 1 Cheer or 1 Boo. (Ignores Speed Floor; usable on your turn or during a Reply Opportunity.)',
      activeFaceCard: buildCrowdMemberFaceCard(),
      tileArtOverrideUrl: '/cards/ARB01.png',
      otherSideCard: otherSide,
      otherSideHeading: otherSide ? 'Other Side (Original Card)' : null,
      isTrueMimic: false,
    };
  }

  // 4. Machines Drone (established cardback MCB01)
  if (card.faceState === 'DRONE') {
    const otherSide = resolvePristineOriginalCard(
      card.originalFace ?? inst?.mimicOriginalCard ?? card,
      cardCatalog
    );
    return {
      isToken: true,
      tokenKind: 'DRONE',
      isPlaceholderFace: false,
      displayName: 'Drone',
      tokenBadge: 'Drone',
      displayType: 'Minion',
      displayEffects:
        'Machines 1/1 Front Minion (Card Back; bypasses 5-slot Front cap; reverts when discarded).',
      activeFaceCard: buildDroneFaceCard(),
      tileArtOverrideUrl: '/cards/MCB01.png',
      otherSideCard: otherSide,
      otherSideHeading: otherSide ? 'Other Side (Original Card)' : null,
      isTrueMimic: false,
    };
  }

  // 5. Gene Hunters Husk (established cardback GHB01)
  if (card.faceState === 'HUSK') {
    const otherSide = resolvePristineOriginalCard(
      card.originalFace ?? inst?.mimicOriginalCard ?? card,
      cardCatalog
    );
    return {
      isToken: true,
      tokenKind: 'HUSK',
      isPlaceholderFace: false,
      displayName: 'Husk',
      tokenBadge: 'Husk',
      displayType: 'HySpell',
      displayEffects:
        'Gene Hunters 0/1 HySpell (Card Back; DUR 1; can be Absorbed to pay A# costs).',
      activeFaceCard: buildHuskFaceCard(),
      tileArtOverrideUrl: '/cards/GHB01.png',
      otherSideCard: otherSide,
      otherSideHeading: otherSide ? 'Other Side (Original Card)' : null,
      isTrueMimic: false,
    };
  }

  // 6. Zal Void Card (established cardback ZLB01; public Other Side per GA #10 & Alex A2)
  if (card.faceState === 'VOID') {
    const otherSide = resolvePristineOriginalCard(
      card.originalFace ?? inst?.mimicOriginalCard ?? card,
      cardCatalog
    );
    return {
      isToken: true,
      tokenKind: 'VOID',
      isPlaceholderFace: false,
      displayName: 'Void Card',
      tokenBadge: 'Void',
      displayType: 'Void',
      displayEffects: 'Face-down Zal Void Card (no text or stats; cannot be played normally).',
      activeFaceCard: buildVoidFaceCard(),
      tileArtOverrideUrl: '/cards/ZLB01.svg',
      otherSideCard: otherSide,
      otherSideHeading: otherSide ? 'Other Side (Original Card)' : null,
      isTrueMimic: false,
    };
  }

  // 7. Zal Generator 3-SPD Spell Token (ZL018 — placeholder Zal face)
  if (isZalGeneratorSpellToken(card, inst)) {
    const otherSide = resolvePristineOriginalCard(
      card.originalFace ?? inst?.mimicOriginalCard ?? null,
      cardCatalog
    );
    return {
      isToken: true,
      tokenKind: 'ZAL_GENERATOR_SPELL',
      isPlaceholderFace: true,
      displayName: 'Generator Spell',
      tokenBadge: 'Generator',
      displayType: 'Spell',
      displayEffects:
        card.effects ||
        '(Auto): Does not count toward slot limit. G/R (Use): Destroy self → -1 avg cost next play.',
      activeFaceCard: buildGeneratorSpellPlaceholderFaceCard(),
      tileArtOverrideUrl: '/cards/TOKEN_ZAL.svg',
      otherSideCard: otherSide,
      otherSideHeading: otherSide ? 'Other Side (Original Card)' : null,
      isTrueMimic: false,
    };
  }

  // 8. Zal Purity Token (ZL003 — placeholder Zal face, 1/1 or 2/2)
  if (isPurityTokenInstance(card, inst)) {
    const purityStat = resolvePurityBaselineStat(card, inst, ownerPlayer);
    const otherSide = resolvePristineOriginalCard(
      card.originalFace ?? inst?.mimicOriginalCard ?? card,
      cardCatalog
    );
    return {
      isToken: true,
      tokenKind: 'PURITY_TOKEN',
      isPlaceholderFace: true,
      displayName: 'Purity Token',
      tokenBadge: 'Purity',
      displayType: 'Minion',
      displayEffects: `${purityStat}/${purityStat} textless Front Minion created by Experiment: Purity.`,
      activeFaceCard: buildPurityPlaceholderFaceCard(purityStat),
      tileArtOverrideUrl: '/cards/TOKEN_ZAL.svg',
      otherSideCard: otherSide,
      otherSideHeading: otherSide ? 'Other Side (Original Card)' : null,
      isTrueMimic: false,
    };
  }

  // 9. Zal Barracks 1/2 Recruit Token (ZL013 — placeholder Zal face)
  if (isZalBarracksTokenInstance(card, inst)) {
    const otherSide = resolvePristineOriginalCard(
      card.originalFace ?? inst?.mimicOriginalCard ?? card,
      cardCatalog
    );
    return {
      isToken: true,
      tokenKind: 'ZAL_BARRACKS_RECRUIT',
      isPlaceholderFace: true,
      displayName: 'Barracks Recruit',
      tokenBadge: 'Recruit',
      displayType: 'Minion',
      displayEffects: '1/2 effectless Front Minion created by Zal Barracks.',
      activeFaceCard: buildBarracksRecruitPlaceholderFaceCard(),
      tileArtOverrideUrl: '/cards/TOKEN_ZAL.svg',
      otherSideCard: otherSide,
      otherSideHeading: otherSide ? 'Other Side (Original Card)' : null,
      isTrueMimic: false,
    };
  }

  // 10. True Mimic (SR010 Mimic copying an active board card)
  const isTrueMimic = Boolean(inst?.mimicOriginalCard);
  const mimicOrig = isTrueMimic
    ? resolvePristineOriginalCard(inst!.mimicOriginalCard, cardCatalog)
    : null;

  // 11. Non-token linked dual-face cards (Chronites Past <-> Future pairs CN001..CN060)
  let linkedOtherSide: CardDefinition | null = null;
  let linkedOtherHeading: string | null = null;
  let activeSideLabel: string | null = null;

  if (!isTrueMimic && card.linkedCardId) {
    const catalog = cardCatalog ?? getFallbackSeedCatalog();
    const candidate = catalog.get(card.linkedCardId) ?? null;
    if (candidate && !isHiddenCard(candidate)) {
      linkedOtherSide = candidate;
      if (candidate.region === 'Future') {
        linkedOtherHeading = 'Other Side (Future Face)';
      } else if (candidate.region === 'Past') {
        linkedOtherHeading = 'Other Side (Past Face)';
      } else {
        linkedOtherHeading = 'Other Side (Linked Face)';
      }
      if (card.region === 'Past') {
        activeSideLabel = 'Active Face (Past)';
      } else if (card.region === 'Future') {
        activeSideLabel = 'Active Face (Future)';
      } else {
        activeSideLabel = 'Active Face';
      }
    }
  } else if (isTrueMimic) {
    activeSideLabel = 'Copied Face (Mimic)';
  }

  return {
    isToken: false,
    tokenKind: null,
    isPlaceholderFace: false,
    displayName: card.name,
    tokenBadge: null,
    displayType: card.type,
    displayEffects: card.effects,
    activeFaceCard: card,
    tileArtOverrideUrl: null,
    otherSideCard: mimicOrig ?? linkedOtherSide,
    otherSideHeading: mimicOrig ? 'Original Card (Mimic)' : linkedOtherHeading,
    activeSideLabel,
    isTrueMimic,
  };
}
