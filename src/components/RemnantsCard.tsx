import { useId, useRef, type PointerEvent as ReactPointerEvent } from 'react';
import type { CardDefinition } from '../engine/types';
import {
  computeClassicCardGeometry,
  getCardLoyaltyCrestUrl,
  isKeywordsReferenceCard,
  resolveCardArtTransform,
  tokenizeCardEffectParagraphs,
  useCardVisualConfig,
  type CardArtTransform,
  type CardDesignTheme,
} from './cardVisualConfig';

const CONDENSED_FONT =
  '"Roboto Condensed", "Arial Narrow", "Segoe UI", Inter, system-ui, -apple-system, sans-serif';

export interface LiveCardStatOverrides {
  atk?: number | null;
  hp?: number | null;
  spd?: number | null;
  dur?: number | null;
  atkColor?: string;
  hpColor?: string;
  spdColor?: string;
  durColor?: string;
  costLabel?: string;
  costColor?: string;
}

export interface RemnantsCardProps {
  card: CardDefinition;
  themeOverride?: CardDesignTheme;
  artOverridesMap?: Record<string, Partial<CardArtTransform>>;
  liveStats?: LiveCardStatOverrides;
  interactiveArtPan?: boolean;
  onArtPanDelta?: (deltaX: number, deltaY: number) => void;
  className?: string;
}

export function RemnantsCard({
  card,
  themeOverride,
  artOverridesMap,
  liveStats,
  interactiveArtPan = false,
  onArtPanDelta,
  className = '',
}: RemnantsCardProps) {
  const rawUid = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const innerClipId = `rc-inner-${rawUid}`;
  const trimClipId = `rc-trim-${rawUid}`;

  const { theme: storeTheme, artOverrides: storeOverrides } = useCardVisualConfig();
  const theme = themeOverride ?? storeTheme;
  const overrides = artOverridesMap ?? storeOverrides;

  const { artUrl, transform } = resolveCardArtTransform(card, overrides);
  const geom = computeClassicCardGeometry(card, theme, transform);
  const crestUrl = geom.showCrest ? getCardLoyaltyCrestUrl(card.faction, card.loyaltyLevel) : null;

  const paragraphs = geom.textBox
    ? tokenizeCardEffectParagraphs(card.effects, card.layout, isKeywordsReferenceCard(card))
    : [];

  const svgRef = useRef<SVGSVGElement | null>(null);
  const dragStateRef = useRef<{ active: boolean; lastX: number; lastY: number }>({
    active: false,
    lastX: 0,
    lastY: 0,
  });

  const handlePointerDown = (e: ReactPointerEvent<SVGSVGElement>) => {
    if (!interactiveArtPan || !onArtPanDelta) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    dragStateRef.current = { active: true, lastX: e.clientX, lastY: e.clientY };
  };

  const handlePointerMove = (e: ReactPointerEvent<SVGSVGElement>) => {
    if (!interactiveArtPan || !onArtPanDelta || !dragStateRef.current.active) return;
    const svgEl = svgRef.current;
    if (!svgEl) return;
    const rect = svgEl.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;

    const dxPx = e.clientX - dragStateRef.current.lastX;
    const dyPx = e.clientY - dragStateRef.current.lastY;
    dragStateRef.current.lastX = e.clientX;
    dragStateRef.current.lastY = e.clientY;

    const scaleX = 500 / rect.width;
    const scaleY = 700 / rect.height;
    onArtPanDelta(dxPx * scaleX, dyPx * scaleY);
  };

  const handlePointerUp = (e: ReactPointerEvent<SVGSVGElement>) => {
    if (!dragStateRef.current.active) return;
    dragStateRef.current.active = false;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // Ignore if pointer capture was already released
    }
  };

  const effAtk = liveStats && 'atk' in liveStats ? (liveStats.atk ?? null) : card.atk;
  const effHp = liveStats && 'hp' in liveStats ? (liveStats.hp ?? null) : card.hp;
  const effSpd = liveStats && 'spd' in liveStats ? (liveStats.spd ?? null) : card.spd;
  const effDur = liveStats && 'dur' in liveStats ? (liveStats.dur ?? null) : card.dur;

  const baseZoom = transform.trimBakedMargin ? 1.075 : 1;
  const totalScale = Number((transform.zoom * baseZoom).toFixed(4));

  const renderStatSlot = (
    label: string,
    val: number | null,
    x: number,
    labelY: number,
    valY: number,
    valueFill = '#FFFFFF'
  ) => {
    const hasVal = val !== null && val !== undefined;
    if (!hasVal && !theme.showEmptyStatLabels) return null;

    return (
      <g key={label}>
        {theme.statBackingPills && (
          <rect
            x={x - 24}
            y={labelY - 17}
            width={48}
            height={hasVal ? 58 : 24}
            rx={9}
            fill="rgba(15, 23, 42, 0.72)"
          />
        )}
        <text
          x={x}
          y={labelY}
          textAnchor="middle"
          fontSize={geom.statLabelSize}
          fontWeight={800}
          fill="#FFFFFF"
          stroke="#000000"
          strokeWidth={4.5}
          strokeLinejoin="round"
          style={{ paintOrder: 'stroke fill' }}
        >
          {label}
        </text>
        {hasVal && (
          <text
            x={x}
            y={valY}
            textAnchor="middle"
            fontSize={geom.statValueSize}
            fontWeight={800}
            fill={valueFill}
            stroke="#000000"
            strokeWidth={6}
            strokeLinejoin="round"
            style={{ paintOrder: 'stroke fill' }}
          >
            {val}
          </text>
        )}
      </g>
    );
  };

  return (
    <svg
      ref={svgRef}
      viewBox="0 0 500 700"
      role="img"
      aria-label={`${card.name} (${card.id})`}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerUp}
      className={`w-full h-auto block select-none ${
        interactiveArtPan ? 'cursor-grab active:cursor-grabbing touch-none' : ''
      } ${className}`}
      style={{ fontFamily: CONDENSED_FONT }}
    >
      <defs>
        <clipPath id={innerClipId}>
          <rect
            x={geom.innerX}
            y={geom.innerY}
            width={geom.innerW}
            height={geom.innerH}
            rx={geom.innerRadius}
          />
        </clipPath>
        <clipPath id={trimClipId}>
          <rect x={-222} y={-320} width={444} height={640} rx={20} />
        </clipPath>
      </defs>

      {/* 1. Outer rounded card cardstock & subtle faction edge stroke */}
      <rect
        x={1.5}
        y={1.5}
        width={497}
        height={697}
        rx={geom.outerRadius}
        fill="#FFFFFF"
        stroke={geom.frameStroke}
        strokeWidth={3}
      />

      {/* 2. Inner colored card canvas + clipped background artwork */}
      <g clipPath={`url(#${innerClipId})`}>
        <rect
          x={geom.innerX}
          y={geom.innerY}
          width={geom.innerW}
          height={geom.innerH}
          fill={geom.factionFill}
        />

        {artUrl && (
          <g
            transform={`translate(${250 + transform.panX} ${350 + transform.panY}) scale(${totalScale})`}
          >
            <g clipPath={transform.trimBakedMargin ? `url(#${trimClipId})` : undefined}>
              <image
                href={artUrl}
                x={-250}
                y={-350}
                width={500}
                height={700}
                preserveAspectRatio="xMidYMid slice"
              />
              {transform.maskLegacyBakedStats && (
                <rect x={-210} y={-126} width={46} height={142} fill={geom.factionFill} />
              )}
            </g>
          </g>
        )}
      </g>

      {/* 3. Top-left Loyalty Crest SVG */}
      {geom.showCrest && crestUrl && (
        <image
          href={crestUrl}
          x={geom.crestX}
          y={geom.crestY}
          width={geom.crestSize}
          height={geom.crestSize}
          preserveAspectRatio="xMidYMid meet"
        />
      )}

      {/* 4. Stroked 1- or 2-line Condensed Card Header */}
      {geom.headerLines.map((line, idx) => (
        <text
          key={idx}
          x={geom.headerX}
          y={geom.headerFirstLineY + idx * geom.headerLineStep}
          textAnchor="middle"
          fontSize={geom.headerFontSize}
          fontWeight={800}
          fill="#FFFFFF"
          stroke="#000000"
          strokeWidth={theme.titleStrokeWidth}
          strokeLinejoin="round"
          style={{ paintOrder: 'stroke fill', fontStretch: 'condensed' }}
        >
          {line}
        </text>
      ))}

      {/* Token Subtitle below central emblem (Drone / Husk / Crowd Member) */}
      {geom.tokenSubTitle && (
        <text
          x={geom.tokenSubTitle.x}
          y={geom.tokenSubTitle.y}
          textAnchor="middle"
          fontSize={geom.tokenSubTitle.fontSize}
          fontWeight={800}
          fill="#FFFFFF"
          stroke="#000000"
          strokeWidth={theme.titleStrokeWidth}
          strokeLinejoin="round"
          style={{ paintOrder: 'stroke fill', fontStretch: 'condensed' }}
        >
          {geom.tokenSubTitle.text}
        </text>
      )}

      {/* 5. Left & Right Stat Rails */}
      {geom.showStats && (
        <g>
          {renderStatSlot(
            'ATK',
            effAtk,
            geom.leftRailX,
            geom.topStatLabelY,
            geom.topStatValueY,
            liveStats?.atkColor ?? '#FFFFFF'
          )}
          {renderStatSlot(
            'HP',
            effHp,
            geom.leftRailX,
            geom.bottomStatLabelY,
            geom.bottomStatValueY,
            liveStats?.hpColor ?? '#FFFFFF'
          )}
          {renderStatSlot(
            'SPD',
            effSpd,
            geom.rightRailX,
            geom.topStatLabelY,
            geom.topStatValueY,
            liveStats?.spdColor ?? '#FFFFFF'
          )}
          {renderStatSlot(
            'DUR',
            effDur,
            geom.rightRailX,
            geom.bottomStatLabelY,
            geom.bottomStatValueY,
            liveStats?.durColor ?? '#FFFFFF'
          )}
        </g>
      )}

      {/* 6. White Black-Bordered Effects / Rules Box */}
      {geom.textBox && (
        <g>
          <rect
            x={geom.textBox.x}
            y={geom.textBox.y}
            width={geom.textBox.w}
            height={geom.textBox.h}
            rx={theme.boxCornerRadius}
            fill={`rgba(255, 255, 255, ${theme.boxOpacity})`}
            stroke="#000000"
            strokeWidth={theme.boxBorderWidth}
          />
          <foreignObject
            x={geom.textBox.x}
            y={geom.textBox.y}
            width={geom.textBox.w}
            height={geom.footerBox?.mergedIntoTextBox ? geom.textBox.h - 42 : geom.textBox.h}
          >
            <div
              style={{
                width: '100%',
                height: '100%',
                boxSizing: 'border-box',
                padding:
                  card.layout === 'Rules'
                    ? '12px 15px'
                    : geom.footerBox?.mergedIntoTextBox
                      ? '8px 14px 2px 14px'
                      : '10px 15px',
                display: 'flex',
                flexDirection: 'column',
                justifyContent: card.layout === 'Rules' ? 'flex-start' : 'center',
                gap: card.layout === 'Rules' ? '5px' : '6px',
                overflow: 'hidden',
                color: '#000000',
                fontFamily: CONDENSED_FONT,
                fontStretch: 'condensed',
                fontSize: `${geom.textBox.fontSize}px`,
                lineHeight: geom.textBox.lineHeight,
                fontWeight: 500,
                textAlign: geom.footerBox?.mergedIntoTextBox ? 'center' : 'left',
              }}
            >
              {paragraphs.map((spans, pIdx) => (
                <p
                  key={pIdx}
                  style={{
                    margin: 0,
                    padding: 0,
                    wordBreak: 'break-word',
                  }}
                >
                  {spans.map((span, sIdx) => {
                    if (
                      theme.inlineLoyaltyIconsOnRules &&
                      card.layout === 'Rules' &&
                      span.loyaltyTag !== undefined &&
                      card.faction !== 'Zal'
                    ) {
                      const iconSrc = getCardLoyaltyCrestUrl(card.faction, span.loyaltyTag);
                      if (iconSrc) {
                        return (
                          <img
                            key={sIdx}
                            src={iconSrc}
                            alt={`L${span.loyaltyTag}`}
                            style={{
                              display: 'inline-block',
                              width: '1.24em',
                              height: '1.24em',
                              verticalAlign: '-0.24em',
                              marginRight: '3px',
                            }}
                          />
                        );
                      }
                    }

                    return (
                      <span
                        key={sIdx}
                        style={{
                          fontWeight: span.bold ? 750 : 500,
                          marginRight: span.isKeywordHeader ? '16px' : undefined,
                        }}
                      >
                        {span.text}
                      </span>
                    );
                  })}
                </p>
              ))}
            </div>
          </foreignObject>
        </g>
      )}

      {/* 7. White Black-Bordered Footer Region: Type & Cost Bar */}
      {geom.footerBox && (
        <g>
          {!geom.footerBox.mergedIntoTextBox && (
            <rect
              x={geom.footerBox.x}
              y={geom.footerBox.y}
              width={geom.footerBox.w}
              height={geom.footerBox.h}
              rx={theme.boxCornerRadius}
              fill={`rgba(255, 255, 255, ${theme.boxOpacity})`}
              stroke="#000000"
              strokeWidth={theme.boxBorderWidth}
            />
          )}
          <text
            x={geom.footerBox.x + 18}
            y={geom.footerBox.y + geom.footerBox.h / 2 + 1}
            dominantBaseline="central"
            textAnchor="start"
            fontSize={21}
            fontWeight={800}
            fill="#000000"
          >
            {geom.footerBox.leftLabel}
          </text>
          <text
            x={geom.footerBox.x + geom.footerBox.w - 18}
            y={geom.footerBox.y + geom.footerBox.h / 2 + 1}
            dominantBaseline="central"
            textAnchor="end"
            fontSize={21}
            fontWeight={800}
            fill={liveStats?.costColor ?? '#000000'}
          >
            {liveStats?.costLabel ?? geom.footerBox.rightLabel}
          </text>
        </g>
      )}
    </svg>
  );
}
