import { useEffect, useState } from 'react';
import { MousePointerClick, Sparkles, X } from 'lucide-react';
import { describeEffectOp } from '../engine/effects';
import type { MatchState, PlayerId } from '../engine/types';

interface EffectPromptPanelProps {
  match: MatchState;
  onResolveTargets: (player: PlayerId, selectedTargetIds: string[]) => void;
  onResolveOption: (player: PlayerId, selectedOptionIndex: number) => void;
  onCancelCostPrompt?: (player: PlayerId) => void;
  /** Optional controlled selection array synced with direct on-board / in-hand target clicking. */
  selectedIds?: string[];
  onToggleCandidateId?: (candId: string) => void;
}

export function EffectPromptPanel({
  match,
  onResolveTargets,
  onResolveOption,
  onCancelCostPrompt,
  selectedIds: controlledSelectedIds,
  onToggleCandidateId,
}: EffectPromptPanelProps) {
  const prompt = match.pendingPrompt;
  const [internalSelectedIds, setInternalSelectedIds] = useState<string[]>([]);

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

  if (prompt.kind === 'CHOOSE_OPTION') {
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
          <span className="font-mono text-xs text-[#C4B5FD]">
            {actingName} ({prompt.player}) · Choose 1 Option
          </span>
        </div>

        <p className="text-xs text-[#CBD5E1]">{prompt.description}</p>

        {prompt.title === '0-DUR Chronites Flip Order' && (
          <p className="rounded border border-[#A78BFA]/35 bg-[#0F172A]/70 px-2.5 py-1.5 text-[11px] leading-snug text-[#DDD6FE]">
            Batch check: each 0-DUR Chronite present when this check started flips once in your
            chosen order (a reverse face with 0 DUR will not flip again during this check).
          </p>
        )}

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

  const hasDirectSpatialCandidates = prompt.candidates.some(
    (c) =>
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
    if (!isCostPrompt || !onCancelCostPrompt) return null;
    const cont = prompt.continuation;
    if (
      cont.kind === 'PLAY_FROM_HAND_DISCARD' ||
      cont.kind === 'PLAY_FROM_HAND_OBLITERATE' ||
      cont.kind === 'PLAY_FROM_HAND_BURY' ||
      cont.kind === 'PLAY_FROM_HAND_ABSORB' ||
      cont.kind === 'PLAY_FROM_HAND_MP' ||
      cont.kind === 'KINGDOM_E_DISCARD_LEVEL' ||
      cont.kind === 'SORCERERS_GR_3MP_DRAW' ||
      cont.kind === 'ATTACH_MP_BATCH'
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
            <span>Click highlighted board/hand targets directly or pick below</span>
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
          return (
            <button
              key={cand.id}
              type="button"
              onClick={() => toggleCandidate(cand.id)}
              className={`rounded-md border px-2.5 py-1.5 text-left transition-colors cursor-pointer space-y-0.5 ${
                isPicked
                  ? 'border-[#D97706] bg-[#D97706]/25 text-[#F8FAFC] ring-1 ring-[#F59E0B]/60'
                  : isCostPrompt
                    ? 'border-[#D97706]/50 bg-[#0F172A] hover:border-[#F59E0B] hover:bg-[#1E293B]'
                    : 'border-[#A78BFA]/50 bg-[#0F172A] hover:border-[#C4B5FD] hover:bg-[#1E293B]'
              }`}
            >
              <div className="flex items-center justify-between gap-1.5">
                <p className="truncate text-xs font-semibold text-[#F8FAFC]">{cand.label}</p>
                {isPicked && (
                  <span className="rounded bg-[#D97706] px-1 py-px font-mono text-[9px] font-bold text-[#0F172A] shrink-0">
                    ✓
                  </span>
                )}
              </div>
              {cand.sublabel && (
                <p className="truncate font-mono text-[10px] text-[#94A3B8]">{cand.sublabel}</p>
              )}
            </button>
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
