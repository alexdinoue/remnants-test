import { useState } from 'react';
import { Check, ChevronDown, ChevronRight, Lock, Sparkles, Zap } from 'lucide-react';
import { FACTION_COLORS } from '../engine/factions';
import {
  getPlayerFactionEffects,
  type FactionEffectEntry,
} from '../engine/factionEffects';
import type { FactionRuleActionId, MatchState, PlayerId } from '../engine/types';
import { FormattedEffectText } from './FormattedEffectText';

interface FactionEffectsPanelProps {
  match: MatchState;
  playerId: PlayerId;
  defaultExpanded?: boolean;
  readOnly?: boolean;
  headingLabel?: string;
  onActivateFactionRule?: (playerId: PlayerId, ruleId: FactionRuleActionId) => void;
}

export function FactionEffectsPanel({
  match,
  playerId,
  defaultExpanded = true,
  readOnly = false,
  headingLabel,
  onActivateFactionRule,
}: FactionEffectsPanelProps) {
  const [expanded, setExpanded] = useState(defaultExpanded);
  const [showLocked, setShowLocked] = useState(false);
  const [showDetails, setShowDetails] = useState(false);

  const allEntries = getPlayerFactionEffects(match, playerId);
  if (allEntries.length === 0) return null;

  const unlockedEntries = allEntries.filter((e) => e.status !== 'LOCKED');
  const lockedEntries = allEntries.filter((e) => e.status === 'LOCKED');
  const visibleEntries = showLocked ? allEntries : unlockedEntries;

  const readyCount = unlockedEntries.filter((e) => e.status === 'READY').length;
  const activeCount = unlockedEntries.filter((e) => e.status === 'ACTIVE').length;
  const usedCount = unlockedEntries.filter((e) => e.status === 'USED').length;
  const inactiveCount = unlockedEntries.filter((e) => e.status === 'INACTIVE').length;

  const player = match.players[playerId];

  const renderEntryCard = (entry: FactionEffectEntry) => {
    const factionColor = FACTION_COLORS[entry.faction] ?? '#64748B';
    const isReady = entry.status === 'READY';
    const isActive = entry.status === 'ACTIVE';
    const isUsed = entry.status === 'USED';
    const isLocked = entry.status === 'LOCKED';

    const containerTone = isReady
      ? 'border-[#D97706] bg-[#D97706]/14 shadow-[0_0_10px_rgba(217,119,6,0.22)]'
      : isActive
        ? 'border-[#16A34A]/50 bg-[#0F172A]/90'
        : isUsed
          ? 'border-[#334155]/65 bg-[#0F172A]/45 opacity-70'
          : isLocked
            ? 'border-[#334155]/40 bg-[#0F172A]/30 opacity-55'
            : 'border-[#334155]/75 bg-[#0F172A]/65';

    const statusTone = isReady
      ? 'text-[#FDE68A] font-semibold'
      : isActive
        ? 'text-[#4ADE80] font-medium'
        : isUsed
          ? 'text-[#94A3B8]'
          : isLocked
            ? 'text-[#64748B]'
            : 'text-[#94A3B8]';

    return (
      <div
        key={entry.id}
        title={`${entry.faction} · ${entry.timing} — ${entry.description}`}
        className={`rounded-md border px-2 py-1.5 flex flex-col justify-between gap-1 transition-colors ${containerTone}`}
      >
        <div className="space-y-0.5 min-w-0">
          <div className="flex items-center justify-between gap-1.5 text-[10px]">
            <span className="inline-flex items-center gap-1 min-w-0">
              <span
                aria-hidden="true"
                className="inline-block h-1.5 w-1.5 rounded-xs shrink-0"
                style={{ backgroundColor: factionColor }}
              />
              <span className="font-mono font-semibold text-[#CBD5E1] truncate">
                {entry.timing}
              </span>
            </span>
            <span className={`inline-flex items-center gap-0.5 font-mono shrink-0 ${statusTone}`}>
              {isReady && <Zap className="h-2.5 w-2.5 shrink-0" aria-hidden="true" />}
              {isUsed && <Check className="h-2.5 w-2.5 shrink-0" aria-hidden="true" />}
              {isLocked && <Lock className="h-2.5 w-2.5 shrink-0" aria-hidden="true" />}
              <span className="truncate max-w-[100px]">{entry.statusLabel}</span>
            </span>
          </div>

          <p
            className={`text-[11px] font-medium leading-tight truncate ${
              isUsed ? 'text-[#94A3B8] line-through decoration-[#64748B]' : isLocked ? 'text-[#64748B]' : 'text-[#F8FAFC]'
            }`}
          >
            {entry.title}
          </p>

          {showDetails && (
            <FormattedEffectText
              text={entry.description}
              faction={entry.faction}
              className="text-[10px] leading-snug text-[#94A3B8]"
            />
          )}
        </div>

        {((!readOnly && entry.actionRuleId && onActivateFactionRule) || entry.usageText) && (
          <div className="flex items-center justify-between gap-1.5 pt-0.5">
            <span className="font-mono text-[10px] text-[#64748B] truncate">
              {entry.usageText ?? ''}
            </span>
            {!readOnly && entry.actionRuleId && onActivateFactionRule && (
              <button
                type="button"
                disabled={!isReady}
                aria-label={`${player.name}: Activate ${entry.faction} ${entry.title}`}
                onClick={() => onActivateFactionRule(playerId, entry.actionRuleId!)}
                className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-semibold transition-colors whitespace-nowrap shrink-0 ${
                  isReady
                    ? 'bg-[#D97706] text-[#0F172A] hover:bg-[#F59E0B] cursor-pointer'
                    : 'border border-[#334155] bg-[#1E293B] text-[#64748B] cursor-not-allowed'
                }`}
              >
                <Zap className="h-2.5 w-2.5 shrink-0" aria-hidden="true" />
                <span>{entry.actionLabel ?? 'Activate'}</span>
              </button>
            )}
          </div>
        )}
      </div>
    );
  };

  return (
    <div
      aria-label={`${player.name} Faction Effects`}
      className="rounded-md border border-[#334155] bg-[#0F172A]/55 px-2.5 py-2 space-y-1.5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <button
          type="button"
          onClick={() => setExpanded((prev) => !prev)}
          aria-expanded={expanded}
          className="inline-flex items-center gap-1.5 text-left font-medium text-[#E2E8F0] hover:text-[#F8FAFC] cursor-pointer"
        >
          {expanded ? (
            <ChevronDown className="h-3.5 w-3.5 text-[#94A3B8] shrink-0" aria-hidden="true" />
          ) : (
            <ChevronRight className="h-3.5 w-3.5 text-[#94A3B8] shrink-0" aria-hidden="true" />
          )}
          <Sparkles
            className={`h-3.5 w-3.5 shrink-0 ${readOnly ? 'text-[#38BDF8]' : 'text-[#D97706]'}`}
            aria-hidden="true"
          />
          <span>{headingLabel ?? 'Faction Effects'}</span>
          <span aria-hidden="true" className="text-[#475569]">·</span>
          <span className="font-mono text-[11px] tabular-nums text-[#94A3B8]">
            {readyCount > 0 && (
              <>
                <span className="text-[#FDE68A] font-semibold">{readyCount} Ready</span>
                <span aria-hidden="true"> · </span>
              </>
            )}
            <span className="text-[#4ADE80]">{activeCount} Active</span>
            {usedCount > 0 && (
              <>
                <span aria-hidden="true"> · </span>
                <span>{usedCount} Used</span>
              </>
            )}
            {inactiveCount > 0 && (
              <>
                <span aria-hidden="true"> · </span>
                <span>{inactiveCount} Inactive</span>
              </>
            )}
          </span>
        </button>

        {expanded && (
          <div className="flex items-center gap-3 text-[11px]">
            <button
              type="button"
              onClick={() => setShowDetails((prev) => !prev)}
              className="font-medium text-[#94A3B8] hover:text-[#F8FAFC] cursor-pointer whitespace-nowrap"
            >
              {showDetails ? 'Compact View' : 'Show Rules Text'}
            </button>
            {lockedEntries.length > 0 && (
              <button
                type="button"
                onClick={() => setShowLocked((prev) => !prev)}
                className="font-medium text-[#94A3B8] hover:text-[#F8FAFC] cursor-pointer whitespace-nowrap"
              >
                {showLocked
                  ? `Hide Locked (${lockedEntries.length})`
                  : `Show Locked (${lockedEntries.length})`}
              </button>
            )}
          </div>
        )}
      </div>

      {expanded && (
        <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-3 xl:grid-cols-4">
          {visibleEntries.map(renderEntryCard)}
        </div>
      )}
    </div>
  );
}
