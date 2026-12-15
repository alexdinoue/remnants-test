import { useCallback, useEffect, useState } from 'react';
import { getCardArtUrl } from '../data/cardArt';
import type { CardDefinition, CardLayout, FactionId } from '../engine/types';

export const CARD_VISUAL_STORAGE_KEY = 'remnants_card_visual_config_v1';
export const CARD_PROTOTYPES_STORAGE_KEY = 'remnants_card_studio_prototypes_v1';
export const BOARD_CARD_MODE_COOKIE_KEY = 'remnants_board_card_mode_v2';
const CARD_VISUAL_EVENT = 'remnants:card-visual-config-updated';

export type BoardCardDisplayMode = 'compact' | 'full';

/** Canonical print & digital palette from the Style Standards tab in seedTabs.json */
export const STYLE_STANDARDS_FACTION_HEX: Record<FactionId, string> = {
  Sorcerers: '#920E1B',
  Kingdom: '#7A6867',
  Machines: '#10423A',
  'Gene Hunters': '#92388A',
  Reanimators: '#663416',
  Arena: '#D3411E',
  Chronites: '#3A101E',
  Zal: '#FFFFFF',
};

export const STYLE_STANDARDS_LOYALTY_HEX: Record<number, string> = {
  1: '#58B336',
  2: '#F3E60F',
  3: '#EA541B',
  4: '#E1081D',
};

export interface CardDesignTheme {
  skinId: 'classic';
  factionColors: Record<FactionId, string>;
  zalSymbolColor: string;
  outerTrimWidth: number;
  cornerRadius: number;
  titleFontScale: number;
  titleStrokeWidth: number;
  statFontScale: number;
  showEmptyStatLabels: boolean;
  statBackingPills: boolean;
  effectsFontScale: number;
  boxOpacity: number;
  boxCornerRadius: number;
  boxBorderWidth: number;
  inlineLoyaltyIconsOnRules: boolean;
  showMatchHoverCard: boolean;
  boardCardMode: BoardCardDisplayMode;
}

export interface CardArtTransform {
  zoom: number;
  panX: number;
  panY: number;
  /** Vertical focal percentage (0..100) for compact horizontal crops in BoardCardTile & HandZone */
  boardFocalY: number;
  /** Trims the ~4-5% outer white rounded margin baked into legacy Affinity background PNGs */
  trimBakedMargin: boolean;
  /** Masks out accidental baked left-rail ATK/HP numbers on SR001.png (Assistant) */
  maskLegacyBakedStats: boolean;
  /** Fine-tune rules text font size in px (-3.5 to +3.5) for an individual card */
  textSizeDelta: number;
  /** Optional replacement background image URL or data URL */
  artSrcOverride: string | null;
}

export interface CardVisualConfigBundle {
  version: 1;
  theme: CardDesignTheme;
  artOverrides: Record<string, Partial<CardArtTransform>>;
  boardCardModeExplicit?: boolean;
}

export const DEFAULT_CLASSIC_THEME: CardDesignTheme = {
  skinId: 'classic',
  factionColors: { ...STYLE_STANDARDS_FACTION_HEX },
  zalSymbolColor: '#3B3939',
  outerTrimWidth: 20,
  cornerRadius: 24,
  titleFontScale: 1,
  titleStrokeWidth: 7,
  statFontScale: 1,
  showEmptyStatLabels: true,
  statBackingPills: false,
  effectsFontScale: 1,
  boxOpacity: 1,
  boxCornerRadius: 4,
  boxBorderWidth: 3.5,
  inlineLoyaltyIconsOnRules: true,
  showMatchHoverCard: true,
  boardCardMode: 'full',
};

/** Built-in canonical per-card art defaults */
export const BUILTIN_CARD_ART_DEFAULTS: Record<string, Partial<CardArtTransform>> = {
  SR001: {
    boardFocalY: 34,
  },
  TOKEN_CLOWN: {
    artSrcOverride: '/cards/TOKEN_CLOWN.svg',
    boardFocalY: 37,
    trimBakedMargin: false,
  },
  TOKEN_PURITY: {
    artSrcOverride: '/cards/TOKEN_ZAL.svg',
    boardFocalY: 37,
    trimBakedMargin: false,
  },
  TOKEN_ZAL_RECRUIT: {
    artSrcOverride: '/cards/TOKEN_ZAL.svg',
    boardFocalY: 37,
    trimBakedMargin: false,
  },
  ZAL_GENERATOR_SPELL: {
    artSrcOverride: '/cards/TOKEN_ZAL.svg',
    boardFocalY: 37,
    trimBakedMargin: false,
  },
};

function clampNum(val: unknown, fallback: number, min: number, max: number): number {
  if (typeof val !== 'number' || !Number.isFinite(val)) return fallback;
  return Math.min(max, Math.max(min, val));
}

function sanitizeHex(val: unknown, fallback: string): string {
  if (typeof val !== 'string') return fallback;
  const trimmed = val.trim();
  return /^#[0-9A-Fa-f]{6}$/.test(trimmed) ? trimmed.toUpperCase() : fallback;
}

export function normalizeCardDesignTheme(
  raw: Partial<CardDesignTheme> | null | undefined
): CardDesignTheme {
  const src = raw ?? {};
  const rawFactions = (src.factionColors ?? {}) as Partial<Record<FactionId, string>>;
  const factionColors = {} as Record<FactionId, string>;
  for (const faction of Object.keys(STYLE_STANDARDS_FACTION_HEX) as FactionId[]) {
    factionColors[faction] = sanitizeHex(
      rawFactions[faction],
      STYLE_STANDARDS_FACTION_HEX[faction]
    );
  }

  return {
    skinId: 'classic',
    factionColors,
    zalSymbolColor: sanitizeHex(src.zalSymbolColor, DEFAULT_CLASSIC_THEME.zalSymbolColor),
    outerTrimWidth: clampNum(src.outerTrimWidth, DEFAULT_CLASSIC_THEME.outerTrimWidth, 8, 30),
    cornerRadius: clampNum(src.cornerRadius, DEFAULT_CLASSIC_THEME.cornerRadius, 8, 36),
    titleFontScale: clampNum(src.titleFontScale, DEFAULT_CLASSIC_THEME.titleFontScale, 0.78, 1.28),
    titleStrokeWidth: clampNum(
      src.titleStrokeWidth,
      DEFAULT_CLASSIC_THEME.titleStrokeWidth,
      2,
      11
    ),
    statFontScale: clampNum(src.statFontScale, DEFAULT_CLASSIC_THEME.statFontScale, 0.78, 1.28),
    showEmptyStatLabels:
      typeof src.showEmptyStatLabels === 'boolean'
        ? src.showEmptyStatLabels
        : DEFAULT_CLASSIC_THEME.showEmptyStatLabels,
    statBackingPills:
      typeof src.statBackingPills === 'boolean'
        ? src.statBackingPills
        : DEFAULT_CLASSIC_THEME.statBackingPills,
    effectsFontScale: clampNum(
      src.effectsFontScale,
      DEFAULT_CLASSIC_THEME.effectsFontScale,
      0.78,
      1.28
    ),
    boxOpacity: clampNum(src.boxOpacity, DEFAULT_CLASSIC_THEME.boxOpacity, 0.75, 1),
    boxCornerRadius: clampNum(src.boxCornerRadius, DEFAULT_CLASSIC_THEME.boxCornerRadius, 0, 20),
    boxBorderWidth: clampNum(src.boxBorderWidth, DEFAULT_CLASSIC_THEME.boxBorderWidth, 0, 7),
    inlineLoyaltyIconsOnRules:
      typeof src.inlineLoyaltyIconsOnRules === 'boolean'
        ? src.inlineLoyaltyIconsOnRules
        : DEFAULT_CLASSIC_THEME.inlineLoyaltyIconsOnRules,
    showMatchHoverCard:
      typeof src.showMatchHoverCard === 'boolean'
        ? src.showMatchHoverCard
        : DEFAULT_CLASSIC_THEME.showMatchHoverCard,
    boardCardMode:
      src.boardCardMode === 'full' || src.boardCardMode === 'compact'
        ? src.boardCardMode
        : DEFAULT_CLASSIC_THEME.boardCardMode,
  };
}

export function resolveCardArtTransform(
  card: Pick<CardDefinition, 'id' | 'faction' | 'layout' | 'isMpCard' | 'faceState'>,
  artOverrides?: Record<string, Partial<CardArtTransform>>
): { artUrl: string | null; transform: CardArtTransform; isCustomOverride: boolean } {
  // ZLB01 pure Zal back renders natively in Classic charcoal + "Zal" header unless custom art is set
  const baseUrl = card.id === 'ZLB01' ? null : getCardArtUrl(card);
  const builtin = BUILTIN_CARD_ART_DEFAULTS[card.id] ?? {};
  const userOverride = artOverrides?.[card.id] ?? {};
  const merged = { ...builtin, ...userOverride };

  const artSrcOverride =
    typeof merged.artSrcOverride === 'string' && merged.artSrcOverride.trim().length > 0
      ? merged.artSrcOverride.trim()
      : null;

  const effectiveUrl = artSrcOverride ?? baseUrl;
  const isSvgOrData =
    Boolean(artSrcOverride?.startsWith('data:')) ||
    Boolean(effectiveUrl?.toLowerCase().endsWith('.svg'));
  const defaultTrimBakedMargin = card.faction !== 'Zal' && !isSvgOrData;

  const transform: CardArtTransform = {
    zoom: clampNum(merged.zoom, 1, 0.5, 2.5),
    panX: clampNum(merged.panX, 0, -240, 240),
    panY: clampNum(merged.panY, 0, -280, 280),
    boardFocalY: clampNum(merged.boardFocalY, 36, 0, 100),
    trimBakedMargin:
      typeof merged.trimBakedMargin === 'boolean'
        ? merged.trimBakedMargin
        : defaultTrimBakedMargin,
    maskLegacyBakedStats:
      typeof merged.maskLegacyBakedStats === 'boolean'
        ? merged.maskLegacyBakedStats
        : Boolean(builtin.maskLegacyBakedStats) && !artSrcOverride,
    textSizeDelta: clampNum(merged.textSizeDelta, 0, -3.5, 3.5),
    artSrcOverride,
  };

  return {
    artUrl: effectiveUrl,
    transform,
    isCustomOverride: Object.keys(userOverride).length > 0,
  };
}

/**
 * Resolves the exact Loyalty crest SVG for a card:
 * L0 -> <Faction>_1.svg (no number)
 * L1 -> <Faction>_2.svg (green 1)
 * L2 -> <Faction>_3.svg (yellow 2)
 * L3 -> <Faction>_4.svg (orange 3)
 * L4 -> <Faction>_5.svg (red 4)
 * Zal -> null (Zal uses inverted white/charcoal layout with no top-left loyalty icon)
 */
export function getCardLoyaltyCrestUrl(
  faction: FactionId,
  loyaltyLevel: number | null | undefined
): string | null {
  if (faction === 'Zal') return null;
  const tierIndex = Math.max(1, Math.min(5, (loyaltyLevel ?? 0) + 1));
  return `/faction-icons/${encodeURIComponent(`${faction}_${tierIndex}.svg`)}`;
}

/**
 * Splits longer multi-word card titles onto 2 balanced lines matching the
 * Affinity Publisher 2 Classic layout (e.g., "Dimension" / "Eraser",
 * "Lost Crowd" / "Member", "Experiment:" / "Mirror").
 */
export function wrapClassicCardTitle(rawTitle: string): string[] {
  const title = (rawTitle ?? '').trim();
  if (!title) return [];
  if (title.length <= 13 || !title.includes(' ')) {
    return [title];
  }

  const words = title.split(/\s+/);
  if (words.length === 2) {
    return words;
  }

  const mid = title.length / 2;
  let bestSplit = 1;
  let bestDist = Infinity;
  for (let i = 1; i < words.length; i++) {
    const leftLen = words.slice(0, i).join(' ').length;
    const dist = Math.abs(leftLen - mid);
    if (dist < bestDist) {
      bestDist = dist;
      bestSplit = i;
    }
  }

  return [words.slice(0, bestSplit).join(' '), words.slice(bestSplit).join(' ')];
}

export interface EffectTextSpan {
  text: string;
  bold: boolean;
  /** When present (0..4), can render as an inline faction loyalty crest SVG on Rules cards */
  loyaltyTag?: number;
  /** Extra horizontal tab gap after a bold Keyword header on Keywords reference cards */
  isKeywordHeader?: boolean;
}

const EFFECT_TYPE_TAG_SOURCE = '(?:Auto|Play|Re,\\s*Play|Use|Exh|Hand|Obl|Dis|Pay|Re)';
const PHASE_MARKER_SOURCE = '(?:GS|S|D|G|C|R|E)(?:\\/(?:S|D|G|C|R|E))*';

const LEADING_PREFIX_RE = new RegExp(
  `^((?:Gene\\s+)?(?:${PHASE_MARKER_SOURCE}\\s+)?(?:\\s*\\(${EFFECT_TYPE_TAG_SOURCE}\\))+:)\\s*`
);

const INLINE_TOKEN_RE = new RegExp(
  `(\\[L[0-4]\\]|\\b(?:Gene\\s+(?:${PHASE_MARKER_SOURCE}\\s+)?|${PHASE_MARKER_SOURCE}\\s+)(?:\\s*\\(${EFFECT_TYPE_TAG_SOURCE}\\))+:?|(?:\\(${EFFECT_TYPE_TAG_SOURCE}\\))+:?|\\b(?:Repliable|Repeatable(?:\\s+\\d+)?|Initialize|OPT(?:\\s+per\\s+card)?)\\b)`,
  'g'
);

export function isKeywordsReferenceCard(card: Pick<CardDefinition, 'id' | 'name' | 'layout'>): boolean {
  if (card.layout !== 'Rules') return false;
  return card.id.toUpperCase().endsWith('R02') || card.name.toLowerCase().includes('keyword');
}

/**
 * Tokenizes card effects or faction rules/keywords into styled spans matching
 * the Classic Remnants print formatting (bolding timing/activation prefixes,
 * inline [L1]-[L4] loyalty crest icons, Repliable/Repeatable, and tab-indented keyword headers).
 */
export function tokenizeCardEffectParagraphs(
  effects: string,
  layout: CardLayout,
  isKeywordsCard = false
): EffectTextSpan[][] {
  const cleaned = (effects ?? '').replace(/\r\n/g, '\n').trim();
  if (!cleaned) return [];

  const rawLines = cleaned
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0);

  return rawLines.map((line) => {
    const spans: EffectTextSpan[] = [];
    let rest = line;

    if (layout === 'Rules' && isKeywordsCard) {
      // Canonical <XX>R02 Keywords rows use either tabs (\t+) or multi-space runs (\s{2,}) between Term and Definition
      const tabOrSpacesMatch = rest.match(/^([^\t\n]+?)(?:\t+|\s{2,})(.+)$/);
      if (tabOrSpacesMatch) {
        spans.push({
          text: `${tabOrSpacesMatch[1].trim()} — `,
          bold: true,
          isKeywordHeader: true,
        });
        rest = tabOrSpacesMatch[2].trim();
      } else {
        const dashIdx = rest.indexOf(' - ');
        const colonIdx = rest.indexOf(': ');
        const splitAt =
          dashIdx > 0 && dashIdx < 40
            ? dashIdx
            : colonIdx > 0 && colonIdx < 40
              ? colonIdx
              : -1;
        if (splitAt > 0) {
          const sepLen = rest[splitAt] === ':' ? 2 : 3;
          spans.push({
            text: `${rest.slice(0, splitAt).trim()} — `,
            bold: true,
            isKeywordHeader: true,
          });
          rest = rest.slice(splitAt + sepLen).trim();
        }
      }
    } else {
      // Preserve leading opening smart/straight quote before a quoted granted ability (e.g. ZL018)
      if ((rest.startsWith('\u201C') || rest.startsWith('"')) && rest.length > 1) {
        const afterQuote = rest.slice(1);
        if (/^(?:\[L[0-4]\]\s*)?(?:Gene\s+|(?:GS|S|D|G|C|R|E)\b|\()/.test(afterQuote)) {
          spans.push({ text: rest[0], bold: false });
          rest = afterQuote;
        }
      }

      // Optional leading [L0]..[L4] tag before timing prefix
      const leadingTierMatch = rest.match(/^(\[L([0-4])\])\s*/);
      if (leadingTierMatch) {
        spans.push({
          text: `${leadingTierMatch[1]} `,
          bold: true,
          loyaltyTag: Number(leadingTierMatch[2]),
        });
        rest = rest.slice(leadingTierMatch[0].length);
      }

      const prefixMatch = rest.match(LEADING_PREFIX_RE);
      if (prefixMatch) {
        const trailingSpace = prefixMatch[0].length > prefixMatch[1].length ? ' ' : '';
        spans.push({ text: `${prefixMatch[1]}${trailingSpace}`, bold: true });
        rest = rest.slice(prefixMatch[0].length);
      }
    }

    let lastIdx = 0;
    for (const match of rest.matchAll(INLINE_TOKEN_RE)) {
      const mIdx = match.index ?? 0;
      if (mIdx > lastIdx) {
        spans.push({ text: rest.slice(lastIdx, mIdx), bold: false });
      }
      const tok = match[0];
      const tierDigits = tok.match(/^\[L([0-4])\]$/);
      spans.push({
        text: tok,
        bold: true,
        loyaltyTag: tierDigits ? Number(tierDigits[1]) : undefined,
      });
      lastIdx = mIdx + tok.length;
    }

    if (lastIdx < rest.length) {
      spans.push({ text: rest.slice(lastIdx), bold: false });
    }

    return spans;
  });
}

function estimateWrappedHeight(
  paragraphs: EffectTextSpan[][],
  maxLineW: number,
  fontSize: number,
  lineHeight: number,
  paraGap: number,
  useInlineIcons: boolean
): number {
  let totalLines = 0;

  for (const spans of paragraphs) {
    let lineW = 0;
    let linesInPara = 1;

    for (const span of spans) {
      if (useInlineIcons && span.loyaltyTag !== undefined) {
        const iconW = fontSize * 1.32;
        if (lineW > 0 && lineW + iconW > maxLineW) {
          linesInPara++;
          lineW = iconW;
        } else {
          lineW += iconW;
        }
        continue;
      }

      if (span.isKeywordHeader) {
        const headerW = span.text.length * fontSize * 0.5;
        lineW += headerW;
        continue;
      }

      const charFactor = span.bold ? 0.485 : 0.445;
      const words = span.text.split(/(\s+)/).filter((w) => w.length > 0);
      for (const word of words) {
        const isSpace = /^\s+$/.test(word);
        if (isSpace && lineW === 0) continue;
        const wordW = isSpace ? fontSize * 0.23 : word.length * fontSize * charFactor;
        if (!isSpace && lineW > 0 && lineW + wordW > maxLineW) {
          linesInPara++;
          lineW = wordW;
        } else {
          lineW += wordW;
        }
      }
    }

    totalLines += linesInPara;
  }

  return totalLines * (fontSize * lineHeight) + Math.max(0, paragraphs.length - 1) * paraGap;
}

export function solveOptimalBoxFontSize(
  paragraphs: EffectTextSpan[][],
  innerW: number,
  innerH: number,
  options: {
    minFont: number;
    maxFont: number;
    lineHeight: number;
    paraGapRatio: number;
    useInlineIcons: boolean;
  }
): number {
  if (paragraphs.length === 0) return options.maxFont;
  const targetH = innerH * 0.94;
  for (let size = options.maxFont; size >= options.minFont; size -= 0.25) {
    const paraGap = size * options.paraGapRatio;
    const needed = estimateWrappedHeight(
      paragraphs,
      innerW,
      size,
      options.lineHeight,
      paraGap,
      options.useInlineIcons
    );
    if (needed <= targetH) {
      return Number(size.toFixed(2));
    }
  }
  return options.minFont;
}

export interface ComputedCardGeometry {
  width: 500;
  height: 700;
  trim: number;
  outerRadius: number;
  innerX: number;
  innerY: number;
  innerW: number;
  innerH: number;
  innerRadius: number;
  factionFill: string;
  frameStroke: string;
  isZal: boolean;
  isZalFullBleed: boolean;
  showCrest: boolean;
  crestX: number;
  crestY: number;
  crestSize: number;
  headerLines: string[];
  headerX: number;
  headerFirstLineY: number;
  headerLineStep: number;
  headerFontSize: number;
  tokenSubTitle: { text: string; x: number; y: number; fontSize: number } | null;
  showStats: boolean;
  leftRailX: number;
  rightRailX: number;
  topStatLabelY: number;
  topStatValueY: number;
  bottomStatLabelY: number;
  bottomStatValueY: number;
  statLabelSize: number;
  statValueSize: number;
  textBox: { x: number; y: number; w: number; h: number; fontSize: number; lineHeight: number } | null;
  footerBox: {
    x: number;
    y: number;
    w: number;
    h: number;
    leftLabel: string;
    rightLabel: string;
    mergedIntoTextBox?: boolean;
  } | null;
}

export function computeClassicCardGeometry(
  card: CardDefinition,
  theme: CardDesignTheme,
  artTransform: CardArtTransform
): ComputedCardGeometry {
  const isZal = card.faction === 'Zal';
  const layout = card.layout;
  const isPureBack = layout === 'Back';
  const isRules = layout === 'Rules';
  const isBackStats = layout === 'Back Stats';
  const isBackText = layout === 'Back Text';
  const isTextless = layout === 'Textless';
  const isText = layout === 'Text' || layout === 'Other';

  // Zal playable & rules cards use full-bleed white cardstock; ZLB01 back uses charcoal inner rect
  const isZalFullBleed = isZal && !isPureBack;
  const factionFill =
    isZal && isPureBack
      ? theme.zalSymbolColor
      : (theme.factionColors[card.faction] ?? STYLE_STANDARDS_FACTION_HEX[card.faction]);
  const frameStroke = isZal ? theme.zalSymbolColor : factionFill;

  const trim = theme.outerTrimWidth;
  const innerX = isZalFullBleed ? 2 : trim;
  const innerY = isZalFullBleed ? 2 : trim;
  const innerW = isZalFullBleed ? 496 : 500 - trim * 2;
  const innerH = isZalFullBleed ? 696 : 700 - trim * 2;
  const outerRadius = theme.cornerRadius;
  const innerRadius = isZalFullBleed ? outerRadius : Math.max(6, outerRadius - 2);

  // Top-left crest appears on Text, Textless, Rules, Back Stats, and Back Text for non-Zal factions
  const showCrest = !isZal && !isPureBack;
  const crestX = trim + 22;
  const crestY = trim + 22;
  const crestSize = 54;

  // Classic header text:
  // - Rules cards show the Faction name ("Sorcerers", "Zal", etc.)
  // - Token Back Stats / Back Text cards show the Faction name at top and Token Name below the emblem
  // - Zal Pure Back (ZLB01) shows "Zal" at top
  // - Playable Text / Textless cards show wrapped 1- or 2-line Card Name at top
  let rawHeader = '';
  if (isRules) {
    const cleanName = (card.name ?? '').trim();
    const isCanonicalRulesTitle =
      cleanName.toLowerCase().endsWith(' rules') || cleanName.toLowerCase().endsWith(' keywords');
    rawHeader = isCanonicalRulesTitle ? card.faction : cleanName || card.faction;
  } else if (isBackStats || isBackText) {
    rawHeader = card.faction;
  } else if (isPureBack && isZal) {
    rawHeader = 'Zal';
  } else if (!isPureBack) {
    rawHeader = (card.name ?? '').trim();
  }

  const headerLines = isRules ? (rawHeader ? [rawHeader] : []) : wrapClassicCardTitle(rawHeader);
  const longestHeaderLine = headerLines.reduce((m, l) => Math.max(m, l.length), 0);
  const baseHeaderSize =
    longestHeaderLine <= 11
      ? 43
      : longestHeaderLine <= 14
        ? 38
        : longestHeaderLine <= 17
          ? 34
          : 29;
  const headerFontSize = Number((baseHeaderSize * theme.titleFontScale).toFixed(1));
  const headerX = showCrest && headerLines[0] && headerLines[0].length >= 12 ? 268 : 250;
  const headerFirstLineY = headerLines.length > 1 ? trim + 52 : trim + 62;
  const headerLineStep = Math.round(headerFontSize * 1.04);

  let tokenSubTitle: ComputedCardGeometry['tokenSubTitle'] = null;
  if ((isBackStats || isBackText) && card.name.trim()) {
    const tokName = card.name.trim();
    const tokSize = Number(((tokName.length <= 14 ? 42 : 35) * theme.titleFontScale).toFixed(1));
    tokenSubTitle = {
      text: tokName,
      x: 250,
      y: isBackText ? 530 : 590,
      fontSize: tokSize,
    };
  }

  // Classic Affinity cards print ATK/HP & SPD/DUR labels on Back Text (Crowd Member) as well as Back Stats & Playable cards
  const showStats = isText || isTextless || isBackStats || isBackText;
  const leftRailX = trim + 42;
  const rightRailX = 500 - trim - 42;
  const topStatLabelY = 252;
  const topStatValueY = 285;
  const bottomStatLabelY = 324;
  const bottomStatValueY = 357;
  const statLabelSize = Number((14.5 * theme.statFontScale).toFixed(1));
  const statValueSize = Number((31 * theme.statFontScale).toFixed(1));

  const boxX = trim + 22;
  const boxW = 500 - (trim + 22) * 2;

  let textBox: ComputedCardGeometry['textBox'] = null;
  const fxText = (card.effects ?? '').trim();

  if (isRules) {
    const isKwCard = isKeywordsReferenceCard(card);
    const rulesBoxX = trim + 16;
    const rulesBoxW = 500 - (trim + 16) * 2;
    const rulesBoxY = trim + 90;
    const rulesBoxH = 700 - trim * 2 - 102;
    const paragraphs = tokenizeCardEffectParagraphs(fxText, card.layout, isKwCard);
    const useInlineIcons = theme.inlineLoyaltyIconsOnRules && !isZal;
    // Keywords cards render a 3px faction accent bar + 8px left padding per glossary entry
    const availTextW = isKwCard ? rulesBoxW - 39 : rulesBoxW - 28;
    const availTextH = isKwCard ? rulesBoxH - 28 : rulesBoxH - 22;
    const solvedBaseFont = solveOptimalBoxFontSize(paragraphs, availTextW, availTextH, {
      minFont: 12.25,
      maxFont: 23.5,
      lineHeight: 1.2,
      paraGapRatio: isKwCard ? 0.52 : 0.38,
      useInlineIcons,
    });
    const fontSize = Math.max(
      10.5,
      Number((solvedBaseFont * theme.effectsFontScale + artTransform.textSizeDelta).toFixed(2))
    );
    textBox = {
      x: rulesBoxX,
      y: rulesBoxY,
      w: rulesBoxW,
      h: rulesBoxH,
      fontSize,
      lineHeight: 1.2,
    };
  } else if (isBackText && fxText.length > 0) {
    // Unified bottom box containing effect line on top + "Back: Minion  Cost: 0" at bottom (matches Crowd Member.png)
    const fontSize = Math.max(
      11,
      Number((17.5 * theme.effectsFontScale + artTransform.textSizeDelta).toFixed(2))
    );
    textBox = {
      x: boxX,
      y: 556,
      w: boxW,
      h: 102,
      fontSize,
      lineHeight: 1.22,
    };
  } else if (isText && fxText.length > 0) {
    const paragraphs = tokenizeCardEffectParagraphs(fxText, card.layout, false);
    const playBoxH = 188;
    const solvedBaseFont = solveOptimalBoxFontSize(paragraphs, boxW - 28, playBoxH - 18, {
      minFont: 11.8,
      maxFont: 20.5,
      lineHeight: 1.19,
      paraGapRatio: 0.36,
      useInlineIcons: false,
    });
    const fontSize = Math.max(
      10,
      Number((solvedBaseFont * theme.effectsFontScale + artTransform.textSizeDelta).toFixed(2))
    );
    textBox = {
      x: boxX,
      y: 404,
      w: boxW,
      h: playBoxH,
      fontSize,
      lineHeight: 1.19,
    };
  }

  let footerBox: ComputedCardGeometry['footerBox'] = null;
  if (isText || isTextless || isBackStats || isBackText) {
    const hasRegion = card.region && card.region !== 'None';
    const leftLabel = hasRegion ? `${card.region}: ${card.type}` : card.type;
    const rightLabel = `Cost: ${card.cost && card.cost.trim().length > 0 ? card.cost.trim() : '0'}`;
    if (isBackText && textBox) {
      footerBox = {
        x: boxX,
        y: 610,
        w: boxW,
        h: 46,
        leftLabel,
        rightLabel,
        mergedIntoTextBox: true,
      };
    } else {
      footerBox = {
        x: boxX,
        y: 608,
        w: boxW,
        h: 48,
        leftLabel,
        rightLabel,
      };
    }
  }

  return {
    width: 500,
    height: 700,
    trim,
    outerRadius,
    innerX,
    innerY,
    innerW,
    innerH,
    innerRadius,
    factionFill,
    frameStroke,
    isZal,
    isZalFullBleed,
    showCrest,
    crestX,
    crestY,
    crestSize,
    headerLines,
    headerX,
    headerFirstLineY,
    headerLineStep,
    headerFontSize,
    tokenSubTitle,
    showStats,
    leftRailX,
    rightRailX,
    topStatLabelY,
    topStatValueY,
    bottomStatLabelY,
    bottomStatValueY,
    statLabelSize,
    statValueSize,
    textBox,
    footerBox,
  };
}

export function readBoardCardModeCookie(cookieStr?: string): BoardCardDisplayMode | null {
  const source =
    cookieStr !== undefined
      ? cookieStr
      : typeof document !== 'undefined'
        ? document.cookie
        : '';
  if (!source) return null;
  for (const part of source.split(';')) {
    const trimmed = part.trim();
    if (trimmed.startsWith(`${BOARD_CARD_MODE_COOKIE_KEY}=`)) {
      const value = decodeURIComponent(trimmed.slice(BOARD_CARD_MODE_COOKIE_KEY.length + 1)).trim();
      if (value === 'full' || value === 'compact') return value;
    }
  }
  return null;
}

function writeBoardCardModeCookie(mode: BoardCardDisplayMode): void {
  if (typeof document === 'undefined') return;
  try {
    document.cookie = `${BOARD_CARD_MODE_COOKIE_KEY}=${encodeURIComponent(
      mode
    )}; path=/; max-age=31536000; SameSite=Lax`;
  } catch {
    // Ignore cookie write errors in restricted contexts
  }
}

export function parseCardVisualConfigJson(
  rawJson: string,
  cookieFallbackMode?: BoardCardDisplayMode | null
): CardVisualConfigBundle | null {
  try {
    const parsed = JSON.parse(rawJson) as Partial<CardVisualConfigBundle> & {
      boardCardModeExplicit?: boolean;
    };
    if (!parsed || typeof parsed !== 'object') return null;
    const rawTheme = (parsed.theme ?? {}) as Partial<CardDesignTheme>;
    const isExplicit = (parsed as { boardCardModeExplicit?: boolean }).boardCardModeExplicit === true;
    const theme = normalizeCardDesignTheme({
      ...rawTheme,
      boardCardMode:
        isExplicit && (rawTheme.boardCardMode === 'full' || rawTheme.boardCardMode === 'compact')
          ? rawTheme.boardCardMode
          : (cookieFallbackMode ?? 'full'),
    });
    const artOverrides: Record<string, Partial<CardArtTransform>> = {};
    if (parsed.artOverrides && typeof parsed.artOverrides === 'object') {
      for (const [cardId, entry] of Object.entries(parsed.artOverrides)) {
        if (cardId && entry && typeof entry === 'object') {
          artOverrides[cardId] = { ...entry };
        }
      }
    }
    return {
      version: 1,
      theme,
      artOverrides,
      ...(isExplicit ? { boardCardModeExplicit: true } : {}),
    };
  } catch {
    return null;
  }
}

let cachedBundle: CardVisualConfigBundle | null = null;

export function loadCardVisualConfig(): CardVisualConfigBundle {
  if (cachedBundle) return cachedBundle;
  if (typeof window === 'undefined') {
    return {
      version: 1,
      theme: { ...DEFAULT_CLASSIC_THEME },
      artOverrides: {},
    };
  }
  const cookieMode = readBoardCardModeCookie();
  try {
    const raw = window.localStorage.getItem(CARD_VISUAL_STORAGE_KEY);
    if (raw) {
      const parsed = parseCardVisualConfigJson(raw, cookieMode);
      if (parsed) {
        cachedBundle = parsed;
        return parsed;
      }
    }
  } catch {
    // Ignore storage read errors
  }
  cachedBundle = {
    version: 1,
    theme: {
      ...DEFAULT_CLASSIC_THEME,
      factionColors: { ...STYLE_STANDARDS_FACTION_HEX },
      boardCardMode: cookieMode ?? DEFAULT_CLASSIC_THEME.boardCardMode,
    },
    artOverrides: {},
  };
  return cachedBundle;
}

export function saveCardVisualConfig(next: CardVisualConfigBundle): void {
  const isExplicitMode =
    next.boardCardModeExplicit === true ||
    (cachedBundle !== null && next.theme.boardCardMode !== cachedBundle.theme.boardCardMode);
  const normalized: CardVisualConfigBundle = {
    version: 1,
    theme: normalizeCardDesignTheme(next.theme),
    artOverrides: { ...next.artOverrides },
    ...(isExplicitMode ? { boardCardModeExplicit: true } : {}),
  };
  cachedBundle = normalized;
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(CARD_VISUAL_STORAGE_KEY, JSON.stringify(normalized));
  } catch {
    // Ignore quota or private browsing errors
  }
  if (isExplicitMode) {
    writeBoardCardModeCookie(normalized.theme.boardCardMode);
  }
  window.dispatchEvent(new CustomEvent(CARD_VISUAL_EVENT));
}

export function useCardVisualConfig() {
  const [config, setConfig] = useState<CardVisualConfigBundle>(() => loadCardVisualConfig());

  useEffect(() => {
    const handleSync = () => {
      setConfig(loadCardVisualConfig());
    };
    window.addEventListener(CARD_VISUAL_EVENT, handleSync);
    window.addEventListener('storage', handleSync);
    return () => {
      window.removeEventListener(CARD_VISUAL_EVENT, handleSync);
      window.removeEventListener('storage', handleSync);
    };
  }, []);

  const updateTheme = useCallback((patch: Partial<CardDesignTheme>) => {
    const cur = loadCardVisualConfig();
    const isExplicitMode =
      patch.boardCardMode !== undefined || cur.boardCardModeExplicit === true;
    saveCardVisualConfig({
      ...cur,
      theme: normalizeCardDesignTheme({ ...cur.theme, ...patch }),
      ...(isExplicitMode ? { boardCardModeExplicit: true } : {}),
    });
  }, []);

  const resetThemeToClassic = useCallback(() => {
    const cur = loadCardVisualConfig();
    saveCardVisualConfig({
      ...cur,
      theme: {
        ...DEFAULT_CLASSIC_THEME,
        factionColors: { ...STYLE_STANDARDS_FACTION_HEX },
      },
    });
  }, []);

  const updateCardArtOverride = useCallback(
    (cardId: string, patch: Partial<CardArtTransform>) => {
      const cur = loadCardVisualConfig();
      const existing = cur.artOverrides[cardId] ?? {};
      saveCardVisualConfig({
        ...cur,
        artOverrides: {
          ...cur.artOverrides,
          [cardId]: {
            ...existing,
            ...patch,
          },
        },
      });
    },
    []
  );

  const resetCardArtOverride = useCallback((cardId: string) => {
    const cur = loadCardVisualConfig();
    const nextOverrides = { ...cur.artOverrides };
    delete nextOverrides[cardId];
    saveCardVisualConfig({
      ...cur,
      artOverrides: nextOverrides,
    });
  }, []);

  const replaceFullConfig = useCallback((bundle: CardVisualConfigBundle) => {
    saveCardVisualConfig(bundle);
  }, []);

  return {
    config,
    theme: config.theme,
    artOverrides: config.artOverrides,
    updateTheme,
    resetThemeToClassic,
    updateCardArtOverride,
    resetCardArtOverride,
    replaceFullConfig,
  };
}

export function createBlankPrototypeCard(index = 1): CardDefinition {
  return {
    num: `P${String(index).padStart(3, '0')}`,
    id: `PROTO_${String(index).padStart(2, '0')}`,
    linkedCardId: null,
    layout: 'Text',
    name: `Prototype Card ${index}`,
    faction: 'Kingdom',
    region: 'Front',
    type: 'Minion',
    loyaltyLevel: 1,
    cost: 'LV2',
    atk: 2,
    hp: 3,
    spd: 1,
    dur: null,
    effects: '(Play): Draw 1 card.\nG/R (Exh): Gain 1 HP. Repliable',
    source: 'imported',
  };
}

export function loadSavedPrototypes(): CardDefinition[] {
  if (typeof window === 'undefined') return [createBlankPrototypeCard(1)];
  try {
    const raw = window.localStorage.getItem(CARD_PROTOTYPES_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length > 0) {
        return parsed as CardDefinition[];
      }
    }
  } catch {
    // Ignore storage read errors
  }
  return [createBlankPrototypeCard(1)];
}

export function savePrototypes(cards: CardDefinition[]): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(CARD_PROTOTYPES_STORAGE_KEY, JSON.stringify(cards));
  } catch {
    // Ignore quota errors
  }
}
