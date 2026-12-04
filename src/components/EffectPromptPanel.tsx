import { useEffect, useState } from 'react';
import { Sparkles } from 'lucide-react';
import { describeEffectOp } from '../engine/effects';
import type { MatchState, PlayerId } from '../engine/types';

interface EffectPromptPanelProps {
  match: MatchState;
  onResolveTargets: (player: PlayerId, selectedTargetIds: string[]) => void;
  onResolveOption: (player: PlayerId, selectedOptionIndex: number) => void;
}

export function EffectPromptPanel({
  match,
  onResolveTargets,
  onResolveOption,
}: EffectPromptPanelProps) {
  const prompt = match.pendingPrompt;
  const [selectedIds, setSelectedIds] = useState<string[]>([]);

  const promptResetKey =
    prompt && (prompt.kind === 'CHOOSE_TARGETS' || prompt.kind === 'CHOOSE_OPTION')
      ? `${prompt.kind}:${prompt.player}:${prompt.title}:${prompt.description}`
      : null;

  useEffect(() => {
    setSelectedIds([]);
  }, [promptResetKey]);

  if (!prompt || (prompt.kind !== 'CHOOSE_TARGETS' && prompt.kind !== 'CHOOSE_OPTION')) {
    return null;
  }

  const actingName = match.players[prompt.player].name;

  if (prompt.kind === 'CHOOSE_OPTION') {
    return (
      <section
        role="region"
        aria-label="Effect Choice Prompt"
        className="rounded-lg border-2 border-[#A78BFA] bg-[#1E1B4B]/55 p-4 space-y-3"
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

        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          {prompt.options.map((opt, idx) => (
            <button
              key={idx}
              type="button"
              onClick={() => onResolveOption(prompt.player, idx)}
              className="rounded-md border border-[#A78BFA]/60 bg-[#0F172A] px-3.5 py-2.5 text-left hover:border-[#C4B5FD] hover:bg-[#1E293B] transition-colors cursor-pointer space-y-0.5"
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

  // CHOOSE_TARGETS
  const isSingleImmediate = prompt.minTargets === 1 && prompt.maxTargets === 1;

  const toggleCandidate = (candId: string) => {
    if (isSingleImmediate) {
      onResolveTargets(prompt.player, [candId]);
      return;
    }

    setSelectedIds((prev) => {
      if (prev.includes(candId)) {
        return prev.filter((id) => id !== candId);
      }
      if (prev.length >= prompt.maxTargets) {
        return prev;
      }
      return [...prev, candId];
    });
  };

  const canConfirmMulti =
    selectedIds.length >= prompt.minTargets && selectedIds.length <= prompt.maxTargets;

  return (
    <section
      role="region"
      aria-label="Effect Target Prompt"
      className="rounded-lg border-2 border-[#A78BFA] bg-[#1E1B4B]/55 p-4 space-y-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Sparkles className="h-4 w-4 text-[#C4B5FD] shrink-0" aria-hidden="true" />
          <h2 className="text-sm font-semibold text-[#F8FAFC]">{prompt.title}</h2>
        </div>
        <span className="font-mono text-xs tabular-nums text-[#C4B5FD]">
          {actingName} ({prompt.player}) ·{' '}
          {isSingleImmediate
            ? 'Select 1 Target'
            : prompt.minTargets === 0
              ? `Select up to ${prompt.maxTargets} (${selectedIds.length}/${prompt.maxTargets})`
              : `Select ${prompt.minTargets}–${prompt.maxTargets} (${selectedIds.length}/${prompt.maxTargets})`}
        </span>
      </div>

      <p className="text-xs text-[#CBD5E1]">{prompt.description}</p>

      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
        {prompt.candidates.map((cand) => {
          const isPicked = selectedIds.includes(cand.id);
          return (
            <button
              key={cand.id}
              type="button"
              onClick={() => toggleCandidate(cand.id)}
              className={`rounded-md border px-3 py-2 text-left transition-colors cursor-pointer space-y-0.5 ${
                isPicked
                  ? 'border-[#D97706] bg-[#D97706]/20 text-[#F8FAFC]'
                  : 'border-[#A78BFA]/50 bg-[#0F172A] hover:border-[#C4B5FD] hover:bg-[#1E293B]'
              }`}
            >
              <p className="truncate text-xs font-semibold text-[#F8FAFC]">{cand.label}</p>
              {cand.sublabel && (
                <p className="truncate font-mono text-[11px] text-[#94A3B8]">{cand.sublabel}</p>
              )}
            </button>
          );
        })}
      </div>

      {!isSingleImmediate && (
        <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
          {prompt.minTargets === 0 && (
            <button
              type="button"
              onClick={() => onResolveTargets(prompt.player, [])}
              className="rounded-md border border-[#334155] bg-[#0F172A] px-3 py-1.5 text-xs font-medium text-[#CBD5E1] hover:border-[#475569] cursor-pointer"
            >
              Skip / Select None
            </button>
          )}
          <button
            type="button"
            disabled={!canConfirmMulti}
            onClick={() => onResolveTargets(prompt.player, selectedIds)}
            className="rounded-md bg-[#D97706] px-4 py-1.5 text-xs font-semibold text-[#0F172A] hover:bg-[#F59E0B] disabled:opacity-40 cursor-pointer"
          >
            Confirm {selectedIds.length} Target{selectedIds.length === 1 ? '' : 's'}
          </button>
        </div>
      )}
    </section>
  );
}
