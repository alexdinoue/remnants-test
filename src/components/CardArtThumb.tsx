import { useState } from 'react';
import { X } from 'lucide-react';
import { getCardArtUrl } from '../data/cardArt';
import type { CardDefinition } from '../engine/types';

interface CardArtThumbProps {
  card: Pick<CardDefinition, 'id' | 'name' | 'isMpCard' | 'faceState' | 'faction'>;
  className?: string;
  expandable?: boolean;
  altOverride?: string;
}

export function CardArtThumb({
  card,
  className = 'w-11 h-16',
  expandable = false,
  altOverride,
}: CardArtThumbProps) {
  const [failed, setFailed] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const url = getCardArtUrl(card);

  if (!url || failed) return null;

  const alt = altOverride ?? (card.isMpCard ? `MP (${card.name})` : card.name);

  if (!expandable) {
    return (
      <img
        src={url}
        alt={alt}
        loading="lazy"
        onError={() => setFailed(true)}
        className={`shrink-0 rounded object-cover border border-[#334155]/80 bg-[#0F172A] ${className}`}
      />
    );
  }

  return (
    <>
      <button
        type="button"
        onClick={() => setExpanded(true)}
        title="Click to inspect full card art"
        aria-label={`Inspect full art for ${alt}`}
        className={`shrink-0 rounded overflow-hidden border border-[#475569]/80 hover:border-[#D97706] bg-[#0F172A] transition-colors cursor-zoom-in ${className}`}
      >
        <img
          src={url}
          alt={alt}
          loading="lazy"
          onError={() => setFailed(true)}
          className="h-full w-full object-cover"
        />
      </button>

      {expanded && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={`Card art: ${alt}`}
          onClick={() => setExpanded(false)}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4 backdrop-blur-xs cursor-zoom-out"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="relative max-w-sm w-full rounded-xl border border-[#475569] bg-[#0F172A] p-3 shadow-2xl space-y-2"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-sm font-semibold text-[#F8FAFC] truncate">{alt}</span>
              <button
                type="button"
                onClick={() => setExpanded(false)}
                aria-label="Close card art preview"
                className="rounded border border-[#334155] p-1 text-[#94A3B8] hover:text-[#F8FAFC] cursor-pointer"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
            <img
              src={url}
              alt={alt}
              className="w-full max-h-[75vh] rounded-lg object-contain bg-[#1E293B]"
            />
          </div>
        </div>
      )}
    </>
  );
}
