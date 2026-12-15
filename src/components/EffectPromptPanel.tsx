import { useEffect, useMemo, useState } from 'react';
import { MousePointerClick, Sparkles, X } from 'lucide-react';
import { createSeedDataset } from '../data/tabs';
import { describeEffectOp } from '../engine/effects';
import { isHiddenCard } from '../engine/projection';
import type {
  CardDefinition,
  EffectOp,
  MatchState,
  PendingPrompt,
  PlayerId,
  PromptCandidate,
} from '../engine/types';
import { MatchCardHoverPortal, useMatchCardHover } from './MatchCardHoverPreview';
import { RemnantsCard } from './RemnantsCard';
import { resolveTokenFace } from './tokenFace';

let fallbackPromptCatalog: Map<string, CardDefinition> | null = null;
function getPromptCardCatalog(
  provided?: ReadonlyMap<string, CardDefinition> | null
): ReadonlyMap<string, CardDefinition> {
  if (provided) return provided;
  if (!fallbackPromptCatalog) {
    const ds = createSeedDataset();
    fallbackPromptCatalog = new Map(ds.cards.map((c) => [c.id, c]));
  }
  return fallbackPromptCatalog;
}

function isChroniteDualCard(val: unknown): val is CardDefinition {
  if (!val || typeof val !== 'object') return false;
  const c = val as Partial<CardDefinition>;
  return (
    typeof c.id === 'string' &&
    typeof c.name === 'string' &&
    c.faction === 'Chronites' &&
    typeof c.linkedCardId === 'string' &&
    c.linkedCardId.length > 0
  );
}

function resolveChronitePairFromCard(
  base: CardDefinition,
  catalog: ReadonlyMap<string, CardDefinition>
): { pastCard: CardDefinition; futureCard: CardDefinition } | null {
  const canonicalBase = catalog.get(base.id) ?? base;
  const linked = canonicalBase.linkedCardId
    ? (catalog.get(canonicalBase.linkedCardId) ?? null)
    : null;
  const pastCard =
    canonicalBase.region === 'Past'
      ? canonicalBase
      : linked?.region === 'Past'
        ? linked
        : null;
  const futureCard =
    canonicalBase.region === 'Future'
      ? canonicalBase
      : linked?.region === 'Future'
        ? linked
        : null;
  return pastCard && futureCard ? { pastCard, futureCard } : null;
}

function extractOptionPayloadFaceCard(
  ops: ReadonlyArray<EffectOp>,
  match: MatchState,
  catalog: ReadonlyMap<string, CardDefinition>
): CardDefinition | null {
  const firstOp = ops[0];
  if (!firstOp || firstOp.op !== 'FACTION_CUSTOM' || !firstOp.payload) return null;
  const payload = firstOp.payload;

  // 1a. Direct `payload.faceCard` (e.g. CN_COMMIT_HERALD_FACE_CHOICE in chronites.ts)
  if (isChroniteDualCard(payload.faceCard)) {
    return catalog.get(payload.faceCard.id) ?? payload.faceCard;
  }

  // 1b. Hand reference payload (e.g. ZL005_MERCHANT_CHOOSE_FACE in zal.ts)
  if (
    (payload.handOwner === 'P1' || payload.handOwner === 'P2') &&
    typeof payload.handIndex === 'number'
  ) {
    const handCard = match.players[payload.handOwner]?.hand[payload.handIndex];
    if (handCard && !isHiddenCard(handCard) && isChroniteDualCard(handCard)) {
      const pair = resolveChronitePairFromCard(handCard, catalog);
      if (pair) {
        return payload.chosenSide === 'FUTURE' ? pair.futureCard : pair.pastCard;
      }
      return catalog.get(handCard.id) ?? handCard;
    }
  }

  return null;
}

function matchChroniteCardFromOptionLabel(
  label: string,
  catalog: ReadonlyMap<string, CardDefinition>
): CardDefinition | null {
  // 2a. Exact card name parsed from `"Past: <Card Name> (Cost ...)"` or `"Play Future side: <Card Name> (...)"`
  const prefixMatch = label.match(
    /^(?:Play\s+)?(?:Past|Future)(?:\s+(?:side|face))?:\s*(.+?)(?:\s*\(|$)/i
  );
  if (prefixMatch) {
    const targetNameLower = prefixMatch[1].trim().toLowerCase();
    for (const c of catalog.values()) {
      if (c.faction !== 'Chronites' || !c.linkedCardId) continue;
      if (c.name.trim().toLowerCase() === targetNameLower) {
        return c;
      }
    }
  }

  // 2b. Longest Chronites card-name match anywhere in the option label
  const labelLower = label.toLowerCase();
  let bestCard: CardDefinition | null = null;
  let bestLen = 0;
  for (const c of catalog.values()) {
    if (c.faction !== 'Chronites' || !c.linkedCardId) continue;
    const name = c.name.trim();
    if (name.length <= bestLen) continue;
    if (labelLower.includes(name.toLowerCase())) {
      bestCard = c;
      bestLen = name.length;
    }
  }
  return bestCard;
}

/**
 * Resolves the Past & Future CardDefinitions for a 2-option Chronites face-choice prompt.
 * Order of precedence (critical when a Chronites card like Dimension Weaver Heralds a DIFFERENT Chronites card):
 *   1. Option `ops[0]` payload (`payload.faceCard` or `{ handOwner, handIndex }`) / explicit option `card` or `cardId`
 *   2. Exact / longest Chronites card-name match in `opt.label`
 *   3. Last-resort fallback to `prompt.context.sourceCard`
 */
export function resolveChroniteDualFaceOptionCards(
  prompt: Extract<PendingPrompt, { kind: 'CHOOSE_OPTION' }>,
  match: MatchState,
  catalog: ReadonlyMap<string, CardDefinition>
): Array<{
  opt: { label: string; ops: EffectOp[] };
  faceCard: CardDefinition;
  isFuture: boolean;
}> | null {
  if (prompt.options.length !== 2) return null;
  const hasPastOpt = prompt.options.some((o) => /\bPast\b/i.test(o.label));
  const hasFutureOpt = prompt.options.some((o) => /\bFuture\b/i.test(o.label));
  if (!hasPastOpt || !hasFutureOpt) return null;

  const perOptionDirect = prompt.options.map((opt) => {
    const optMeta = opt as { label: string; ops: EffectOp[]; card?: CardDefinition; cardId?: string };
    if (optMeta.card && isChroniteDualCard(optMeta.card)) {
      return catalog.get(optMeta.card.id) ?? optMeta.card;
    }
    if (optMeta.cardId && catalog.has(optMeta.cardId)) {
      const fromId = catalog.get(optMeta.cardId)!;
      if (isChroniteDualCard(fromId)) return fromId;
    }
    return extractOptionPayloadFaceCard(opt.ops, match, catalog);
  });

  let baseCnCard: CardDefinition | null = perOptionDirect.find((c) => c !== null) ?? null;

  if (!baseCnCard) {
    for (const opt of prompt.options) {
      const fromLabel = matchChroniteCardFromOptionLabel(opt.label, catalog);
      if (fromLabel) {
        baseCnCard = fromLabel;
        break;
      }
    }
  }

  if (!baseCnCard) {
    const srcCard = prompt.context?.sourceCard;
    if (srcCard && isChroniteDualCard(srcCard)) {
      baseCnCard = catalog.get(srcCard.id) ?? srcCard;
    }
  }

  if (!baseCnCard) return null;
  const pair = resolveChronitePairFromCard(baseCnCard, catalog);
  if (!pair) return null;

  return prompt.options.map((opt, idx) => {
    const direct = perOptionDirect[idx] ?? matchChroniteCardFromOptionLabel(opt.label, catalog);
    const isFutureOpt = /\bFuture\b/i.test(opt.label);
    const faceCard =
      direct &&
      ((isFutureOpt && direct.region === 'Future') || (!isFutureOpt && direct.region === 'Past'))
        ? direct
        : isFutureOpt
          ? pair.futureCard
          : pair.pastCard;
    const isFuture = faceCard.region === 'Future' || isFutureOpt;
    return { opt, faceCard, isFuture };
  });
}

interface EffectPromptPanelProps {
  match: MatchState;
  cardCatalog?: ReadonlyMap<string, CardDefinition> | null;
  onResolveTargets: (player: PlayerId, selectedTargetIds: string[]) => void;
  onResolveOption: (player: PlayerId, selectedOptionIndex: number) => void;
  onCancelCostPrompt?: (player: PlayerId) => void;
  /** Optional controlled selection array synced with direct on-board / in-hand target clicking. */
  selectedIds?: string[];
  onToggleCandidateId?: (candId: string) => void;
}

export function EffectPromptPanel({
  match,
  cardCatalog = null,
  onResolveTargets,
  onResolveOption,
  onCancelCostPrompt,
  selectedIds: controlledSelectedIds,
  onToggleCandidateId,
}: EffectPromptPanelProps) {
  const prompt = match.pendingPrompt;
  const [internalSelectedIds, setInternalSelectedIds] = useState<string[]>([]);
  const [hoveredCandId, setHoveredCandId] = useState<string | null>(null);
  const candHover = useMatchCardHover(true);
  const catalog = useMemo(() => getPromptCardCatalog(cardCatalog), [cardCatalog]);

  const promptResetKey =
    prompt && prompt.kind !== 'DISCARD_TO_HAND_LIMIT'
      ? `${match.nextEventSeq}:${prompt.kind}:${prompt.player}:${prompt.title}:${prompt.description}`
      : null;

  useEffect(() => {
    setInternalSelectedIds([]);
  }, [promptResetKey]);

  if (!prompt || prompt.kind === 'DISCARD_TO_HAND_LIMIT') {
    return null;
  }

  const selectedIds = controlledSelectedIds ?? internalSelectedIds;
  const actingName = match.players[prompt.player].name;
  const explicitCanCancel = Boolean(prompt.canCancel);

  if (prompt.kind === 'CHOOSE_OPTION') {
    // Detect Chronites Past vs. Future dual-card face picker (e.g. Herald L2+ Past/Future choice)
    const heraldDualFaceOptions = resolveChroniteDualFaceOptionCards(prompt, match, catalog);

    return (
      <section
        role="region"
        aria-label="Effect Choice Prompt"
        className="rounded-lg border-2 border-[#A78BFA] bg-[#1E1B4B]/70 p-3 space-y-2.5 shadow-[0_8px_20px_rgba(15,23,42,0.8)]"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Sparkles className="h-4 w-4 text-[#C4B5FD] shrink-0" aria-hidden="true" />
            <h2 className="text-sm font-semibold text-[#F8FAFC]">{prompt.title}</h2>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-mono text-xs text-[#C4B5FD]">
              {actingName} ({prompt.player}) · Choose 1 Option
            </span>
            {explicitCanCancel && onCancelCostPrompt && (
              <button
                type="button"
                onClick={() => onCancelCostPrompt(prompt.player)}
                className="inline-flex items-center gap-1 rounded border border-[#475569] bg-[#0F172A] px-2 py-0.5 text-[11px] font-medium text-[#CBD5E1] hover:border-[#94A3B8] hover:text-[#F8FAFC] cursor-pointer whitespace-nowrap"
              >
                <X className="h-3 w-3" aria-hidden="true" />
                <span>Cancel (Esc)</span>
              </button>
            )}
          </div>
        </div>

        <p className="text-xs text-[#CBD5E1]">{prompt.description}</p>

        {prompt.title === '0-DUR Chronites Flip Order' && (
          <p className="rounded border border-[#A78BFA]/35 bg-[#0F172A]/70 px-2.5 py-1.5 text-[11px] leading-snug text-[#DDD6FE]">
            Batch check: each 0-DUR Chronite present when this check started flips once in your
            chosen order (a reverse face with 0 DUR will not flip again during this check).
          </p>
        )}

        {heraldDualFaceOptions ? (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {heraldDualFaceOptions.map(({ opt, faceCard, isFuture }, idx) => (
              <button
                key={idx}
                type="button"
                onClick={() => onResolveOption(prompt.player, idx)}
                className={`group rounded-lg border-2 p-2.5 text-left transition-all cursor-pointer flex flex-col items-center gap-2 ${
                  isFuture
                    ? 'border-[#38BDF8]/65 bg-[#0F172A]/95 hover:border-[#7DD3FC] hover:bg-[#0C4A6E]/35 shadow-[0_0_14px_rgba(56,189,248,0.2)]'
                    : 'border-[#F59E0B]/65 bg-[#0F172A]/95 hover:border-[#FDE68A] hover:bg-[#451A03]/35 shadow-[0_0_14px_rgba(245,158,11,0.2)]'
                }`}
              >
                <div className="flex w-full items-center justify-between gap-2">
                  <span
                    className={`rounded border px-2 py-0.5 font-mono text-[10px] font-bold uppercase tracking-wider ${
                      isFuture
                        ? 'border-[#38BDF8]/70 bg-[#0284C7]/25 text-[#BAE6FD]'
                        : 'border-[#F59E0B]/70 bg-[#D97706]/20 text-[#FDE68A]'
                    }`}
                  >
                    {isFuture ? 'Future Face (Front)' : 'Past Face (Back)'}
                  </span>
                  <span className="font-mono text-[11px] font-semibold text-[#E2E8F0]">
                    Cost {faceCard.cost || '0'}
                  </span>
                </div>

                <div className="w-full max-w-[188px] transition-transform group-hover:scale-[1.02]">
                  <RemnantsCard card={faceCard} />
                </div>

                <div className="w-full text-center space-y-0.5">
                  <p className="text-xs font-semibold text-[#F8FAFC]">{opt.label}</p>
                  {opt.ops.length > 0 && (
                    <p className="text-[11px] text-[#94A3B8]">
                      {opt.ops
                        .map(
                          (op) =>
                            describeEffectOp(op, prompt.context?.sourceCard?.name ?? faceCard.name)
                              .description
                        )
                        .join(' → ')}
                    </p>
                  )}
                </div>
              </button>
            ))}
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {prompt.options.map((opt, idx) => (
              <button
                key={idx}
                type="button"
                onClick={() => onResolveOption(prompt.player, idx)}
                className="rounded-md border border-[#A78BFA]/60 bg-[#0F172A] px-3 py-2 text-left hover:border-[#C4B5FD] hover:bg-[#1E293B] transition-colors cursor-pointer space-y-0.5"
              >
                <p className="text-xs font-semibold text-[#F8FAFC]">{opt.label}</p>
                <p className="text-[11px] text-[#94A3B8]">
                  {opt.ops
                    .map((op) => describeEffectOp(op, prompt.context.sourceCard.name).description)
                    .join(' → ')}
                </p>
              </button>
            ))}
          </div>
        )}
      </section>
    );
  }

  // CHOOSE_TARGETS | SORCERERS_GS_CHOOSE_CARD | CHOOSE_COST_CARDS
  const minTargets = prompt.kind === 'SORCERERS_GS_CHOOSE_CARD' ? 1 : prompt.minTargets;
  const maxTargets = prompt.kind === 'SORCERERS_GS_CHOOSE_CARD' ? 1 : prompt.maxTargets;
  const isSingleImmediate = maxTargets === 1;
  const isCostPrompt = prompt.kind === 'CHOOSE_COST_CARDS';
  const isGsChoice = prompt.kind === 'SORCERERS_GS_CHOOSE_CARD';
  const canSkipOptional = minTargets === 0 && !isCostPrompt && !isGsChoice;

  const hasCnCostCandidates = prompt.candidates.some(
    (c) => c.id.startsWith('cn-hand:') || c.id.startsWith('cn-setaside:')
  );

  const hasDirectSpatialCandidates = prompt.candidates.some(
    (c) =>
      c.id.startsWith('cn-hand:') ||
      c.id.startsWith('cn-setaside:') ||
      c.ref.kind === 'BOARD_CARD' ||
      c.ref.kind === 'BOARD_SLOT' ||
      c.ref.kind === 'PLAYER' ||
      c.ref.kind === 'HAND_INDEX' ||
      (c.ref.kind === 'MP_ZONE_CARD' && c.ref.zone === 'HAND') ||
      c.ref.kind === 'STACK_ITEM'
  );

  const toggleCandidate = (candId: string) => {
    if (onToggleCandidateId) {
      onToggleCandidateId(candId);
      return;
    }
    if (isSingleImmediate) {
      onResolveTargets(prompt.player, [candId]);
      return;
    }

    setInternalSelectedIds((prev) => {
      if (prev.includes(candId)) {
        return prev.filter((id) => id !== candId);
      }
      if (prev.length >= maxTargets) {
        return prev;
      }
      return [...prev, candId];
    });
  };

  const canConfirmMulti =
    selectedIds.length >= minTargets && selectedIds.length <= maxTargets;

  const borderClasses = isCostPrompt
    ? 'border-[#D97706] bg-[#451A03]/65'
    : 'border-[#A78BFA] bg-[#1E1B4B]/70';
  const accentText = isCostPrompt ? 'text-[#FCD34D]' : 'text-[#C4B5FD]';

  const cancelButtonLabel = (() => {
    if (!onCancelCostPrompt) return null;
    if (explicitCanCancel) return 'Cancel (Esc)';
    if (!isCostPrompt) return null;
    const cont = prompt.continuation;
    if (
      cont.kind === 'PLAY_FROM_HAND_DISCARD' ||
      cont.kind === 'PLAY_FROM_HAND_OBLITERATE' ||
      cont.kind === 'PLAY_FROM_HAND_BURY' ||
      cont.kind === 'PLAY_FROM_HAND_ABSORB' ||
      cont.kind === 'PLAY_FROM_HAND_MP' ||
      cont.kind === 'PLAY_FROM_HAND_CN' ||
      cont.kind === 'PLAY_FROM_HAND_POWER' ||
      cont.kind === 'COMMIT_STACK_PLAY_COST' ||
      cont.kind === 'KINGDOM_E_DISCARD_LEVEL' ||
      cont.kind === 'SORCERERS_GR_3MP_DRAW' ||
      cont.kind === 'ATTACH_MP_BATCH' ||
      hasCnCostCandidates
    ) {
      return 'Cancel (Esc)';
    }
    if (cont.kind === 'DRAIN_SOURCES' && cont.mode?.kind === 'DECONSTRUCTOR_BOOST') {
      return `Skip Drain (Deal ${cont.mode.baseAmount} DMG)`;
    }
    if (cont.kind === 'DRAIN_SOURCES' && cont.mode?.kind === 'NUMB_KEEP_EXHAUSTED') {
      return 'Decline Drain (Allow Unexhaust)';
    }
    if (cont.kind === 'PUPPETED_DISCARD_X') {
      return 'Take Damage Normally';
    }
    return null;
  })();

  const resolveCandidateHoverCard = (cand: PromptCandidate): CardDefinition | null => {
    const owner = match.players[prompt.player];
    if (cand.id.startsWith('cn-hand:')) {
      const idx = Number(cand.id.slice('cn-hand:'.length));
      const c = owner.hand[idx];
      return c && !isHiddenCard(c) ? c : null;
    }
    if (cand.id.startsWith('cn-setaside:')) {
      const idx = Number(cand.id.slice('cn-setaside:'.length));
      const c = owner.chroniteSetAsideCards[idx];
      return c && !isHiddenCard(c) ? c : null;
    }
    if (cand.ref.kind === 'HAND_INDEX') {
      const c = match.players[cand.ref.owner].hand[cand.ref.index];
      return c && !isHiddenCard(c) ? c : null;
    }
    if (cand.ref.kind === 'DISCARD_INDEX') {
      const c = match.players[cand.ref.owner].discard[cand.ref.index];
      return c && !isHiddenCard(c) ? c : null;
    }
    return null;
  };

  return (
    <section
      role="region"
      aria-label={
        isGsChoice
          ? 'Sorcerers Starting Card Prompt'
          : isCostPrompt
            ? 'Cost Selection Prompt'
            : 'Effect Target Prompt'
      }
      className={`rounded-lg border-2 p-3 space-y-2 shadow-[0_8px_20px_rgba(15,23,42,0.8)] ${borderClasses}`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <Sparkles className={`h-4 w-4 shrink-0 ${accentText}`} aria-hidden="true" />
          <h2 className="text-sm font-semibold text-[#F8FAFC] truncate">{prompt.title}</h2>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span className={`font-mono text-xs tabular-nums ${accentText}`}>
            {actingName} ({prompt.player}) ·{' '}
            {isSingleImmediate
              ? isGsChoice
                ? 'Choose 1 Card'
                : isCostPrompt
                  ? 'Select 1 Card'
                  : canSkipOptional
                    ? 'Optional · Click 1 Target or Skip'
                    : 'Select 1 Target'
              : minTargets === 0
                ? `Select up to ${maxTargets} (${selectedIds.length}/${maxTargets})`
                : minTargets === maxTargets
                  ? `Select ${minTargets} (${selectedIds.length}/${maxTargets})`
                  : `Select ${minTargets}–${maxTargets} (${selectedIds.length}/${maxTargets})`}
          </span>
          {canSkipOptional && isSingleImmediate && (
            <button
              type="button"
              onClick={() => onResolveTargets(prompt.player, [])}
              className="rounded border border-[#A78BFA]/60 bg-[#0F172A] px-2.5 py-1 text-xs font-medium text-[#E2E8F0] hover:border-[#C4B5FD] hover:bg-[#1E293B] cursor-pointer"
            >
              Skip / Stop
            </button>
          )}
          {cancelButtonLabel && onCancelCostPrompt && (
            <button
              type="button"
              onClick={() => onCancelCostPrompt(prompt.player)}
              className="inline-flex items-center gap-1 rounded border border-[#475569] bg-[#0F172A] px-2 py-0.5 text-[11px] font-medium text-[#CBD5E1] hover:border-[#94A3B8] hover:text-[#F8FAFC] cursor-pointer whitespace-nowrap"
            >
              <X className="h-3 w-3" aria-hidden="true" />
              <span>{cancelButtonLabel}</span>
            </button>
          )}
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#CBD5E1]">
        <p>{prompt.description}</p>
        {hasDirectSpatialCandidates && onToggleCandidateId && (
          <span className="inline-flex items-center gap-1 rounded border border-[#38BDF8]/40 bg-[#0F172A]/80 px-2 py-0.5 font-mono text-[10px] text-[#BAE6FD]">
            <MousePointerClick className="h-3 w-3 shrink-0" aria-hidden="true" />
            <span>
              {hasCnCostCandidates
                ? 'Click Hand cards or Set-Aside CN pills directly, or pick below'
                : 'Click highlighted board/hand targets directly or pick below'}
            </span>
          </span>
        )}
      </div>

      <div
        className={`grid grid-cols-1 gap-1.5 sm:grid-cols-2 lg:grid-cols-3 ${
          isGsChoice || prompt.candidates.length > 6 ? 'max-h-[210px] overflow-y-auto pr-1' : ''
        }`}
      >
        {prompt.candidates.map((cand) => {
          const isPicked = selectedIds.includes(cand.id);
          const isCnSetAside = cand.id.startsWith('cn-setaside:');
          const isCnHand = cand.id.startsWith('cn-hand:');
          const hoverCard = resolveCandidateHoverCard(cand);
          const hoverFace = hoverCard
            ? resolveTokenFace({
                card: hoverCard,
                ownerPlayer: match.players[prompt.player],
                cardCatalog: catalog,
              })
            : null;

          return (
            <div
              key={cand.id}
              onMouseEnter={(e) => {
                if (!hoverFace) return;
                setHoveredCandId(cand.id);
                candHover.onMouseEnter(e);
              }}
              onMouseLeave={() => {
                if (hoveredCandId === cand.id) setHoveredCandId(null);
                candHover.onMouseLeave();
              }}
              onPointerDown={candHover.onPointerDown}
            >
              {hoverFace && hoveredCandId === cand.id && (
                <MatchCardHoverPortal
                  anchor={candHover.anchor}
                  card={hoverFace.activeFaceCard}
                  otherSideCard={hoverFace.otherSideCard}
                  otherSideLabel={hoverFace.otherSideHeading}
                  activeSideLabel={hoverFace.activeSideLabel ?? undefined}
                />
              )}
              <button
                type="button"
                onClick={() => toggleCandidate(cand.id)}
                className={`w-full rounded-md border px-2.5 py-1.5 text-left transition-colors cursor-pointer space-y-0.5 ${
                  isPicked
                    ? 'border-[#D97706] bg-[#D97706]/25 text-[#F8FAFC] ring-1 ring-[#F59E0B]/60'
                    : isCnSetAside
                      ? 'border-[#C084FC]/65 bg-[#2E1065]/45 hover:border-[#E9D5FF] hover:bg-[#3B0764]/65'
                      : isCostPrompt
                        ? 'border-[#D97706]/50 bg-[#0F172A] hover:border-[#F59E0B] hover:bg-[#1E293B]'
                        : 'border-[#A78BFA]/50 bg-[#0F172A] hover:border-[#C4B5FD] hover:bg-[#1E293B]'
                }`}
              >
                <div className="flex items-center justify-between gap-1.5">
                  <p className="truncate text-xs font-semibold text-[#F8FAFC]">{cand.label}</p>
                  <div className="flex items-center gap-1 shrink-0">
                    {isCnSetAside && (
                      <span className="rounded border border-[#D8B4FE]/60 bg-[#581C87]/70 px-1 py-px font-mono text-[9px] font-semibold text-[#F3E8FF]">
                        Set-Aside CN
                      </span>
                    )}
                    {isCnHand && (
                      <span className="rounded border border-[#F59E0B]/50 bg-[#78350F]/45 px-1 py-px font-mono text-[9px] font-semibold text-[#FDE68A]">
                        Hand CN
                      </span>
                    )}
                    {isPicked && (
                      <span className="rounded bg-[#D97706] px-1 py-px font-mono text-[9px] font-bold text-[#0F172A]">
                        ✓
                      </span>
                    )}
                  </div>
                </div>
                {(cand.sublabel || isCnSetAside || isCnHand) && (
                  <p className="truncate font-mono text-[10px] text-[#94A3B8]">
                    {cand.sublabel ??
                      (isCnSetAside
                        ? 'Removes from game for 1 CN'
                        : 'Discards from hand for 1 CN')}
                  </p>
                )}
              </button>
            </div>
          );
        })}
      </div>

      {!isSingleImmediate && (
        <div className="flex flex-wrap items-center justify-end gap-2 pt-0.5">
          {minTargets === 0 && (
            <button
              type="button"
              onClick={() => onResolveTargets(prompt.player, [])}
              className="rounded-md border border-[#334155] bg-[#0F172A] px-3 py-1 text-xs font-medium text-[#CBD5E1] hover:border-[#475569] cursor-pointer"
            >
              Skip / Select None
            </button>
          )}
          <button
            type="button"
            disabled={!canConfirmMulti}
            onClick={() => onResolveTargets(prompt.player, selectedIds)}
            className="rounded-md bg-[#D97706] px-4 py-1 text-xs font-semibold text-[#0F172A] hover:bg-[#F59E0B] disabled:opacity-40 cursor-pointer"
          >
            Confirm {selectedIds.length}{' '}
            {isCostPrompt
              ? `Card${selectedIds.length === 1 ? '' : 's'}`
              : `Target${selectedIds.length === 1 ? '' : 's'}`}
          </button>
        </div>
      )}
    </section>
  );
}
