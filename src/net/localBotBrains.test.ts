import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createPlaytestDecks } from '../data/playtestDecks';
import { createSeedDataset } from '../data/tabs';
import {
  isHiddenCard,
  projectStateForObserver,
  projectStateForSeat,
} from '../engine/projection';
import { createInitialMatchState, dispatchMatchAction } from '../engine/reducer';
import type { CardDefinition } from '../engine/types';
import { BOT_LAB_GENERATIONS, CHAMPION_GENOME } from '../sim/bots';
import {
  BOT_BRAIN_OPTIONS,
  DEFAULT_BOT_BRAIN,
  formatBotBrainDisplayName,
  resolveBotLabBrain,
} from './matchController';
import { getResolvedBotLabInstance } from './useLocalBotController';

const dataset = createSeedDataset();
const catalog = new Map<string, CardDefinition>(dataset.cards.map((c) => [c.id, c]));
const playtestDecks = createPlaytestDecks(dataset.playableCards);

describe('Bot Lab Generation Contract & AI-vs-AI Observer Projection', () => {
  it('exposes all promoted Bot Lab generations in BOT_BRAIN_OPTIONS (no heuristic or random)', () => {
    const ids = BOT_BRAIN_OPTIONS.map((opt) => opt.id);
    assert.deepEqual(ids, BOT_LAB_GENERATIONS.map((g) => g.id));
    assert.equal(ids[0], 'champion');
    assert.ok(ids.includes('guideline'));
    assert.ok(ids.includes('baseline'));
    assert.equal(DEFAULT_BOT_BRAIN, 'champion');
    assert.ok(!ids.some((id) => id === ('heuristic' as string) || id === ('random' as string)));
  });

  it('normalizes named checkpoints, numbered gen-### IDs, and retired legacy bots safely', () => {
    assert.equal(resolveBotLabBrain('champion'), 'champion');
    assert.equal(resolveBotLabBrain(CHAMPION_GENOME.id), 'champion');
    assert.equal(resolveBotLabBrain('guideline'), 'guideline');
    assert.equal(resolveBotLabBrain('hybrid'), 'guideline');
    assert.equal(resolveBotLabBrain('gen-001'), 'guideline');
    assert.equal(resolveBotLabBrain('baseline'), 'baseline');
    assert.equal(resolveBotLabBrain('gen-000'), 'baseline');
    assert.equal(resolveBotLabBrain('gen-006'), 'gen-006');
    assert.equal(resolveBotLabBrain('gen-002'), 'gen-002');
    assert.equal(resolveBotLabBrain('GEN-999'), 'gen-999');

    // Retired non-Bot-Lab identifiers normalize directly onto champion
    assert.equal(resolveBotLabBrain('heuristic'), 'champion');
    assert.equal(resolveBotLabBrain('random'), 'champion');
    assert.equal(resolveBotLabBrain(undefined), 'champion');
  });

  it('resolves every promoted generation cleanly and never selects retired heuristic or random bots', () => {
    const champ = getResolvedBotLabInstance('champion');
    assert.equal(champ.brain, 'champion');
    assert.equal(champ.bot.name, CHAMPION_GENOME.id);

    const gen8 = getResolvedBotLabInstance('gen-008');
    assert.equal(gen8.bot.name, 'gen-008');

    const gen6 = getResolvedBotLabInstance('gen-006');
    assert.equal(gen6.brain, 'gen-006');
    assert.equal(gen6.bot.name, 'gen-006');

    const gen2 = getResolvedBotLabInstance('gen-002');
    assert.equal(gen2.brain, 'gen-002');
    assert.equal(gen2.bot.name, 'gen-002');

    const guide = getResolvedBotLabInstance('hybrid');
    assert.equal(guide.brain, 'guideline');
    assert.equal(guide.bot.name, 'gen-001-guideline');

    const base = getResolvedBotLabInstance('baseline');
    assert.equal(base.brain, 'baseline');
    assert.equal(base.bot.name, 'gen-000-baseline');

    // Even if legacy 'heuristic'/'random' or an unregistered 'gen-999' is requested,
    // getResolvedBotLabInstance refuses heuristic/random and falls back to champion.
    for (const legacyOrUnregistered of ['heuristic', 'random', 'gen-999']) {
      const resolved = getResolvedBotLabInstance(legacyOrUnregistered);
      assert.notEqual(resolved.bot.name, 'heuristic');
      assert.notEqual(resolved.bot.name, 'random');
      assert.equal(resolved.brain, 'champion');
      assert.equal(resolved.bot.name, CHAMPION_GENOME.id);
    }
  });

  it('formats generation display labels clearly for UI headers', () => {
    const expectedChampLabel = `Champion Bot (Gen-${String(CHAMPION_GENOME.generation).padStart(3, '0')})`;
    assert.equal(formatBotBrainDisplayName('champion'), expectedChampLabel);
    assert.equal(formatBotBrainDisplayName('hybrid'), 'Guideline Bot (Gen-001)');
    assert.equal(formatBotBrainDisplayName('guideline'), 'Guideline Bot (Gen-001)');
    assert.equal(formatBotBrainDisplayName('baseline'), 'Baseline Bot (Gen-000)');
    assert.equal(formatBotBrainDisplayName('gen-006'), 'Bot Lab (Gen-006)');
    assert.equal(formatBotBrainDisplayName('gen-002'), 'Bot Lab (Gen-002)');
  });

  it('projects both players hands unredacted in projectStateForObserver while redacting unrevealed decks', () => {
    const p1Deck = playtestDecks.find((d) => d.id === 'playtest-even-kingdom')!;
    const p2Deck = playtestDecks.find((d) => d.id === 'playtest-arena-ramp')!;
    assert.ok(p1Deck, 'playtest-even-kingdom exists');
    assert.ok(p2Deck, 'playtest-arena-ramp exists');
    const initial = createInitialMatchState(undefined, undefined, 'MATCH');
    const started = dispatchMatchAction(
      initial,
      {
        type: 'START_MATCH',
        p1Deck,
        p2Deck,
        firstPlayer: 'P1',
        seed: 20261211,
      },
      catalog
    );

    const spectatorView = projectStateForSeat(started, 'SPECTATOR');
    assert.ok(spectatorView.players.P1.hand.every((c) => isHiddenCard(c)));
    assert.ok(spectatorView.players.P2.hand.every((c) => isHiddenCard(c)));

    const observerView = projectStateForObserver(started);
    assert.ok(observerView.players.P1.hand.length > 0);
    assert.ok(observerView.players.P2.hand.length > 0);
    assert.ok(observerView.players.P1.hand.every((c) => !isHiddenCard(c)));
    assert.ok(observerView.players.P2.hand.every((c) => !isHiddenCard(c)));
    assert.equal(observerView.rngSeed, 0);
    assert.equal(observerView.history.length, 0);
    // Non-Chronites-L2 decks remain redacted in observer view
    assert.ok(observerView.players.P1.deck.slice(1).every((c) => isHiddenCard(c)));
    assert.ok(observerView.players.P2.deck.slice(1).every((c) => isHiddenCard(c)));
  });
});
