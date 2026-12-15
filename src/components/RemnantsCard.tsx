import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from 'react';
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
  const { theme: storeTheme, artOverrides: storeOverrides } = useCardVisualConfig();
  const theme = themeOverride ?? storeTheme;
  const overrides = artOverridesMap ?? storeOverrides;

  const { artUrl, transform } = resolveCardArtTransform(card, overrides);
  const geom = computeClassicCardGeometry(card, theme, transform);
  const crestUrl = geom.showCrest ? getCardLoyaltyCrestUrl(card.faction, card.loyaltyLevel) : null;

  const isKeywordsCard = isKeywordsReferenceCard(card);
  const paragraphs = geom.textBox
    ? tokenizeCardEffectParagraphs(card.effects, card.layout, isKeywordsCard)
    : [];

  const targetFontSize = geom.textBox?.fontSize ?? 16;
  const [fittedFontSize, setFittedFontSize] = useState<number>(targetFontSize);
  const textBoxDivRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setFittedFontSize(targetFontSize);
  }, [targetFontSize, card.id, card.effects, card.layout]);

  // Real-DOM safety guard: if actual rendered text exceeds box height (e.g. before webfont finishes loading),
  // step down 0.5px so no paragraph ever clips at the bottom.
  useLayoutEffect(() => {
    const el = textBoxDivRef.current;
    if (!el || !geom.textBox) return;
    if (el.scrollHeight > el.clientHeight + 2 && fittedFontSize > 10) {
      setFittedFontSize((prev) => Math.max(10, Number((prev - 0.5).toFixed(2))));
    }
  }, [fittedFontSize, geom.textBox, card.effects, card.layout]);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const dragStateRef = useRef<{ active: boolean; lastX: number; lastY: number }>({
    active: false,
    lastX: 0,
    lastY: 0,
  });

  const handlePointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!interactiveArtPan || !onArtPanDelta) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    dragStateRef.current = { active: true, lastX: e.clientX, lastY: e.clientY };
  };

  const handlePointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!interactiveArtPan || !onArtPanDelta || !dragStateRef.current.active) return;
    const el = containerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;

    const dxPx = e.clientX - dragStateRef.current.lastX;
    const dyPx = e.clientY - dragStateRef.current.lastY;
    dragStateRef.current.lastX = e.clientX;
    dragStateRef.current.lastY = e.clientY;

    const scaleX = 500 / rect.width;
    const scaleY = 700 / rect.height;
    onArtPanDelta(dxPx * scaleX, dyPx * scaleY);
  };

  const handlePointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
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

  const renderStatSlot = (
    label: string,
    val: number | null,
    x: number,
    labelY: number,
    valY: number,
    valueFill = '#FFFFFF',
    labelFill = '#FFFFFF'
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
          fill={labelFill}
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

  // Percentage geometry for GPU-antialiased HTML/CSS cardstock & inner art layer
  const outerRxPct = `${((geom.outerRadius / 500) * 100).toFixed(3)}% / ${(
    (geom.outerRadius / 700) *
    100
  ).toFixed(3)}%`;
  const innerLeftPct = `${((geom.innerX / 500) * 100).toFixed(3)}%`;
  const innerTopPct = `${((geom.innerY / 700) * 100).toFixed(3)}%`;
  const innerWidthPct = `${((geom.innerW / 500) * 100).toFixed(3)}%`;
  const innerHeightPct = `${((geom.innerH / 700) * 100).toFixed(3)}%`;
  const innerRxPct = `${((geom.innerRadius / geom.innerW) * 100).toFixed(3)}% / ${(
    (geom.innerRadius / geom.innerH) *
    100
  ).toFixed(3)}%`;

  // Canonical 825x1125 (1650x2250 / 2) PNGs have a 37.5px (4.545% W, 3.333% H) white print bleed around a 750x1050 (5:7) card face.
  // Scaling by 500/geom.innerW * 1.10 horizontally and 700/geom.innerH * 1.0714 vertically maps the 5:7 inner artwork cleanly with zero SVG clipPath aliasing.
  const artBaseW = transform.trimBakedMargin ? (500 / geom.innerW) * 1.102 : 500 / geom.innerW;
  const artBaseH = transform.trimBakedMargin ? (700 / geom.innerH) * 1.074 : 700 / geom.innerH;
  const panXPct = (transform.panX / geom.innerW) * 100;
  const panYPct = (transform.panY / geom.innerH) * 100;
  const needsInsetClip =
    transform.trimBakedMargin &&
    (transform.zoom < 0.99 || Math.abs(transform.panX) > 3 || Math.abs(transform.panY) > 3);

  return (
    <div
      ref={containerRef}
      role="img"
      aria-label={`${card.name} (${card.id})`}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerUp}
      style={{
        borderRadius: outerRxPct,
        boxShadow: `inset 0 0 0 2px ${geom.frameStroke}`,
        fontFamily: CONDENSED_FONT,
      }}
      className={`relative w-full aspect-[5/7] overflow-hidden bg-white select-none [transform:translateZ(0)] ${
        interactiveArtPan ? 'cursor-grab active:cursor-grabbing touch-none' : ''
      } ${className}`}
    >
      {/* LAYER 1: GPU-Antialiased Inner Colored Card Canvas & Native Mipmapped <img> */}
      <div
        aria-hidden="true"
        style={{
          left: innerLeftPct,
          top: innerTopPct,
          width: innerWidthPct,
          height: innerHeightPct,
          borderRadius: innerRxPct,
          backgroundColor: geom.factionFill,
        }}
        className="pointer-events-none absolute overflow-hidden [transform:translateZ(0)]"
      >
        {artUrl && (
          <img
            src={artUrl}
            alt=""
            decoding="async"
            draggable={false}
            style={{
              position: 'absolute',
              left: '50%',
              top: '50%',
              width: `${(artBaseW * 100).toFixed(3)}%`,
              height: `${(artBaseH * 100).toFixed(3)}%`,
              maxWidth: 'none',
              transform: `translate(calc(-50% + ${panXPct.toFixed(2)}%), calc(-50% + ${panYPct.toFixed(2)}%)) scale(${transform.zoom})`,
              transformOrigin: 'center center',
              clipPath: needsInsetClip ? 'inset(3.55% 4.75% round 3.8%)' : undefined,
            }}
            className="block object-cover select-none"
          />
        )}
      </div>

      {/* LAYER 2: Razor-Sharp Vector Crest, Stroked Titles/Stats, & Bordered White Text Boxes */}
      <svg
        viewBox="0 0 500 700"
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 h-full w-full block"
        style={{ fontFamily: CONDENSED_FONT }}
      >
        {/* Top-left Loyalty Crest SVG */}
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

        {/* Stroked 1- or 2-line Condensed Card Header */}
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
            style={{ paintOrder: 'stroke fill' }}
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
            style={{ paintOrder: 'stroke fill' }}
          >
            {geom.tokenSubTitle.text}
          </text>
        )}

        {/* Left & Right Stat Rails */}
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
              liveStats?.spdColor && liveStats.spdColor !== '#FFFFFF'
                ? liveStats.spdColor
                : '#FBBF24',
              '#FDE68A'
            )}
            {renderStatSlot(
              'DUR',
              effDur,
              geom.rightRailX,
              geom.bottomStatLabelY,
              geom.bottomStatValueY,
              liveStats?.durColor && liveStats.durColor !== '#FFFFFF'
                ? liveStats.durColor
                : '#38BDF8',
              '#7DD3FC'
            )}
          </g>
        )}

        {/* White Black-Bordered Effects / Rules Box */}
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
                ref={textBoxDivRef}
                style={{
                  width: '100%',
                  height: '100%',
                  boxSizing: 'border-box',
                  padding:
                    card.layout === 'Rules'
                      ? '11px 14px'
                      : geom.footerBox?.mergedIntoTextBox
                        ? '8px 14px 2px 14px'
                        : '9px 14px',
                  display: 'flex',
                  flexDirection: 'column',
                  justifyContent:
                    card.layout === 'Rules' ? 'space-between' : 'center',
                  gap: card.layout === 'Rules' ? '4px' : '5px',
                  overflow: 'hidden',
                  color: '#000000',
                  fontFamily: CONDENSED_FONT,
                  fontSize: `${fittedFontSize}px`,
                  lineHeight: geom.textBox.lineHeight,
                  fontWeight: 400,
                  textAlign: geom.footerBox?.mergedIntoTextBox ? 'center' : 'left',
                }}
              >
                  {paragraphs.map((spans, pIdx) => (
                  <p
                    key={pIdx}
                    style={{
                      margin: 0,
                      padding: isKeywordsCard ? '1px 0 3px 8px' : 0,
                      borderLeft: isKeywordsCard ? `3px solid ${geom.frameStroke}` : undefined,
                      borderBottom:
                        isKeywordsCard && pIdx < paragraphs.length - 1
                          ? '1px solid rgba(15, 23, 42, 0.12)'
                          : undefined,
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
                                width: '1.22em',
                                height: '1.22em',
                                verticalAlign: '-0.22em',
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
                            fontWeight: span.isKeywordHeader ? 800 : span.bold ? 700 : 400,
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

        {/* White Black-Bordered Footer Region: Type & Cost Bar */}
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
    </div>
  );
}
