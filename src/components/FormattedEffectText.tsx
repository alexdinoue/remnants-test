import { Fragment } from 'react';
import type { CardLayout, FactionId } from '../engine/types';
import {
  getCardLoyaltyCrestUrl,
  tokenizeCardEffectParagraphs,
} from './cardVisualConfig';

export interface FormattedEffectTextProps {
  text: string | null | undefined;
  layout?: CardLayout;
  isKeywordsCard?: boolean;
  faction?: FactionId;
  /** When true, renders inline [L0]-[L4] loyalty crest SVGs next to the bold [L#] tag */
  showLoyaltyIcons?: boolean;
  /** When true, joins paragraphs inline with " · " for compact list/clamp previews */
  inline?: boolean;
  className?: string;
  paragraphClassName?: string;
  boldClassName?: string;
  emptyFallback?: string;
}

export function FormattedEffectText({
  text,
  layout = 'Text',
  isKeywordsCard = false,
  faction,
  showLoyaltyIcons = false,
  inline = false,
  className = '',
  paragraphClassName = '',
  boldClassName = 'font-bold text-[#F8FAFC]',
  emptyFallback,
}: FormattedEffectTextProps) {
  const paragraphs = tokenizeCardEffectParagraphs(text ?? '', layout, isKeywordsCard);
  if (paragraphs.length === 0) {
    if (!emptyFallback) return null;
    return <span className={className}>{emptyFallback}</span>;
  }

  const renderSpan = (
    span: { text: string; bold: boolean; loyaltyTag?: number },
    key: string
  ) => {
    if (showLoyaltyIcons && span.loyaltyTag !== undefined && faction && faction !== 'Zal') {
      const crestUrl = getCardLoyaltyCrestUrl(faction, span.loyaltyTag);
      if (crestUrl) {
        return (
          <span
            key={key}
            className={`inline-flex items-center gap-0.5 align-baseline ${boldClassName}`}
          >
            <img
              src={crestUrl}
              alt={`L${span.loyaltyTag}`}
              className="inline-block h-3.5 w-3.5 shrink-0 translate-y-[2px] object-contain"
            />
            <span>{`[L${span.loyaltyTag}]`}</span>
            {span.text.endsWith(' ') ? ' ' : ''}
          </span>
        );
      }
    }

    if (span.bold) {
      return (
        <strong key={key} className={boldClassName}>
          {span.text}
        </strong>
      );
    }

    return <Fragment key={key}>{span.text}</Fragment>;
  };

  if (inline) {
    return (
      <span className={className}>
        {paragraphs.map((spans, pIdx) => (
          <Fragment key={pIdx}>
            {pIdx > 0 && <span className="text-[#64748B]"> · </span>}
            {spans.map((sp, sIdx) => renderSpan(sp, `${pIdx}-${sIdx}`))}
          </Fragment>
        ))}
      </span>
    );
  }

  return (
    <div className={`space-y-1.5 ${className}`}>
      {paragraphs.map((spans, pIdx) => (
        <p key={pIdx} className={paragraphClassName}>
          {spans.map((sp, sIdx) => renderSpan(sp, `${pIdx}-${sIdx}`))}
        </p>
      ))}
    </div>
  );
}
