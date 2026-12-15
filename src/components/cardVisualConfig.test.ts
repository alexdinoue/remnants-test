import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createSeedDataset } from '../data/tabs';
import type { CardDefinition } from '../engine/types';
import {
  DEFAULT_CLASSIC_THEME,
  STYLE_STANDARDS_FACTION_HEX,
  computeClassicCardGeometry,
  getCardLoyaltyCrestUrl,
  isKeywordsReferenceCard,
  parseCardVisualConfigJson,
  readBoardCardModeCookie,
  resolveCardArtTransform,
  tokenizeCardEffectParagraphs,
  wrapClassicCardTitle,
} from './cardVisualConfig';
import { evaluateDevAccess } from './devAccess';

describe('cardVisualConfig & Classic Layout Engine', () => {
  it('maps Loyalty levels L0-L4 onto canonical faction icon SVGs (_1.._5) and omits Zal', () => {
    assert.equal(getCardLoyaltyCrestUrl('Sorcerers', 0), '/faction-icons/Sorcerers_1.svg');
    assert.equal(getCardLoyaltyCrestUrl('Sorcerers', 1), '/faction-icons/Sorcerers_2.svg');
    assert.equal(getCardLoyaltyCrestUrl('Sorcerers', 2), '/faction-icons/Sorcerers_3.svg');
    assert.equal(getCardLoyaltyCrestUrl('Sorcerers', 3), '/faction-icons/Sorcerers_4.svg');
    assert.equal(getCardLoyaltyCrestUrl('Sorcerers', 4), '/faction-icons/Sorcerers_5.svg');
    assert.equal(
      getCardLoyaltyCrestUrl('Gene Hunters', 2),
      '/faction-icons/Gene%20Hunters_3.svg'
    );
    assert.equal(getCardLoyaltyCrestUrl('Zal', 0), null);
    assert.equal(getCardLoyaltyCrestUrl('Zal', null), null);
  });

  it('wraps long multi-word card titles onto 2 balanced lines matching Affinity Classic cards', () => {
    assert.deepEqual(wrapClassicCardTitle('Assistant'), ['Assistant']);
    assert.deepEqual(wrapClassicCardTitle('Dimension Eraser'), ['Dimension', 'Eraser']);
    assert.deepEqual(wrapClassicCardTitle('Lost Crowd Member'), ['Lost Crowd', 'Member']);
    assert.deepEqual(wrapClassicCardTitle('Experiment: Mirror'), ['Experiment:', 'Mirror']);
  });

  it('enables margin trim on standard faction PNGs and disables margin trim on full-bleed Zal', () => {
    const sr001 = resolveCardArtTransform({ id: 'SR001', faction: 'Sorcerers', layout: 'Text' });
    assert.equal(sr001.transform.maskLegacyBakedStats, false);
    assert.equal(sr001.transform.trimBakedMargin, true);

    const zl001 = resolveCardArtTransform({ id: 'ZL001', faction: 'Zal', layout: 'Text' });
    assert.equal(zl001.transform.trimBakedMargin, false);
  });

  it('scales Rules and Keywords font sizes up generously to fill the reference box', () => {
    const sampleKeywordsCard: CardDefinition = {
      num: '002',
      id: 'SRR02',
      linkedCardId: null,
      layout: 'Rules',
      name: 'Sorcerers Keywords',
      faction: 'Sorcerers',
      region: 'None',
      type: 'Rules',
      loyaltyLevel: 0,
      cost: '',
      atk: null,
      hp: null,
      spd: null,
      dur: null,
      effects:
        'MP\tMagic Points (the main resource for Sorcerers); on the back of every Sorcerers card; any card from any Faction can be turned into MP by flipping it facedown\nDrain\tDestroy attached cards to do something\nOBX\tObliterate X number of cards to pay a cost',
      source: 'seed',
    };
    const { transform } = resolveCardArtTransform(sampleKeywordsCard);
    const geom = computeClassicCardGeometry(sampleKeywordsCard, DEFAULT_CLASSIC_THEME, transform);
    assert.ok(geom.textBox);
    assert.ok(
      geom.textBox.fontSize >= 20,
      `Expected spacious Keywords card font >= 20px, got ${geom.textBox.fontSize}px`
    );
  });

  it('tokenizes Classic bold prefixes, [L1]-[L4] tags, Repliable, and both tab & multi-space Keyword headers', () => {
    const playable = tokenizeCardEffectParagraphs(
      'S (Hand): Obliterate this card to draw 1. Repliable\nG/R (Exh): Drain up to 3',
      'Text',
      false
    );
    assert.equal(playable.length, 2);
    assert.deepEqual(playable[0][0], { text: 'S (Hand): ', bold: true });
    assert.equal(
      playable[0].some((s) => s.text === 'Repliable' && s.bold),
      true
    );
    assert.deepEqual(playable[1][0], { text: 'G/R (Exh): ', bold: true });

    const rules = tokenizeCardEffectParagraphs(
      '[L2] GS (Auto): Choose 1 card to keep',
      'Rules',
      false
    );
    assert.deepEqual(rules[0][0], { text: '[L2] ', bold: true, loyaltyTag: 2 });
    assert.deepEqual(rules[0][1], { text: 'GS (Auto): ', bold: true });

    const keywordsTab = tokenizeCardEffectParagraphs(
      'Absorb\tA form of Attaching cards',
      'Rules',
      true
    );
    assert.deepEqual(keywordsTab[0][0], { text: 'Absorb — ', bold: true, isKeywordHeader: true });

    const keywordsSpaces = tokenizeCardEffectParagraphs(
      'MP        Magic Points (the main resource for Sorcerers)',
      'Rules',
      true
    );
    assert.deepEqual(keywordsSpaces[0][0], { text: 'MP — ', bold: true, isKeywordHeader: true });
    assert.equal(keywordsSpaces[0][1]?.text.startsWith('Magic Points'), true);

    // Every single entry across all 8 canonical <XX>R02 Keywords cards must parse a bold keyword header
    const dataset = createSeedDataset();
    const kwCards = dataset.rulesCards.filter((c) => isKeywordsReferenceCard(c));
    assert.equal(kwCards.length, 8);
    for (const card of kwCards) {
      const paras = tokenizeCardEffectParagraphs(card.effects, card.layout, true);
      assert.ok(paras.length >= 3, `${card.id} should have at least 3 keyword paragraphs`);
      for (const p of paras) {
        assert.equal(
          p[0]?.isKeywordHeader,
          true,
          `Expected bold keyword header on ${card.id}: ${JSON.stringify(p)}`
        );
      }
    }
  });

  it('computes authentic geometry for Textless, Rules, and Back Text (Crowd Member) layouts', () => {
    const baseCard: CardDefinition = {
      num: '001',
      id: 'KG030',
      linkedCardId: null,
      layout: 'Textless',
      name: 'Peasant',
      faction: 'Kingdom',
      region: 'Front',
      type: 'Minion',
      loyaltyLevel: 0,
      cost: 'LV1',
      atk: 1,
      hp: 2,
      spd: null,
      dur: null,
      effects: '',
      source: 'seed',
    };

    const { transform } = resolveCardArtTransform(baseCard);
    const textlessGeom = computeClassicCardGeometry(baseCard, DEFAULT_CLASSIC_THEME, transform);
    assert.equal(textlessGeom.textBox, null);
    assert.equal(textlessGeom.showStats, true);
    assert.equal(textlessGeom.footerBox?.leftLabel, 'Front: Minion');
    assert.equal(textlessGeom.footerBox?.rightLabel, 'Cost: LV1');

    const rulesGeom = computeClassicCardGeometry(
      {
        ...baseCard,
        id: 'SRR01',
        faction: 'Sorcerers',
        layout: 'Rules',
        name: 'Sorcerers Rules',
        effects: '[L1] Rule',
      },
      DEFAULT_CLASSIC_THEME,
      transform
    );
    assert.deepEqual(rulesGeom.headerLines, ['Sorcerers']);
    assert.notEqual(rulesGeom.textBox, null);
    assert.equal(rulesGeom.footerBox, null);
    assert.equal(rulesGeom.showStats, false);

    const crowdGeom = computeClassicCardGeometry(
      {
        ...baseCard,
        id: 'ARB01',
        faction: 'Arena',
        layout: 'Back Text',
        name: 'Crowd Member',
        region: 'Back',
        type: 'Minion',
        cost: '0',
        atk: null,
        hp: null,
        effects: '(Exh): Create 1 Cheer or 1 Boo. Repliable',
      },
      DEFAULT_CLASSIC_THEME,
      transform
    );
    assert.deepEqual(crowdGeom.headerLines, ['Arena']);
    assert.equal(crowdGeom.tokenSubTitle?.text, 'Crowd Member');
    assert.equal(crowdGeom.footerBox?.mergedIntoTextBox, true);
  });

  it('normalizes imported CardVisualConfigBundle JSON safely', () => {
    const parsed = parseCardVisualConfigJson(
      JSON.stringify({
        version: 1,
        theme: {
          factionColors: { Sorcerers: '#aa1122', Kingdom: 'not-a-hex' },
          cornerRadius: 999,
        },
        artOverrides: {
          SR002: { zoom: 1.25, panY: -20 },
        },
      })
    );
    assert.ok(parsed);
    assert.equal(parsed.theme.factionColors.Sorcerers, '#AA1122');
    assert.equal(parsed.theme.factionColors.Kingdom, STYLE_STANDARDS_FACTION_HEX.Kingdom);
    assert.equal(parsed.theme.cornerRadius, 36);
    assert.equal(parsed.artOverrides.SR002?.zoom, 1.25);
    assert.equal(parsed.theme.boardCardMode, 'full');

    const legacyUnexplicitCompact = parseCardVisualConfigJson(
      JSON.stringify({ version: 1, theme: { boardCardMode: 'compact' } })
    );
    assert.equal(legacyUnexplicitCompact?.theme.boardCardMode, 'full');

    const explicitCompact = parseCardVisualConfigJson(
      JSON.stringify({
        version: 1,
        boardCardModeExplicit: true,
        theme: { boardCardMode: 'compact' },
      })
    );
    assert.equal(explicitCompact?.theme.boardCardMode, 'compact');
    assert.equal(explicitCompact?.boardCardModeExplicit, true);

    const withCookieFallback = parseCardVisualConfigJson(
      JSON.stringify({ version: 1, theme: {} }),
      'compact'
    );
    assert.equal(withCookieFallback?.theme.boardCardMode, 'compact');
    assert.equal(
      readBoardCardModeCookie('foo=1; remnants_board_card_mode_v2=full; bar=2'),
      'full'
    );
    assert.equal(
      readBoardCardModeCookie('remnants_board_card_mode_v2=compact'),
      'compact'
    );
    assert.equal(readBoardCardModeCookie('remnants_board_card_mode=compact'), null);
    assert.equal(readBoardCardModeCookie('remnants_board_card_mode_v2=invalid'), null);
  });

  it('bolds 100% of Phase, Gene, (--), bracketed/quoted prefixes, Repliable, Repeatable, Initialize, and OPT across seedTabs without bolding prose parentheses', () => {
    // 1. Gene + Phase + OPT + Repeatable + Initialize + Stacked (--)(--)
    const geneAndInit = tokenizeCardEffectParagraphs(
      'Gene G/R (Use): Consume 2 to raise target minion HP by 2. OPT per card. Repeatable 2\nS (Auto): Create 3 Power. Draw 1 card. Initialize\nG/R (Hand)(Obl): Herald this card to the field for free, then remove it after its (Play) effect',
      'Text',
      false
    );
    assert.deepEqual(geneAndInit[0][0], { text: 'Gene G/R (Use): ', bold: true });
    assert.equal(
      geneAndInit[0].some((s) => s.text === 'OPT per card' && s.bold),
      true
    );
    assert.equal(
      geneAndInit[0].some((s) => s.text === 'Repeatable 2' && s.bold),
      true
    );
    assert.deepEqual(geneAndInit[1][0], { text: 'S (Auto): ', bold: true });
    assert.equal(
      geneAndInit[1].some((s) => s.text === 'Initialize' && s.bold),
      true
    );
    assert.deepEqual(geneAndInit[2][0], { text: 'G/R (Hand)(Obl): ', bold: true });
    assert.equal(
      geneAndInit[2].some((s) => s.text === '(Play)' && s.bold),
      true
    );

    // 2. Bracketed sub-abilities, smart-quoted granted abilities, and prose parentheses exclusion
    const complexProse = tokenizeCardEffectParagraphs(
      '(Auto): Choose up to 1 target (up to 3 in (Front)), then [(Use): Lower LV by 1. Repeatable]\n\u201CG/R (Use): Destroy this card to reduce cost by 1\u201D\nwhen activating a (Use) or (Exh) Pay effect',
      'Text',
      false
    );
    assert.equal(
      complexProse[0].some((s) => s.bold && s.text.includes('(up to 3')),
      false,
      'Prose parentheticals must not be bolded'
    );
    assert.equal(
      complexProse[0].some((s) => s.bold && s.text.includes('(Front)')),
      false,
      'Non-marker (Front) must not be bolded'
    );
    assert.equal(
      complexProse[0].some((s) => s.text === '(Use):' && s.bold),
      true
    );
    assert.equal(
      complexProse[1].some((s) => s.text === 'G/R (Use): ' && s.bold),
      true
    );
    assert.equal(
      complexProse[2].some((s) => s.text === '(Use)' && s.bold),
      true
    );
    assert.equal(
      complexProse[2].some((s) => s.text === '(Exh)' && s.bold),
      true
    );

    // 3. Exhaustive sweep of all 286 canonical seed cards: every whitelisted marker & modifier must be inside a bold span
    const dataset = createSeedDataset();
    const mustBoldRe =
      /\b(?:Repliable|Repeatable(?:\s+\d+)?|Initialize|OPT(?:\s+per\s+card)?)\b|\((?:Auto|Play|Re,\s*Play|Use|Exh|Hand|Obl|Dis|Pay|Re)\)/g;
    for (const card of dataset.cards) {
      if (!card.effects) continue;
      const isKw = isKeywordsReferenceCard(card);
      const paras = tokenizeCardEffectParagraphs(card.effects, card.layout, isKw);
      const boldCombined = paras
        .flat()
        .filter((s) => s.bold)
        .map((s) => s.text)
        .join(' | ');
      for (const m of card.effects.matchAll(mustBoldRe)) {
        assert.equal(
          boldCombined.includes(m[0]),
          true,
          `Expected "${m[0]}" on ${card.id} to be bolded, got bold spans: ${boldCombined}`
        );
      }
    }
  });
});

describe('devAccess local & admin gating', () => {
  it('hides dev tools on public production hosts unless ?admin=1 is unlocked', () => {
    const prodVisitor = evaluateDevAccess('remnants.alexinoue.com', '', false, null);
    assert.equal(prodVisitor.canAccessDevTools, false);

    const prodAdminUnlock = evaluateDevAccess('remnants.alexinoue.com', '?admin=1', false, null);
    assert.equal(prodAdminUnlock.canAccessDevTools, true);
    assert.equal(prodAdminUnlock.nextStoredAdminFlag, '1');

    const prodPersisted = evaluateDevAccess('remnants.alexinoue.com', '', false, '1');
    assert.equal(prodPersisted.canAccessDevTools, true);

    const prodRevoked = evaluateDevAccess('remnants.alexinoue.com', '?admin=0', false, '1');
    assert.equal(prodRevoked.canAccessDevTools, false);
    assert.equal(prodRevoked.nextStoredAdminFlag, null);
  });

  it('automatically enables dev tools on localhost and Vite dev mode', () => {
    assert.equal(evaluateDevAccess('localhost', '', false, null).canAccessDevTools, true);
    assert.equal(evaluateDevAccess('127.0.0.1', '', false, null).canAccessDevTools, true);
    assert.equal(evaluateDevAccess('remnants.workers.dev', '', true, null).canAccessDevTools, true);
  });
});
