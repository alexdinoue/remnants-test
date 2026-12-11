import type { CardDefinition } from '../engine/types';
import {
  computeClassicCardGeometry,
  getCardLoyaltyCrestUrl,
  isKeywordsReferenceCard,
  resolveCardArtTransform,
  tokenizeCardEffectParagraphs,
  type CardArtTransform,
  type CardDesignTheme,
  type EffectTextSpan,
} from './cardVisualConfig';

const FONT_CONDENSED =
  '"Roboto Condensed", "Arial Narrow", "Segoe UI", Inter, system-ui, -apple-system, sans-serif';

function drawRoundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
): void {
  const radius = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

function loadImageElement(src: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

function drawStrokedText(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  strokeWidth: number,
  fillStyle = '#FFFFFF',
  strokeStyle = '#000000'
): void {
  ctx.save();
  ctx.lineJoin = 'round';
  ctx.miterLimit = 2;
  if (strokeWidth > 0) {
    ctx.lineWidth = strokeWidth;
    ctx.strokeStyle = strokeStyle;
    ctx.strokeText(text, x, y);
  }
  ctx.fillStyle = fillStyle;
  ctx.fillText(text, x, y);
  ctx.restore();
}

interface WrappedWord {
  text: string;
  bold: boolean;
  width: number;
  iconTier?: number;
}

function layoutParagraphLines(
  ctx: CanvasRenderingContext2D,
  spans: EffectTextSpan[],
  maxWidth: number,
  fontSize: number,
  useInlineIcons: boolean
): WrappedWord[][] {
  const tokens: Array<{ text: string; bold: boolean; iconTier?: number; extraGap?: number }> = [];
  for (const span of spans) {
    if (useInlineIcons && span.loyaltyTag !== undefined) {
      tokens.push({ text: '', bold: true, iconTier: span.loyaltyTag });
      tokens.push({ text: ' ', bold: false });
      continue;
    }
    if (span.isKeywordHeader) {
      tokens.push({ text: span.text, bold: true });
      continue;
    }
    const parts = span.text.split(/(\s+)/).filter((p) => p.length > 0);
    for (const part of parts) {
      tokens.push({ text: part, bold: span.bold });
    }
  }

  const lines: WrappedWord[][] = [];
  let currentLine: WrappedWord[] = [];
  let currentWidth = 0;

  for (const tok of tokens) {
    if (tok.iconTier !== undefined) {
      const iconW = fontSize * 1.24;
      if (currentLine.length > 0 && currentWidth + iconW > maxWidth) {
        lines.push(currentLine);
        currentLine = [{ text: '', bold: true, width: iconW, iconTier: tok.iconTier }];
        currentWidth = iconW;
      } else {
        currentLine.push({ text: '', bold: true, width: iconW, iconTier: tok.iconTier });
        currentWidth += iconW;
      }
      continue;
    }

    const isSpace = /^\s+$/.test(tok.text);
    if (isSpace && currentLine.length === 0) continue;

    ctx.font = `${tok.bold ? 700 : 500} ${fontSize}px ${FONT_CONDENSED}`;
    const wordWidth = ctx.measureText(tok.text).width + (tok.extraGap ?? 0);

    if (!isSpace && currentLine.length > 0 && currentWidth + wordWidth > maxWidth) {
      while (
        currentLine.length > 0 &&
        currentLine[currentLine.length - 1].iconTier === undefined &&
        /^\s+$/.test(currentLine[currentLine.length - 1].text)
      ) {
        currentLine.pop();
      }
      lines.push(currentLine);
      currentLine = [{ text: tok.text, bold: tok.bold, width: wordWidth }];
      currentWidth = wordWidth;
    } else {
      currentLine.push({ text: tok.text, bold: tok.bold, width: wordWidth });
      currentWidth += wordWidth;
    }
  }

  while (
    currentLine.length > 0 &&
    currentLine[currentLine.length - 1].iconTier === undefined &&
    /^\s+$/.test(currentLine[currentLine.length - 1].text)
  ) {
    currentLine.pop();
  }
  if (currentLine.length > 0) {
    lines.push(currentLine);
  }

  return lines;
}

export async function renderCardToPngBlob(
  card: CardDefinition,
  theme: CardDesignTheme,
  artOverrides?: Record<string, Partial<CardArtTransform>>,
  scale = 1.5
): Promise<Blob> {
  const { artUrl, transform } = resolveCardArtTransform(card, artOverrides);
  const geom = computeClassicCardGeometry(card, theme, transform);
  const crestUrl = geom.showCrest ? getCardLoyaltyCrestUrl(card.faction, card.loyaltyLevel) : null;

  const needInlineIcons =
    theme.inlineLoyaltyIconsOnRules && card.layout === 'Rules' && card.faction !== 'Zal';

  const inlineTierUrls = needInlineIcons
    ? [0, 1, 2, 3, 4].map((t) => getCardLoyaltyCrestUrl(card.faction, t))
    : [];

  const [artImg, crestImg, ...inlineTierImgs] = await Promise.all([
    artUrl ? loadImageElement(artUrl) : Promise.resolve(null),
    crestUrl ? loadImageElement(crestUrl) : Promise.resolve(null),
    ...inlineTierUrls.map((u) => (u ? loadImageElement(u) : Promise.resolve(null))),
  ]);

  const canvas = document.createElement('canvas');
  canvas.width = Math.round(geom.width * scale);
  canvas.height = Math.round(geom.height * scale);

  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('2D canvas context is unavailable in this browser.');
  }

  ctx.save();
  ctx.scale(scale, scale);

  // 1. Outer rounded card cardstock + faction border
  drawRoundedRectPath(ctx, 1.5, 1.5, 497, 697, geom.outerRadius);
  ctx.fillStyle = '#FFFFFF';
  ctx.fill();
  ctx.lineWidth = 3;
  ctx.strokeStyle = geom.frameStroke;
  ctx.stroke();

  // 2. Inner colored card canvas + clipped background artwork
  ctx.save();
  drawRoundedRectPath(
    ctx,
    geom.innerX,
    geom.innerY,
    geom.innerW,
    geom.innerH,
    geom.innerRadius
  );
  ctx.fillStyle = geom.factionFill;
  ctx.fill();
  ctx.clip();

  if (artImg) {
    ctx.save();
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.translate(250 + transform.panX, 350 + transform.panY);
    ctx.scale(transform.zoom, transform.zoom);

    if (transform.trimBakedMargin) {
      drawRoundedRectPath(ctx, -231, -337, 462, 674, 20);
      ctx.clip();
      ctx.drawImage(artImg, -250 * 1.102, -350 * 1.074, 500 * 1.102, 700 * 1.074);
    } else {
      const imgAspect = artImg.naturalWidth / Math.max(1, artImg.naturalHeight);
      const cardAspect = 500 / 700;
      let drawW = 500;
      let drawH = 700;
      if (imgAspect > cardAspect) {
        drawH = 700;
        drawW = 700 * imgAspect;
      } else {
        drawW = 500;
        drawH = 500 / Math.max(0.01, imgAspect);
      }
      ctx.drawImage(artImg, -drawW / 2, -drawH / 2, drawW, drawH);
    }
    ctx.restore();
  }

  ctx.restore();

  // 3. Loyalty crest icon
  if (geom.showCrest && crestImg) {
    ctx.drawImage(crestImg, geom.crestX, geom.crestY, geom.crestSize, geom.crestSize);
  }

  // 4. Stroked 1- or 2-line Card Header + optional Token Subtitle
  ctx.textAlign = 'center';
  ctx.textBaseline = 'alphabetic';
  if (geom.headerLines.length > 0) {
    ctx.font = `800 ${geom.headerFontSize}px ${FONT_CONDENSED}`;
    geom.headerLines.forEach((line, idx) => {
      drawStrokedText(
        ctx,
        line,
        geom.headerX,
        geom.headerFirstLineY + idx * geom.headerLineStep,
        theme.titleStrokeWidth,
        '#FFFFFF',
        '#000000'
      );
    });
  }

  if (geom.tokenSubTitle) {
    ctx.font = `800 ${geom.tokenSubTitle.fontSize}px ${FONT_CONDENSED}`;
    drawStrokedText(
      ctx,
      geom.tokenSubTitle.text,
      geom.tokenSubTitle.x,
      geom.tokenSubTitle.y,
      theme.titleStrokeWidth,
      '#FFFFFF',
      '#000000'
    );
  }

  // 5. Left & right stat rails (ATK/HP on left, SPD/DUR on right)
  if (geom.showStats) {
    const drawStatSlot = (
      label: string,
      val: number | null,
      x: number,
      labelY: number,
      valY: number
    ) => {
      const hasVal = val !== null && val !== undefined;
      if (!hasVal && !theme.showEmptyStatLabels) return;

      if (theme.statBackingPills) {
        drawRoundedRectPath(ctx, x - 24, labelY - 17, 48, hasVal ? 58 : 24, 9);
        ctx.fillStyle = 'rgba(15, 23, 42, 0.72)';
        ctx.fill();
      }

      ctx.textAlign = 'center';
      ctx.textBaseline = 'alphabetic';
      ctx.font = `800 ${geom.statLabelSize}px ${FONT_CONDENSED}`;
      drawStrokedText(ctx, label, x, labelY, 4.5, '#FFFFFF', '#000000');

      if (hasVal) {
        ctx.font = `800 ${geom.statValueSize}px ${FONT_CONDENSED}`;
        drawStrokedText(ctx, String(val), x, valY, 6, '#FFFFFF', '#000000');
      }
    };

    drawStatSlot('ATK', card.atk, geom.leftRailX, geom.topStatLabelY, geom.topStatValueY);
    drawStatSlot('HP', card.hp, geom.leftRailX, geom.bottomStatLabelY, geom.bottomStatValueY);
    drawStatSlot('SPD', card.spd, geom.rightRailX, geom.topStatLabelY, geom.topStatValueY);
    drawStatSlot('DUR', card.dur, geom.rightRailX, geom.bottomStatLabelY, geom.bottomStatValueY);
  }

  // 6. Effects / Rules white black-bordered box
  if (geom.textBox) {
    const tb = geom.textBox;
    drawRoundedRectPath(ctx, tb.x, tb.y, tb.w, tb.h, theme.boxCornerRadius);
    ctx.fillStyle = `rgba(255, 255, 255, ${theme.boxOpacity})`;
    ctx.fill();
    if (theme.boxBorderWidth > 0) {
      ctx.lineWidth = theme.boxBorderWidth;
      ctx.strokeStyle = '#000000';
      ctx.stroke();
    }

    const isKwCard = isKeywordsReferenceCard(card);
    const paragraphs = tokenizeCardEffectParagraphs(card.effects, card.layout, isKwCard);

    const padX = 15;
    const kwIndent = isKwCard ? 11 : 0;
    const padY = 12;
    const availH = geom.footerBox?.mergedIntoTextBox ? tb.h - 42 : tb.h;
    const maxLineW = tb.w - padX * 2 - kwIndent;
    const lineStep = tb.fontSize * tb.lineHeight;
    const paraGap = isKwCard
      ? tb.fontSize * 0.52
      : card.layout === 'Rules'
        ? tb.fontSize * 0.36
        : tb.fontSize * 0.44;

    const allParagraphLines = paragraphs.map((p) =>
      layoutParagraphLines(ctx, p, maxLineW, tb.fontSize, needInlineIcons)
    );

    const totalLines = allParagraphLines.reduce((acc, pl) => acc + pl.length, 0);
    const totalHeight =
      totalLines * lineStep + Math.max(0, allParagraphLines.length - 1) * paraGap;

    ctx.save();
    drawRoundedRectPath(ctx, tb.x + 2, tb.y + 2, tb.w - 4, availH - 4, Math.max(1, theme.boxCornerRadius));
    ctx.clip();

    let cursorY =
      card.layout === 'Rules'
        ? tb.y + padY + tb.fontSize * 0.9
        : tb.y + Math.max(10, (availH - totalHeight) / 2) + tb.fontSize * 0.86;

    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    ctx.fillStyle = '#000000';

    allParagraphLines.forEach((pLines, pIdx) => {
      const paraTopY = cursorY - tb.fontSize * 0.84;
      for (const line of pLines) {
        const lineW = line.reduce((sum, w) => sum + w.width, 0);
        let cursorX = geom.footerBox?.mergedIntoTextBox
          ? tb.x + (tb.w - lineW) / 2
          : tb.x + padX + kwIndent;
        for (const word of line) {
          if (word.iconTier !== undefined) {
            const iconImg = inlineTierImgs[word.iconTier];
            const sz = tb.fontSize * 1.24;
            if (iconImg) {
              ctx.drawImage(iconImg, cursorX, cursorY - sz * 0.82, sz, sz);
            }
            cursorX += word.width;
          } else {
            ctx.font = `${word.bold ? 700 : 400} ${tb.fontSize}px ${FONT_CONDENSED}`;
            ctx.fillText(word.text, cursorX, cursorY);
            cursorX += word.width;
          }
        }
        cursorY += lineStep;
      }
      if (isKwCard && pLines.length > 0) {
        const paraBottomY = cursorY - lineStep + tb.fontSize * 0.24;
        ctx.fillStyle = geom.frameStroke;
        ctx.fillRect(tb.x + padX, paraTopY, 3, Math.max(8, paraBottomY - paraTopY));
        if (pIdx < allParagraphLines.length - 1) {
          ctx.fillStyle = 'rgba(15, 23, 42, 0.12)';
          ctx.fillRect(tb.x + padX, paraBottomY + paraGap * 0.35, tb.w - padX * 2, 1);
        }
        ctx.fillStyle = '#000000';
      }
      if (pIdx < allParagraphLines.length - 1) {
        cursorY += paraGap;
      }
    });

    ctx.restore();
  }

  // 7. Footer Region: Type & Cost bar
  if (geom.footerBox) {
    const fb = geom.footerBox;
    if (!fb.mergedIntoTextBox) {
      drawRoundedRectPath(ctx, fb.x, fb.y, fb.w, fb.h, theme.boxCornerRadius);
      ctx.fillStyle = `rgba(255, 255, 255, ${theme.boxOpacity})`;
      ctx.fill();
      if (theme.boxBorderWidth > 0) {
        ctx.lineWidth = theme.boxBorderWidth;
        ctx.strokeStyle = '#000000';
        ctx.stroke();
      }
    }

    ctx.fillStyle = '#000000';
    ctx.font = `800 21px ${FONT_CONDENSED}`;
    ctx.textBaseline = 'middle';

    ctx.textAlign = 'left';
    ctx.fillText(fb.leftLabel, fb.x + 18, fb.y + fb.h / 2 + 0.5);

    ctx.textAlign = 'right';
    ctx.fillText(fb.rightLabel, fb.x + fb.w - 18, fb.y + fb.h / 2 + 0.5);
  }

  ctx.restore();

  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error('Failed to encode card PNG blob.'));
    }, 'image/png');
  });
}

export async function downloadCardPng(
  card: CardDefinition,
  theme: CardDesignTheme,
  artOverrides?: Record<string, Partial<CardArtTransform>>,
  scale = 1.5
): Promise<void> {
  const blob = await renderCardToPngBlob(card, theme, artOverrides, scale);
  const safeSlug = `${card.id}_${card.name || 'card'}`
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '');
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${safeSlug}.png`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1500);
}
