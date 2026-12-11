import { useEffect, useState } from 'react';
import { RefreshCw, X } from 'lucide-react';
import { getCardArtUrl } from '../data/cardArt';
import { FACTION_COLORS, isCardRepliable, isCardUnique } from '../engine/factions';
import type { CardDefinition } from '../engine/types';

interface DeckQuantityControls {
  count: number;
  maxCopies: number;
  canAdd: boolean;
  disabledReason?: string | null;
  onSetCount: (nextCount: number) => void;
}

interface CatalogCardTileProps {
  card: CardDefinition;
  linkedFace?: CardDefinition | null;
  defaultFlipped?: boolean;
  simpleListView?: boolean;
  deckControls?: DeckQuantityControls;
  badgeCount?: number;
}

export function CatalogCardTile({
  card,
  linkedFace = null,
  defaultFlipped = false,
  simpleListView = false,
  deckControls,
  badgeCount,
}: CatalogCardTileProps) {
  const [flipped, setFlipped] = useState<boolean>(defaultFlipped);
  const [imgFailed, setImgFailed] = useState<boolean>(false);
  const [lightboxOpen, setLightboxOpen] = useState<boolean>(false);

  useEffect(() => {
    setFlipped(defaultFlipped);
  }, [defaultFlipped, card.id]);

  const activeFace = flipped && linkedFace ? linkedFace : card;
  const artUrl = getCardArtUrl(activeFace);

  useEffect(() => {
    setImgFailed(false);
  }, [activeFace.id]);

  const factionColor = FACTION_COLORS[activeFace.faction] ?? '#64748B';
  const unique = isCardUnique(activeFace);
  const repliable = isCardRepliable(activeFace);
  const lrText =
    activeFace.layout === 'Rules' || activeFace.layout === 'Back'
      ? activeFace.layout
      : activeFace.faction === 'Zal'
        ? 'Zal'
        : `L${activeFace.loyaltyLevel ?? 0}`;

  const renderQtyBar = () => {
    if (!deckControls) return null;
    const { count, maxCopies, canAdd, disabledReason, onSetCount } = deckControls;
    return (
      <div className="space-y-1">
        <div className="grid grid-cols-5 gap-1 items-center pt-1">
          <button
            type="button"
            disabled={count === 0}
            onClick={() => onSetCount(0)}
            aria-label={`Remove all copies of ${card.name}`}
            className="rounded border border-[#DC2626]/50 bg-[#450A0A]/60 px-1.5 py-1 font-mono text-[11px] font-semibold text-[#FCA5A5] hover:bg-[#DC2626]/30 disabled:opacity-30 disabled:cursor-not-allowed cursor-pointer"
          >
            Del
          </button>
          <button
            type="button"
            disabled={count <= 0}
            onClick={() => onSetCount(Math.max(0, count - 1))}
            aria-label={`Remove 1 copy of ${card.name}`}
            className="rounded border border-[#334155] bg-[#0F172A] px-1.5 py-1 font-mono text-[11px] font-semibold text-[#CBD5E1] hover:border-[#64748B] hover:text-[#F8FAFC] disabled:opacity-30 disabled:cursor-not-allowed cursor-pointer"
          >
            -1
          </button>
          <span
            className={`text-center font-mono text-xs tabular-nums font-bold ${
              count > 0 ? 'text-[#FDE68A]' : 'text-[#94A3B8]'
            }`}
          >
            {count}
          </span>
          <button
            type="button"
            disabled={!canAdd || count >= maxCopies}
            title={!canAdd && disabledReason ? disabledReason : undefined}
            onClick={() => onSetCount(Math.min(maxCopies, count + 1))}
            aria-label={`Add 1 copy of ${card.name}`}
            className="rounded border border-[#D97706]/70 bg-[#D97706]/15 px-1.5 py-1 font-mono text-[11px] font-semibold text-[#FDE68A] hover:bg-[#D97706]/30 disabled:opacity-30 disabled:cursor-not-allowed cursor-pointer"
          >
            +1
          </button>
          <button
            type="button"
            disabled={!canAdd || count >= maxCopies}
            title={!canAdd && disabledReason ? disabledReason : `Add ${maxCopies} copies`}
            onClick={() => onSetCount(maxCopies)}
            aria-label={`Set ${card.name} to max (${maxCopies}) copies`}
            className="rounded border border-[#16A34A]/60 bg-[#14532D]/50 px-1.5 py-1 font-mono text-[11px] font-semibold text-[#86EFAC] hover:bg-[#16A34A]/30 disabled:opacity-30 disabled:cursor-not-allowed cursor-pointer"
          >
            Max
          </button>
        </div>
        {!canAdd && disabledReason && (
          <p className="text-[10px] font-medium text-[#FCA5A5] text-center truncate">
            {disabledReason}
          </p>
        )}
      </div>
    );
  };

  const renderLightboxModal = () => {
    if (!lightboxOpen) return null;
    return (
      <div
        role="dialog"
        aria-modal="true"
        aria-label={`Card preview: ${activeFace.name}`}
        onClick={() => setLightboxOpen(false)}
        className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4 backdrop-blur-xs cursor-zoom-out"
      >
        <div
          onClick={(e) => e.stopPropagation()}
          className="relative max-w-md w-full rounded-xl border border-[#475569] bg-[#0F172A] p-4 shadow-2xl space-y-3 cursor-default"
        >
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-1.5">
                <h3 className="text-base font-bold text-[#F8FAFC] truncate">{activeFace.name}</h3>
                <span className="font-mono text-xs text-[#94A3B8]">{activeFace.id}</span>
                {unique && (
                  <span className="rounded border border-[#F59E0B]/70 bg-[#F59E0B]/15 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-[#FDE68A]">
                    Unique
                  </span>
                )}
              </div>
              <p className="text-xs text-[#94A3B8]">
                <span style={{ color: factionColor }} className="font-semibold">
                  {activeFace.faction}
                </span>{' '}
                · {lrText}
                {activeFace.region && activeFace.region !== 'None' ? ` · ${activeFace.region}` : ''}{' '}
                · {activeFace.type}
                {activeFace.cost ? ` · Cost ${activeFace.cost}` : ''}
              </p>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              {linkedFace && (
                <button
                  type="button"
                  onClick={() => setFlipped((prev) => !prev)}
                  className="inline-flex items-center gap-1 rounded-md border border-[#0284C7]/60 bg-[#0C4A6E]/50 px-2.5 py-1 text-xs font-semibold text-[#BAE6FD] hover:bg-[#0C4A6E]/80 cursor-pointer"
                >
                  <RefreshCw className="h-3 w-3" aria-hidden="true" />
                  <span>Flip</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => setLightboxOpen(false)}
                aria-label="Close card preview"
                className="rounded-md border border-[#334155] bg-[#1E293B] px-2.5 py-1 text-xs font-semibold text-[#CBD5E1] hover:text-[#F8FAFC] cursor-pointer"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
          </div>

          {artUrl && !imgFailed ? (
            <img
              src={artUrl}
              alt={activeFace.name}
              onError={() => setImgFailed(true)}
              className="w-full max-h-[68vh] rounded-lg object-contain bg-[#1E293B]"
            />
          ) : (
            <div className="rounded-lg border border-[#334155] bg-[#1E293B] p-4 space-y-2.5 text-xs">
              <div className="flex flex-wrap gap-2 font-mono text-[#CBD5E1]">
                <span>ATK {activeFace.atk ?? '—'}</span>
                <span>·</span>
                <span>HP {activeFace.hp ?? '—'}</span>
                <span>·</span>
                <span>SPD {activeFace.spd ?? 0}</span>
                <span>·</span>
                <span>DUR {activeFace.dur ?? '—'}</span>
              </div>
              <p className="whitespace-pre-wrap leading-relaxed text-[#E2E8F0]">
                {activeFace.effects || 'Textless card'}
              </p>
            </div>
          )}

          {deckControls && <div className="pt-1">{renderQtyBar()}</div>}
        </div>
      </div>
    );
  };

  if (simpleListView) {
    return (
      <>
        <div
          className={`rounded-md border p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3 transition-colors ${
            (deckControls?.count ?? 0) > 0
              ? 'border-[#D97706]/60 bg-[#1E293B]/90'
              : 'border-[#334155] bg-[#0F172A]/90 hover:border-[#475569]'
          }`}
        >
          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              {linkedFace && (
                <button
                  type="button"
                  onClick={() => setFlipped((prev) => !prev)}
                  className="inline-flex items-center gap-1 rounded border border-[#0284C7]/60 bg-[#0C4A6E]/45 px-2 py-0.5 font-mono text-[10px] font-semibold text-[#BAE6FD] hover:bg-[#0C4A6E]/75 cursor-pointer"
                >
                  <RefreshCw className="h-2.5 w-2.5" aria-hidden="true" />
                  <span>Flip</span>
                </button>
              )}

              <button
                type="button"
                onClick={() => setLightboxOpen(true)}
                className="text-left text-sm font-semibold text-[#F8FAFC] hover:text-[#FDE68A] hover:underline cursor-pointer"
              >
                {activeFace.name}
              </button>

              <span className="font-mono text-[11px] text-[#64748B]">{activeFace.id}</span>
              <span className="text-xs font-medium" style={{ color: factionColor }}>
                {activeFace.faction}
              </span>
              <span className="rounded border border-[#334155] bg-[#1E293B] px-1.5 py-0.5 font-mono text-[10px] text-[#CBD5E1]">
                {lrText}
              </span>
              <span className="rounded border border-[#334155] bg-[#1E293B] px-1.5 py-0.5 font-mono text-[10px] text-[#E2E8F0]">
                {activeFace.region && activeFace.region !== 'None' ? `${activeFace.region} ` : ''}
                {activeFace.type}
              </span>
              {unique && (
                <span className="rounded border border-[#F59E0B]/70 bg-[#F59E0B]/15 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-[#FDE68A]">
                  Unique
                </span>
              )}
              {repliable && (
                <span className="rounded border border-[#A78BFA]/60 bg-[#2E1065]/50 px-1.5 py-0.5 font-mono text-[10px] text-[#DDD6FE]">
                  (Re)
                </span>
              )}
              {activeFace.cost && (
                <span className="font-mono text-xs font-bold text-[#D97706]">
                  Cost {activeFace.cost}
                </span>
              )}
              <span className="font-mono text-xs tabular-nums text-[#CBD5E1]">
                {activeFace.atk !== null || activeFace.hp !== null
                  ? `${activeFace.atk ?? '—'}/${activeFace.hp ?? '—'}`
                  : 'No ATK/HP'}
                {` · SPD ${activeFace.spd ?? 0}`}
                {activeFace.dur !== null ? ` · DUR ${activeFace.dur}` : ''}
              </span>
            </div>

            {activeFace.effects ? (
              <p className="text-xs leading-relaxed text-[#CBD5E1] whitespace-pre-line">
                {activeFace.effects}
              </p>
            ) : (
              <p className="text-xs italic text-[#64748B]">Textless card</p>
            )}
          </div>

          {deckControls && <div className="w-full sm:w-48 shrink-0">{renderQtyBar()}</div>}
        </div>
        {renderLightboxModal()}
      </>
    );
  }

  // Visual Card Grid Tile
  return (
    <>
      <div
        className={`relative rounded-lg border p-2.5 flex flex-col justify-between gap-2 transition-all ${
          (deckControls?.count ?? 0) > 0
            ? 'border-[#D97706] bg-[#1E293B] shadow-[0_0_14px_rgba(217,119,6,0.16)]'
            : 'border-[#334155] bg-[#1E293B]/75 hover:border-[#475569]'
        }`}
      >
        {badgeCount !== undefined && badgeCount > 0 && (
          <span
            aria-label={`${badgeCount} copies in deck`}
            className="absolute -top-2 -right-2 z-10 flex h-7 w-7 items-center justify-center rounded-full border-2 border-[#0F172A] bg-[#D97706] font-mono text-xs font-extrabold text-[#0F172A] shadow-md"
          >
            {badgeCount}×
          </span>
        )}

        <div className="space-y-1.5">
          {linkedFace && (
            <button
              type="button"
              onClick={() => setFlipped((prev) => !prev)}
              className="w-full inline-flex items-center justify-center gap-1.5 rounded-md border border-[#0284C7]/60 bg-[#0C4A6E]/50 px-2.5 py-1 text-xs font-semibold text-[#BAE6FD] hover:bg-[#0C4A6E]/80 transition-colors cursor-pointer"
            >
              <RefreshCw className="h-3 w-3" aria-hidden="true" />
              <span>
                Flip ({activeFace.region === 'Future' ? 'Showing Future' : 'Showing Past'})
              </span>
            </button>
          )}

          {artUrl && !imgFailed ? (
            <button
              type="button"
              onClick={() => setLightboxOpen(true)}
              title={`Click to zoom ${activeFace.name} (${activeFace.id})`}
              className="group relative block w-full overflow-hidden rounded-md border border-[#334155] bg-[#0F172A] cursor-zoom-in focus:outline-none focus:ring-2 focus:ring-[#D97706]"
            >
              <img
                src={artUrl}
                alt={activeFace.name}
                loading="lazy"
                onError={() => setImgFailed(true)}
                className="w-full aspect-[5/7] object-contain transition-transform duration-150 group-hover:scale-[1.015]"
              />
            </button>
          ) : (
            <button
              type="button"
              onClick={() => setLightboxOpen(true)}
              style={{ borderTopWidth: '3px', borderTopColor: factionColor }}
              className="w-full aspect-[5/7] rounded-md border border-[#475569] bg-[#0F172A] p-3 text-left flex flex-col justify-between gap-2 cursor-zoom-in hover:border-[#D97706]"
            >
              <div className="space-y-1">
                <div className="flex items-start justify-between gap-1.5">
                  <span className="text-xs font-bold text-[#F8FAFC] leading-tight">
                    {activeFace.name}
                  </span>
                  {activeFace.cost && (
                    <span className="rounded bg-[#D97706]/20 border border-[#D97706]/50 px-1.5 py-0.5 font-mono text-[10px] font-bold text-[#FDE68A] shrink-0">
                      {activeFace.cost}
                    </span>
                  )}
                </div>
                <p className="font-mono text-[10px] text-[#94A3B8]">
                  <span style={{ color: factionColor }}>{activeFace.faction}</span> · {lrText} ·{' '}
                  {activeFace.region && activeFace.region !== 'None'
                    ? `${activeFace.region} `
                    : ''}
                  {activeFace.type}
                  {unique ? ' · Unique' : ''}
                </p>
              </div>

              <p className="text-[11px] leading-snug text-[#CBD5E1] line-clamp-6 whitespace-pre-line">
                {activeFace.effects || 'Textless card'}
              </p>

              <div className="flex flex-wrap items-center justify-between gap-1 border-t border-[#334155] pt-1.5 font-mono text-[10px] tabular-nums text-[#E2E8F0]">
                <span>
                  ATK {activeFace.atk ?? '—'} / HP {activeFace.hp ?? '—'}
                </span>
                <span>
                  S{activeFace.spd ?? 0}
                  {activeFace.dur !== null ? ` · D${activeFace.dur}` : ''}
                </span>
              </div>
            </button>
          )}

          {/* Always-visible metadata caption underneath card art */}
          <div className="flex items-center justify-between gap-1.5 px-0.5 text-[11px]">
            <span className="truncate font-medium text-[#E2E8F0]" title={activeFace.name}>
              {activeFace.name}
            </span>
            <span className="shrink-0 font-mono text-[10px] text-[#94A3B8]">
              {lrText} · {activeFace.type}
              {unique ? ' ★' : ''}
            </span>
          </div>
        </div>

        {renderQtyBar()}
      </div>
      {renderLightboxModal()}
    </>
  );
}
