import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createPlaytestDecks } from '../data/playtestDecks';
import { createSeedDataset } from '../data/tabs';
import { createStarterDecks } from '../engine/decks';
import { isCardRepliable, parseKingdomLevelCost } from '../engine/factions';
import { HIDDEN_CARD_ID, isHiddenCard } from '../engine/projection';
import type { CardDefinition, DeckList, MatchAction } from '../engine/types';
import { getLegalActions } from '../sim/legalActions';
import { parseClientMessage } from './protocol';
import {
  buildSeatSnapshot,
  concedeMatch,
  createRoom,
  disconnectSeat,
  dispatchRoomAction,
  joinRoom,
  normalizeStoredRoom,
  requestRematch,
  returnToLobby,
  runSmartAutoPass,
  setFirstPlayerPref,
  setHoldPriority,
  setReady,
  startRoomMatch,
  submitDeck,
  toRoomPublicState,
  type AuthoritativeRoomData,
} from './roomEngine';
import { computeAdaptiveBotStepDelayMs } from './useLocalBotController';

const dataset = createSeedDataset();
const catalog = new Map<string, CardDefinition>(dataset.cards.map((c) => [c.id, c]));
const playtestDecks = createPlaytestDecks(dataset.playableCards);
const starterDecks = createStarterDecks(dataset.playableCards);

const kingdomDeck: DeckList =
  starterDecks.find((d) => d.id === 'starter-kingdom-l4') ?? playtestDecks[0];
const arenaDeck: DeckList =
  starterDecks.find((d) => d.id === 'starter-arena-l4') ?? playtestDecks[1];

function setupStartedRoom(opts?: {
  p1Deck?: DeckList;
  p2Deck?: DeckList;
  firstPlayerPref?: 'RANDOM' | 'P1' | 'P2';
  seed?: number;
}) {
  let room = createRoom('AB23CD', 1_700_000_000_000);
  const j1 = joinRoom(room, { displayName: 'Alice', newReconnectToken: 'tok-p1' });
  assert.equal(j1.ok, true);
  room = j1.room;

  const j2 = joinRoom(room, { displayName: 'Bob', newReconnectToken: 'tok-p2' });
  assert.equal(j2.ok, true);
  room = j2.room;

  if (opts?.firstPlayerPref) {
    const fp = setFirstPlayerPref(room, 'P1', opts.firstPlayerPref);
    assert.equal(fp.ok, true);
    room = fp.room;
  }

  const d1 = submitDeck(room, 'P1', opts?.p1Deck ?? kingdomDeck, catalog);
  assert.equal(d1.ok, true);
  room = d1.room;

  const d2 = submitDeck(room, 'P2', opts?.p2Deck ?? arenaDeck, catalog);
  assert.equal(d2.ok, true);
  room = d2.room;

  const r2 = setReady(room, 'P2', true, catalog, opts?.seed ?? 101);
  assert.equal(r2.ok, true);
  assert.equal(r2.matchStarted, false);
  room = r2.room;

  const started = startRoomMatch(room, 'P1', catalog, opts?.seed ?? 101);
  assert.equal(started.ok, true);
  assert.equal(started.matchStarted, true);
  return started.room;
}

describe('protocol parseClientMessage', () => {
  it('parses valid messages and rejects malformed payloads', () => {
    assert.deepEqual(
      parseClientMessage(JSON.stringify({ type: 'JOIN', displayName: 'Alice', preferredSeat: 'P1' })),
      { type: 'JOIN', displayName: 'Alice', preferredSeat: 'P1' }
    );
    assert.deepEqual(parseClientMessage(JSON.stringify({ type: 'SET_READY', ready: true })), {
      type: 'SET_READY',
      ready: true,
    });
    assert.deepEqual(parseClientMessage(JSON.stringify({ type: 'START_MATCH' })), {
      type: 'START_MATCH',
    });
    assert.deepEqual(parseClientMessage(JSON.stringify({ type: 'PING', ts: 12345 })), {
      type: 'PING',
      ts: 12345,
    });
    assert.deepEqual(parseClientMessage(JSON.stringify({ type: 'CONCEDE' })), { type: 'CONCEDE' });
    assert.deepEqual(parseClientMessage(JSON.stringify({ type: 'REQUEST_REMATCH' })), {
      type: 'REQUEST_REMATCH',
    });
    assert.deepEqual(parseClientMessage(JSON.stringify({ type: 'RETURN_TO_LOBBY' })), {
      type: 'RETURN_TO_LOBBY',
    });
    assert.deepEqual(
      parseClientMessage(
        JSON.stringify({
          type: 'JOIN',
          displayName: 'Friend',
          inviteToken: 'inv-42',
          holdPriority: true,
        })
      ),
      {
        type: 'JOIN',
        displayName: 'Friend',
        inviteToken: 'inv-42',
        holdPriority: true,
      }
    );

    const parsedDeckMsg = parseClientMessage(
      JSON.stringify({ type: 'SUBMIT_DECK', deck: kingdomDeck })
    );
    assert.equal(parsedDeckMsg?.type, 'SUBMIT_DECK');

    assert.equal(parseClientMessage('not-json'), null);
    assert.equal(parseClientMessage(JSON.stringify({ type: 'UNKNOWN' })), null);
    assert.equal(parseClientMessage(JSON.stringify({ type: 'JOIN', preferredSeat: 'P3' })), null);
    assert.equal(parseClientMessage(JSON.stringify({ type: 'SET_READY', ready: 'yes' })), null);
    assert.equal(parseClientMessage(JSON.stringify({ type: 'PING', ts: 'now' })), null);
    assert.equal(
      parseClientMessage(JSON.stringify({ type: 'SUBMIT_DECK', deck: { id: 'x' } })),
      null
    );
  });
});

describe('roomEngine lobby, join, reconnect & deck validation', () => {
  it('assigns P1, P2, rejects full room without SPECTATOR preference, and supports reconnects', () => {
    let room = createRoom('k9m4p2', 1000);
    assert.equal(room.roomCode, 'K9M4P2');

    const j1 = joinRoom(room, { displayName: '  Alice  ', newReconnectToken: 'secret-p1' });
    assert.equal(j1.ok, true);
    assert.equal(j1.seat, 'P1');
    assert.equal(j1.reconnectToken, 'secret-p1');
    room = j1.room;

    const j2 = joinRoom(room, { displayName: 'Bob', newReconnectToken: 'secret-p2' });
    assert.equal(j2.ok, true);
    assert.equal(j2.seat, 'P2');
    room = j2.room;

    // 3rd player trying to join as player gets ROOM_FULL
    const j3Fail = joinRoom(room, { displayName: 'Charlie', newReconnectToken: 'secret-p3' });
    assert.equal(j3Fail.ok, false);
    if (!j3Fail.ok) assert.equal(j3Fail.code, 'ROOM_FULL');

    // Explicit spectator succeeds
    const jSpec = joinRoom(room, {
      displayName: 'Charlie',
      preferredSeat: 'SPECTATOR',
      newReconnectToken: 'unused',
    });
    assert.equal(jSpec.ok, true);
    if (jSpec.ok) {
      assert.equal(jSpec.seat, 'SPECTATOR');
      assert.equal(jSpec.reconnectToken, null);
      room = jSpec.room;
    }
    assert.equal(room.spectatorCount, 1);

    // Public state never leaks reconnect tokens
    const pub = toRoomPublicState(room);
    assert.equal(JSON.stringify(pub).includes('secret-p1'), false);
    assert.equal(pub.players.P1?.displayName, 'Alice');

    // Disconnect and reconnect P1 with token
    room = disconnectSeat(room, 'P1');
    assert.equal(room.seats.P1?.connected, false);

    const reconn = joinRoom(room, {
      displayName: 'Alice Reborn',
      reconnectToken: 'secret-p1',
      newReconnectToken: 'should-not-replace',
    });
    assert.equal(reconn.ok, true);
    if (reconn.ok) {
      assert.equal(reconn.seat, 'P1');
      assert.equal(reconn.reconnected, true);
      assert.equal(reconn.reconnectToken, 'secret-p1');
      assert.equal(reconn.room.seats.P1?.connected, true);
      assert.equal(reconn.room.seats.P1?.displayName, 'Alice Reborn');
    }
  });

  it('rejects illegal decks, requires deck before ready, and resets ready on deck swap', () => {
    let room = createRoom('DECK01', 1000);
    const j1 = joinRoom(room, { displayName: 'Alice', newReconnectToken: 't1' });
    assert.equal(j1.ok, true);
    if (!j1.ok) return;
    room = j1.room;

    // Cannot ready without a deck
    const earlyReady = setReady(room, 'P1', true, catalog, 42);
    assert.equal(earlyReady.ok, false);
    if (!earlyReady.ok) assert.equal(earlyReady.code, 'DECK_REQUIRED');

    // Invalid short deck rejected, and non-Zal off-loyalty deck rejected, while Zal Void Card Purity deck is accepted!
    const badDeck: DeckList = { ...kingdomDeck, cardIds: kingdomDeck.cardIds.slice(0, 10) };
    const badSubmit = submitDeck(room, 'P1', badDeck, catalog);
    assert.equal(badSubmit.ok, false);
    if (!badSubmit.ok) assert.equal(badSubmit.code, 'INVALID_DECK');

    const accidentalVoidDeck: DeckList = {
      ...kingdomDeck,
      usesZal: false,
      cardIds: [...kingdomDeck.cardIds.slice(0, 39), 'AR002'],
    };
    const accidentalSubmit = submitDeck(room, 'P1', accidentalVoidDeck, catalog);
    assert.equal(accidentalSubmit.ok, false);

    const zalVoidPurityDeck: DeckList = {
      ...kingdomDeck,
      usesZal: true,
      cardIds: [...kingdomDeck.cardIds.slice(0, 36), 'ZL003', 'ZL003', 'AR002', 'AR019'],
    };
    const zalVoidSubmit = submitDeck(room, 'P1', zalVoidPurityDeck, catalog);
    assert.equal(zalVoidSubmit.ok, true, 'Zal Void Card (Purity) deck accepted in Online 1v1 rooms');

    // Valid deck accepted, ready toggles on, then deck swap resets ready
    const okSubmit = submitDeck(room, 'P1', kingdomDeck, catalog);
    assert.equal(okSubmit.ok, true);
    if (!okSubmit.ok) return;
    room = okSubmit.room;

    const r1 = setReady(room, 'P1', true, catalog, 42);
    assert.equal(r1.ok, true);
    if (!r1.ok) return;
    assert.equal(r1.room.seats.P1?.ready, true);
    room = r1.room;

    const swapSubmit = submitDeck(room, 'P1', arenaDeck, catalog);
    assert.equal(swapSubmit.ok, true);
    if (!swapSubmit.ok) return;
    assert.equal(swapSubmit.room.seats.P1?.ready, false);
    assert.equal(swapSubmit.room.seats.P1?.deck?.id, arenaDeck.id);
  });
});

describe('roomEngine match flow, projection, anti-cheat & smart auto-pass', () => {
  it('projects hidden zones per seat and enforces online action guardrails', () => {
    let room = setupStartedRoom({ firstPlayerPref: 'P1', seed: 2026 });
    assert.equal(room.phase, 'IN_GAME');
    assert.ok(room.matchState);
    assert.equal(room.matchState.stage, 'MULLIGAN');
    assert.equal(room.matchState.firstPlayer, 'P1');

    // Seat snapshots enforce hidden-info rules
    const p1Snap = buildSeatSnapshot(room, 'P1');
    const p2Snap = buildSeatSnapshot(room, 'P2');
    const specSnap = buildSeatSnapshot(room, 'SPECTATOR');
    assert.ok(p1Snap && p2Snap && specSnap);

    assert.equal(p1Snap.state.rngSeed, 0);
    assert.equal(p1Snap.state.players.P1.hand.every((c) => !isHiddenCard(c)), true);
    assert.equal(p1Snap.state.players.P2.hand.every((c) => c.id === HIDDEN_CARD_ID), true);

    assert.equal(p2Snap.state.players.P2.hand.every((c) => !isHiddenCard(c)), true);
    assert.equal(p2Snap.state.players.P1.hand.every((c) => c.id === HIDDEN_CARD_ID), true);

    assert.equal(specSnap.state.players.P1.hand.every((c) => c.id === HIDDEN_CARD_ID), true);
    assert.equal(specSnap.state.players.P2.hand.every((c) => c.id === HIDDEN_CARD_ID), true);

    // Spectator cannot dispatch
    const specAct = dispatchRoomAction(
      room,
      'SPECTATOR',
      { type: 'SUBMIT_MULLIGAN', player: 'P1', handIndices: [] },
      catalog
    );
    assert.equal(specAct.ok, false);
    if (!specAct.ok) assert.equal(specAct.code, 'SPECTATOR_READ_ONLY');

    // Forbidden actions rejected
    for (const badAction of [
      { type: 'UNDO' },
      { type: 'RESET' },
      { type: 'ADJUST_LIFE', player: 'P1', delta: 99 },
      { type: 'SANDBOX_CHEAT' } as unknown as MatchAction,
    ] as MatchAction[]) {
      const res = dispatchRoomAction(room, 'P1', badAction, catalog);
      assert.equal(res.ok, false);
      if (!res.ok) assert.equal(res.code, 'ACTION_FORBIDDEN_ONLINE');
    }

    // Wrong seat rejected
    const spoof = dispatchRoomAction(
      room,
      'P1',
      { type: 'SUBMIT_MULLIGAN', player: 'P2', handIndices: [] },
      catalog
    );
    assert.equal(spoof.ok, false);
    if (!spoof.ok) assert.equal(spoof.code, 'WRONG_SEAT');

    // Out of turn rejected (P1 must mulligan first)
    const earlyP2 = dispatchRoomAction(
      room,
      'P2',
      { type: 'SUBMIT_MULLIGAN', player: 'P2', handIndices: [] },
      catalog
    );
    assert.equal(earlyP2.ok, false);
    if (!earlyP2.ok) assert.equal(earlyP2.code, 'NOT_YOUR_TURN');

    // Valid mulligans advance into Turn 1
    const m1 = dispatchRoomAction(
      room,
      'P1',
      { type: 'SUBMIT_MULLIGAN', player: 'P1', handIndices: [] },
      catalog
    );
    assert.equal(m1.ok, true);
    if (!m1.ok) return;
    room = m1.room;

    const m2 = dispatchRoomAction(
      room,
      'P2',
      { type: 'SUBMIT_MULLIGAN', player: 'P2', handIndices: [] },
      catalog
    );
    assert.equal(m2.ok, true);
    if (!m2.ok) return;
    room = m2.room;

    // Pass Arena GS_USE if prompted
    if (room.matchState?.stage === 'GS_USE') {
      const gsActor = room.matchState.priorityPlayer;
      const gsPass = dispatchRoomAction(room, gsActor, { type: 'PASS_GS_USE', player: gsActor }, catalog);
      assert.equal(gsPass.ok, true);
      if (gsPass.ok) room = gsPass.room;
    }

    assert.equal(room.matchState?.stage, 'ACTIVE');
    assert.equal(room.matchState?.activePlayer, 'P1');
  });

  it('auto-passes empty reply chains when holdPriority is false, and pauses when holdPriority is true', () => {
    // Use Kingdom vs Kingdom with a seed where P1 has a playable LV1 minion on Turn 1
    let room = setupStartedRoom({
      p1Deck: kingdomDeck,
      p2Deck: kingdomDeck,
      firstPlayerPref: 'P1',
      seed: 777,
    });

    // Complete mulligans
    const m1 = dispatchRoomAction(
      room,
      'P1',
      { type: 'SUBMIT_MULLIGAN', player: 'P1', handIndices: [] },
      catalog
    );
    assert.equal(m1.ok, true);
    if (!m1.ok) return;
    room = m1.room;

    const m2 = dispatchRoomAction(
      room,
      'P2',
      { type: 'SUBMIT_MULLIGAN', player: 'P2', handIndices: [] },
      catalog
    );
    assert.equal(m2.ok, true);
    if (!m2.ok) return;
    room = m2.room;

    // Advance from S -> D -> G so P1 can play a card
    while (room.matchState && room.matchState.phase !== 'G') {
      const adv = dispatchRoomAction(room, 'P1', { type: 'ADVANCE_PHASE' }, catalog);
      assert.equal(adv.ok, true);
      if (!adv.ok) return;
      room = adv.room;
    }

    assert.ok(room.matchState);
    const legal = getLegalActions(room.matchState, catalog);
    const playAction = legal.actions.find((a) => a.type === 'PLAY_FROM_HAND');
    assert.ok(playAction, 'Expected at least one playable Turn 1 Group-phase card in Kingdom starter');

    // Case A: Hold priority OFF -> playing a card with no replies auto-resolves the reply chain!
    const roomAuto = structuredClone(room);
    const playedAuto = dispatchRoomAction(roomAuto, 'P1', playAction, catalog);
    assert.equal(playedAuto.ok, true);
    if (!playedAuto.ok) return;
    // If neither player had a legal reply, replyChain is already resolved!
    const p1HasReply =
      playedAuto.room.matchState?.replyChain.active === true
        ? getLegalActions(playedAuto.room.matchState, catalog).actions.length > 1
        : false;
    assert.equal(
      playedAuto.room.matchState?.replyChain.active === false || p1HasReply,
      true,
      'Reply chain should auto-resolve unless an actor has >=1 actual reply option'
    );

    // Case B: P2 sets holdPriority = true -> reply chain pauses on P2 (or earlier if P1 has reply)
    const holdRes = setHoldPriority(room, 'P2', true, catalog);
    assert.equal(holdRes.ok, true);
    if (!holdRes.ok) return;
    let roomHeld = holdRes.room;

    const playedHeld = dispatchRoomAction(roomHeld, 'P1', playAction, catalog);
    assert.equal(playedHeld.ok, true);
    if (!playedHeld.ok) return;
    roomHeld = playedHeld.room;

    assert.equal(roomHeld.matchState?.replyChain.active, true);
    // If P1 has no reply, smart auto-pass passed P1 and stopped at P2 (holdPriority = true)
    if (roomHeld.matchState?.priorityPlayer === 'P2') {
      const release = setHoldPriority(roomHeld, 'P2', false, catalog);
      assert.equal(release.ok, true);
      if (release.ok) {
        assert.equal(release.room.matchState?.replyChain.active, false);
      }
    }
  });

  it('handles concede and 2-player rematch vote cleanly', () => {
    let room = setupStartedRoom({ firstPlayerPref: 'P1', seed: 555 });
    const firstHandP1 = room.matchState?.players.P1.hand.map((c) => c.id) ?? [];

    const conc = concedeMatch(room, 'P1');
    assert.equal(conc.ok, true);
    if (!conc.ok) return;
    room = conc.room;

    assert.equal(room.phase, 'FINISHED');
    assert.equal(room.matchState?.stage, 'GAME_OVER');
    assert.equal(room.matchState?.winner, 'P2');
    assert.equal(room.matchState?.winReason, 'Alice conceded');

    // First rematch vote waits for opponent
    const vote1 = requestRematch(room, 'P1', catalog, 999);
    assert.equal(vote1.ok, true);
    if (!vote1.ok) return;
    assert.equal(vote1.matchStarted, false);
    assert.equal(vote1.room.rematchVotes.P1, true);
    assert.equal(vote1.room.rematchVotes.P2, false);
    room = vote1.room;

    // Second rematch vote immediately starts fresh match with preserved decks
    const vote2 = requestRematch(room, 'P2', catalog, 999);
    assert.equal(vote2.ok, true);
    if (!vote2.ok) return;
    assert.equal(vote2.matchStarted, true);
    assert.equal(vote2.room.phase, 'IN_GAME');
    assert.equal(vote2.room.rematchVotes.P1, false);
    assert.equal(vote2.room.rematchVotes.P2, false);
    assert.equal(vote2.room.matchState?.stage, 'MULLIGAN');

    const secondHandP1 = vote2.room.matchState?.players.P1.hand.map((c) => c.id) ?? [];
    assert.notDeepEqual(secondHandP1, firstHandP1);
  });

  it('rejects illegal rules actions cleanly without corrupting room state', () => {
    let room = setupStartedRoom({ firstPlayerPref: 'P1', seed: 303 });
    const m1 = dispatchRoomAction(
      room,
      'P1',
      { type: 'SUBMIT_MULLIGAN', player: 'P1', handIndices: [] },
      catalog
    );
    assert.equal(m1.ok, true);
    if (!m1.ok) return;
    room = m1.room;

    const m2 = dispatchRoomAction(
      room,
      'P2',
      { type: 'SUBMIT_MULLIGAN', player: 'P2', handIndices: [] },
      catalog
    );
    assert.equal(m2.ok, true);
    if (!m2.ok) return;
    room = m2.room;

    if (room.matchState?.stage === 'GS_USE') {
      const gsActor = room.matchState.priorityPlayer;
      const gsPass = dispatchRoomAction(room, gsActor, { type: 'PASS_GS_USE', player: gsActor }, catalog);
      if (gsPass.ok) room = gsPass.room;
    }

    const seqBefore = room.seq;
    const versionBefore = room.version;
    // Try playing an out-of-range hand index
    const badPlay = dispatchRoomAction(
      room,
      'P1',
      { type: 'PLAY_FROM_HAND', player: 'P1', handIndex: 99, row: 'front', slotIndex: 0 },
      catalog
    );
    assert.equal(badPlay.ok, false);
    if (!badPlay.ok) {
      assert.equal(badPlay.code, 'ACTION_REJECTED');
    }
    assert.equal(room.seq, seqBefore);
    assert.equal(room.version, versionBefore);
    assert.equal(room.matchState?.lastError, null);
  });

  it('never auto-passes when a player has a real legal Reply option even with holdPriority=false', () => {
    // Build a deterministic Turn 1 Group-phase Kingdom state where P2 holds a Repliable LV1 spell (Counter / SPD >= 1)
    let room = setupStartedRoom({
      p1Deck: kingdomDeck,
      p2Deck: kingdomDeck,
      firstPlayerPref: 'P1',
      seed: 777,
    });
    const m1 = dispatchRoomAction(
      room,
      'P1',
      { type: 'SUBMIT_MULLIGAN', player: 'P1', handIndices: [] },
      catalog
    );
    assert.equal(m1.ok, true);
    if (!m1.ok) return;
    room = m1.room;

    const m2 = dispatchRoomAction(
      room,
      'P2',
      { type: 'SUBMIT_MULLIGAN', player: 'P2', handIndices: [] },
      catalog
    );
    assert.equal(m2.ok, true);
    if (!m2.ok) return;
    room = m2.room;

    while (room.matchState && room.matchState.phase !== 'G') {
      const adv = dispatchRoomAction(room, 'P1', { type: 'ADVANCE_PHASE' }, catalog);
      assert.equal(adv.ok, true);
      if (!adv.ok) return;
      room = adv.room;
    }

    // Find a Repliable Kingdom card (SPD >= 1) and place it in P2's hand with LV4
    const repliableCard = dataset.playableCards.find(
      (c) =>
        c.faction === 'Kingdom' &&
        (c.spd ?? 0) >= 1 &&
        isCardRepliable(c)
    );
    assert.ok(repliableCard, 'Expected at least one Repliable Kingdom card in seed dataset');
    assert.ok(room.matchState);

    const reqLv = Math.max(4, parseKingdomLevelCost(repliableCard.cost) ?? 6);

    room = {
      ...room,
      matchState: {
        ...room.matchState,
        players: {
          ...room.matchState.players,
          P2: {
            ...room.matchState.players.P2,
            resources: {
              ...room.matchState.players.P2.resources,
              kingdomLv: reqLv,
            },
            hand: [
              { ...repliableCard, originalOwner: 'P2' },
              ...room.matchState.players.P2.hand,
            ],
          },
        },
      },
    };

    const legal = getLegalActions(room.matchState!, catalog);
    const playAction = legal.actions.find(
      (a) =>
        a.type === 'PLAY_FROM_HAND' &&
        (room.matchState!.players.P1.hand[a.handIndex]?.spd ?? 0) <= (repliableCard.spd ?? 1)
    );
    assert.ok(playAction, 'Expected a playable card with SPD <= P2 repliable card SPD');

    const res = dispatchRoomAction(room, 'P1', playAction, catalog);
    assert.equal(res.ok, true);
    if (!res.ok) return;

    // Both players have holdPriority === false, yet replyChain MUST remain active because P2 can legally Reply!
    assert.equal(res.room.seats.P1?.holdPriority, false);
    assert.equal(res.room.seats.P2?.holdPriority, false);
    assert.equal(res.room.matchState?.replyChain.active, true);
    if (res.room.matchState?.priorityPlayer === 'P2') {
      const p2Legal = getLegalActions(res.room.matchState, catalog);
      assert.equal(p2Legal.actions.length > 1, true);
    }
  });

  it('enforces Wave 1 public room deck legality while allowing all 8 factions in Full playtest rooms', () => {
    let wave1Room = createRoom('WAVE01', 1000, { format: 'wave1' });
    const j1 = joinRoom(wave1Room, { displayName: 'PublicTester', newReconnectToken: 'w1-tok' });
    assert.equal(j1.ok, true);
    if (!j1.ok) return;
    wave1Room = j1.room;

    // Pure Kingdom L4 is legal in Wave 1
    const kgOk = submitDeck(wave1Room, 'P1', kingdomDeck, catalog);
    assert.equal(kgOk.ok, true);

    // Pure Machines L4 is rejected in Wave 1
    const machinesDeck = starterDecks.find((d) => d.id === 'starter-machines-l4')!;
    const mcFail = submitDeck(wave1Room, 'P1', machinesDeck, catalog);
    assert.equal(mcFail.ok, false);
    if (!mcFail.ok) assert.equal(mcFail.code, 'INVALID_DECK');

    // Off-wave LR0 splash (GH028) is rejected in Wave 1
    const offWaveSplash: DeckList = {
      ...kingdomDeck,
      cardIds: [...kingdomDeck.cardIds.slice(0, 39), 'GH028'],
    };
    const splashFail = submitDeck(wave1Room, 'P1', offWaveSplash, catalog);
    assert.equal(splashFail.ok, false);

    // Same Machines & off-wave splash decks succeed in a Full Set 1 room
    let fullRoom = createRoom('FULL01', 1000, { format: 'full' });
    const jf = joinRoom(fullRoom, { displayName: 'Playtester', newReconnectToken: 'f1-tok' });
    assert.equal(jf.ok, true);
    if (!jf.ok) return;
    fullRoom = jf.room;
    assert.equal(submitDeck(fullRoom, 'P1', machinesDeck, catalog).ok, true);
    assert.equal(submitDeck(fullRoom, 'P1', offWaveSplash, catalog).ok, true);
  });

  it('gates invite-only playtest rooms with inviteToken, never leaks inviteToken publicly, and supports RETURN_TO_LOBBY deck swaps', () => {
    let room = createRoom('PRIV99', 2000, {
      format: 'full',
      inviteOnly: true,
      inviteToken: 'secret-invite-abc',
    });

    // Public summary never leaks inviteToken
    const pub = toRoomPublicState(room);
    assert.equal(pub.inviteOnly, true);
    assert.equal(pub.format, 'full');
    assert.equal(JSON.stringify(pub).includes('secret-invite-abc'), false);

    // Uninvited player & spectator are rejected with INVITE_REQUIRED
    const uninvitedPlayer = joinRoom(room, {
      displayName: 'Stranger',
      newReconnectToken: 's-tok',
    });
    assert.equal(uninvitedPlayer.ok, false);
    if (!uninvitedPlayer.ok) assert.equal(uninvitedPlayer.code, 'INVITE_REQUIRED');

    const uninvitedSpectator = joinRoom(room, {
      displayName: 'Snooper',
      preferredSeat: 'SPECTATOR',
      inviteToken: 'wrong-token',
      newReconnectToken: 's-tok2',
    });
    assert.equal(uninvitedSpectator.ok, false);
    if (!uninvitedSpectator.ok) assert.equal(uninvitedSpectator.code, 'INVITE_REQUIRED');

    // Host and invited friend join with valid inviteToken & initial holdPriority preference
    const hostJoin = joinRoom(room, {
      displayName: 'Alex',
      inviteToken: 'secret-invite-abc',
      holdPriority: true,
      newReconnectToken: 'host-reconn',
    });
    assert.equal(hostJoin.ok, true);
    if (!hostJoin.ok) return;
    assert.equal(hostJoin.room.seats.P1?.holdPriority, true);
    room = hostJoin.room;

    const friendJoin = joinRoom(room, {
      displayName: 'Playtester',
      inviteToken: 'secret-invite-abc',
      newReconnectToken: 'friend-reconn',
    });
    assert.equal(friendJoin.ok, true);
    if (!friendJoin.ok) return;
    room = friendJoin.room;

    // Reconnecting with valid reconnectToken works even without re-passing inviteToken
    room = disconnectSeat(room, 'P2');
    const friendReconn = joinRoom(room, {
      reconnectToken: 'friend-reconn',
      newReconnectToken: 'unused',
    });
    assert.equal(friendReconn.ok, true);
    if (!friendReconn.ok) return;
    room = friendReconn.room;

    // Submit decks, start match, finish via concede, then RETURN_TO_LOBBY to swap decks!
    const chronitesDeck = starterDecks.find((d) => d.id === 'starter-chronites-l4')!;
    const machinesDeck = starterDecks.find((d) => d.id === 'starter-machines-l4')!;
    const s1 = submitDeck(room, 'P1', chronitesDeck, catalog);
    assert.equal(s1.ok, true);
    if (!s1.ok) return;
    const s2 = submitDeck(s1.room, 'P2', machinesDeck, catalog);
    assert.equal(s2.ok, true);
    if (!s2.ok) return;
    const r2 = setReady(s2.room, 'P2', true, catalog, 555);
    assert.equal(r2.ok, true);
    if (!r2.ok) return;
    assert.equal(r2.matchStarted, false);
    const hostStart = startRoomMatch(r2.room, 'P1', catalog, 555);
    assert.equal(hostStart.ok, true);
    if (!hostStart.ok) return;
    room = hostStart.room;
    assert.equal(room.phase, 'IN_GAME');

    // Cannot return to lobby mid-match
    assert.equal(returnToLobby(room, 'P1').ok, false);

    const conceded = concedeMatch(room, 'P2');
    assert.equal(conceded.ok, true);
    if (!conceded.ok) return;
    room = conceded.room;
    assert.equal(room.phase, 'FINISHED');

    // Return to lobby keeps both seats & their reconnect tokens + previous decks pre-selected (ready: false)
    const back = returnToLobby(room, 'P1');
    assert.equal(back.ok, true);
    if (!back.ok) return;
    room = back.room;
    assert.equal(room.phase, 'LOBBY');
    assert.equal(room.matchState, null);
    assert.equal(room.seats.P1?.displayName, 'Alex');
    assert.equal(room.seats.P2?.displayName, 'Playtester');
    assert.equal(room.seats.P1?.ready, false);
    assert.equal(room.seats.P2?.ready, false);
    assert.equal(room.seats.P1?.deck?.id, chronitesDeck.id);

    // Swap decks for Game 2 in the exact same room!
    const swap = submitDeck(room, 'P1', kingdomDeck, catalog);
    assert.equal(swap.ok, true);

    // Legacy stored room normalization defaults safely
    const legacy = normalizeStoredRoom({
      ...room,
      hostSeat: undefined as unknown as AuthoritativeRoomData['hostSeat'],
      format: undefined as unknown as AuthoritativeRoomData['format'],
      inviteOnly: undefined as unknown as boolean,
      inviteToken: undefined as unknown as null,
    });
    assert.equal(legacy.hostSeat, 'P1');
    assert.equal(legacy.format, 'wave1');
    assert.equal(legacy.inviteOnly, false);
    assert.equal(legacy.inviteToken, null);
  });

  it('enforces host-only SET_FIRST_PLAYER, START_MATCH, and RETURN_TO_LOBBY permissions (FORBIDDEN_NOT_HOST on P2)', () => {
    let room = createRoom('HOST01', 3000);
    assert.equal(toRoomPublicState(room).hostSeat, 'P1');

    const j1 = joinRoom(room, { displayName: 'HostAlice', newReconnectToken: 'h-tok' });
    assert.equal(j1.ok, true);
    if (!j1.ok) return;
    const j2 = joinRoom(j1.room, { displayName: 'GuestBob', newReconnectToken: 'g-tok' });
    assert.equal(j2.ok, true);
    if (!j2.ok) return;
    room = j2.room;

    // Guest P2 cannot change firstPlayerPref
    const guestFp = setFirstPlayerPref(room, 'P2', 'P2');
    assert.equal(guestFp.ok, false);
    if (!guestFp.ok) assert.equal(guestFp.code, 'FORBIDDEN_NOT_HOST');

    // Host P1 can change firstPlayerPref
    const hostFp = setFirstPlayerPref(room, 'P1', 'P2');
    assert.equal(hostFp.ok, true);
    if (!hostFp.ok) return;
    room = hostFp.room;
    assert.equal(room.firstPlayerPref, 'P2');

    // Submit decks for both players
    const d1 = submitDeck(room, 'P1', kingdomDeck, catalog);
    assert.equal(d1.ok, true);
    if (!d1.ok) return;
    const d2 = submitDeck(d1.room, 'P2', arenaDeck, catalog);
    assert.equal(d2.ok, true);
    if (!d2.ok) return;
    room = d2.room;

    // Host cannot START_MATCH before Guest marks Ready
    const earlyStart = startRoomMatch(room, 'P1', catalog, 808);
    assert.equal(earlyStart.ok, false);
    if (!earlyStart.ok) assert.equal(earlyStart.code, 'GUEST_NOT_READY');

    // Both players marking Ready via SET_READY does NOT auto-start the match
    const r1 = setReady(room, 'P1', true, catalog, 808);
    assert.equal(r1.ok, true);
    if (!r1.ok) return;
    assert.equal(r1.matchStarted, false);
    const r2 = setReady(r1.room, 'P2', true, catalog, 808);
    assert.equal(r2.ok, true);
    if (!r2.ok) return;
    assert.equal(r2.matchStarted, false);
    assert.equal(r2.room.phase, 'LOBBY');
    room = r2.room;

    // Guest P2 cannot START_MATCH
    const guestStart = startRoomMatch(room, 'P2', catalog, 808);
    assert.equal(guestStart.ok, false);
    if (!guestStart.ok) assert.equal(guestStart.code, 'FORBIDDEN_NOT_HOST');

    // Host P1 can START_MATCH even if P1 hadn't manually toggled ready (auto-marks host ready and starts)
    const unreadyHost = setReady(room, 'P1', false);
    assert.equal(unreadyHost.ok, true);
    if (!unreadyHost.ok) return;
    const hostStart = startRoomMatch(unreadyHost.room, 'P1', catalog, 808);
    assert.equal(hostStart.ok, true);
    if (!hostStart.ok) return;
    assert.equal(hostStart.matchStarted, true);
    assert.equal(hostStart.room.phase, 'IN_GAME');
    assert.equal(hostStart.room.seats.P1?.ready, true);
    assert.equal(hostStart.room.matchState?.firstPlayer, 'P2');
    room = hostStart.room;

    // Finish match and verify Guest P2 cannot RETURN_TO_LOBBY
    const fin = concedeMatch(room, 'P2');
    assert.equal(fin.ok, true);
    if (!fin.ok) return;
    room = fin.room;

    const guestReturn = returnToLobby(room, 'P2');
    assert.equal(guestReturn.ok, false);
    if (!guestReturn.ok) assert.equal(guestReturn.code, 'FORBIDDEN_NOT_HOST');

    const hostReturn = returnToLobby(room, 'P1');
    assert.equal(hostReturn.ok, true);
    if (!hostReturn.ok) return;
    assert.equal(hostReturn.room.phase, 'LOBBY');
  });

  it('auto-passes GS_USE only when PASS_GS_USE is the sole legal action and holdPriority is false', () => {
    // 1. Arena L1+ player with cards in deck & hand has a real GS (Use) choice -> must NOT auto-pass!
    let arenaRoom = setupStartedRoom({
      p1Deck: arenaDeck,
      p2Deck: kingdomDeck,
      firstPlayerPref: 'P1',
      seed: 4242,
    });
    const am1 = dispatchRoomAction(
      arenaRoom,
      'P1',
      { type: 'SUBMIT_MULLIGAN', player: 'P1', handIndices: [] },
      catalog
    );
    assert.equal(am1.ok, true);
    if (!am1.ok) return;
    const am2 = dispatchRoomAction(
      am1.room,
      'P2',
      { type: 'SUBMIT_MULLIGAN', player: 'P2', handIndices: [] },
      catalog
    );
    assert.equal(am2.ok, true);
    if (!am2.ok) return;
    arenaRoom = am2.room;
    assert.equal(
      arenaRoom.matchState?.stage,
      'GS_USE',
      'Arena [L1]+ player with legal GS (Use) choice pauses in GS_USE'
    );

    // 2. If a GS_USE state has PASS_GS_USE as the sole legal action (e.g. P1 already finished GS_USE and P2 has no GS (Use) rule):
    //    - With holdPriority=true, runSmartAutoPass respects holdPriority and pauses.
    //    - With holdPriority=false, runSmartAutoPass auto-passes PASS_GS_USE straight into ACTIVE Turn 1!
    const emptyGsState = {
      ...arenaRoom.matchState!,
      stage: 'GS_USE' as const,
      priorityPlayer: 'P2' as const,
      players: {
        ...arenaRoom.matchState!.players,
        P1: {
          ...arenaRoom.matchState!.players.P1,
          optUsed: {
            ...arenaRoom.matchState!.players.P1.optUsed,
            ARENA_L1_GS_SIDELINE: 1,
          },
        },
      },
    };
    const heldSeats = {
      ...arenaRoom.seats,
      P2: arenaRoom.seats.P2 ? { ...arenaRoom.seats.P2, holdPriority: true } : null,
    };
    const heldResult = runSmartAutoPass(emptyGsState, heldSeats, catalog);
    assert.equal(heldResult.autoPassedCount, 0);
    assert.equal(heldResult.state.stage, 'GS_USE');

    const autoResult = runSmartAutoPass(emptyGsState, arenaRoom.seats, catalog);
    assert.equal(autoResult.autoPassedCount, 1);
    assert.equal(autoResult.state.stage, 'ACTIVE');
    assert.equal(autoResult.state.turnNumber, 1);
  });

  it('scales human-cadence bot step delays adaptively around base botSpeedMs while keeping fast speed snappy', () => {
    assert.equal(computeAdaptiveBotStepDelayMs(500, null), 500);
    assert.equal(
      computeAdaptiveBotStepDelayMs(500, {
        lastAction: { type: 'EXHAUST_CROWD_MEMBER', player: 'P2', instanceId: 'c1', resource: 'CHEER' },
        resolvedReplyChain: false,
      }),
      225,
      'Quick resource/Crowd taps run at ~0.45x beat'
    );
    assert.equal(
      computeAdaptiveBotStepDelayMs(500, {
        lastAction: { type: 'ADVANCE_PHASE' },
        resolvedReplyChain: false,
      }),
      225,
      'Empty phase advances run at ~0.45x beat'
    );
    assert.equal(
      computeAdaptiveBotStepDelayMs(500, {
        lastAction: { type: 'PLAY_FROM_HAND', player: 'P2', handIndex: 0, row: 'front', slotIndex: 0 },
        resolvedReplyChain: false,
      }),
      675,
      'Card plays hold a fuller ~1.35x beat'
    );
    assert.equal(
      computeAdaptiveBotStepDelayMs(500, {
        lastAction: { type: 'PASS_PRIORITY', player: 'P2' },
        resolvedReplyChain: true,
      }),
      675,
      'Stack resolutions hold a fuller ~1.35x beat'
    );
    assert.equal(
      computeAdaptiveBotStepDelayMs(120, {
        lastAction: { type: 'DECLARE_ATTACK', player: 'P2', attackerInstanceId: 'a1', targetPlayer: 'P1', targetInstanceId: null },
        resolvedReplyChain: false,
      }) <= 120,
      true,
      'Fast observation speed (<= 150ms) never inflates above base speed'
    );
  });
});
