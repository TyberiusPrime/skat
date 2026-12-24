import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cardFromCode, legalCards, matadors, trickWinner, type Card } from '../src/engine/cards.ts';
import {
  announcementError, apply, BID_VALUES, type Announcement, type GameState, legalPlays, newDeal, type Player, score, viewFor,
} from '../src/engine/game.ts';

const cards = (text: string): Card[] => text.split(' ').map(cardFromCode);
const plain: Announcement = { game: 'H', hand: false, ouvert: false, schneider: false, schwarz: false };

/** A finished deal with player 0 as declarer; only what score() looks at. */
function finished(own: string, skat: string, contract: Partial<Announcement>, bid: number, taken: number, tricks: [number, number]): GameState {
  const s = newDeal(2);
  return {
    ...s,
    declarer: 0,
    contract: { ...plain, ...contract },
    bidding: { ...s.bidding, value: bid },
    hands: [[], [], []],
    skat: cards(skat),
    trace: [...cards(own).map((c) => ({ p: 0 as Player, c })), ...Array.from({ length: 20 }, () => ({ p: 1 as Player, c: 0 }))],
    taken: [taken, 0],
    tricks,
  };
}

test('bid values', () => {
  assert.deepEqual(BID_VALUES.slice(0, 16), [18, 20, 22, 23, 24, 27, 30, 33, 35, 36, 40, 44, 45, 46, 48, 50]);
  assert.equal(BID_VALUES.at(-1), 264);
});

test('following suit', () => {
  const hand = cards('HJ HA SA S7 D8');
  assert.deepEqual(legalCards(hand, cardFromCode('H7'), 'H'), cards('HJ HA'));
  assert.deepEqual(legalCards(hand, cardFromCode('CJ'), 'G'), cards('HJ'));
  assert.deepEqual(legalCards(hand, cardFromCode('H7'), 'N'), cards('HJ HA'));
  assert.deepEqual(legalCards(hand, cardFromCode('SJ'), 'S'), cards('HJ SA S7'));
  assert.deepEqual(legalCards(hand, cardFromCode('C7'), 'G'), hand);
});

test('who takes the trick', () => {
  assert.equal(trickWinner(cards('SA ST H7'), 'H'), 2);
  assert.equal(trickWinner(cards('HA DJ CJ'), 'H'), 2);
  assert.equal(trickWinner(cards('SK DA ST'), 'G'), 2);
  assert.equal(trickWinner(cards('ST SJ S9'), 'N'), 1);
  assert.equal(trickWinner(cards('S7 HA DA'), 'N'), 0);
});

test('matadors', () => {
  assert.deepEqual(matadors(cards('CJ SJ DJ HA'), 'H'), { count: 2, withTop: true });
  assert.deepEqual(matadors(cards('HJ HA'), 'H'), { count: 2, withTop: false });
  assert.deepEqual(matadors(cards('HA HT S7'), 'G'), { count: 4, withTop: false });
  assert.equal(matadors(cards('CJ SJ HJ DJ HA HT HK HQ H9 H8 H7 SA'), 'H').count, 11);
});

const twoJacks = 'CJ SJ HA HT HK H7 SA S7 D7 D8';

test('scoring: won, lost, schneider', () => {
  const won = score(finished(twoJacks, 'C7 C8', {}, 18, 70, [6, 4]));
  assert.deepEqual([won.won, won.value, won.multiplier], [true, 30, 3]);
  assert.deepEqual(won.scores, [80, 0, 0]);
  assert.deepEqual(score(finished(twoJacks, 'C7 C8', {}, 18, 60, [5, 5])).scores, [-110, 40, 40]);
  assert.equal(score(finished(twoJacks, 'C7 C8', {}, 18, 90, [8, 2])).value, 40);
  assert.equal(score(finished(twoJacks, 'C7 C8', {}, 18, 30, [2, 8])).value, 40); // declarer schneider
  assert.equal(score(finished(twoJacks, 'C7 C8', {}, 18, 31, [2, 8])).value, 30);
  assert.equal(score(finished(twoJacks, 'C7 C8', {}, 18, 120, [10, 0])).value, 50);
  assert.equal(score(finished(twoJacks, 'CA CT', {}, 18, 40, [5, 5])).won, true); // skat counts: 61
});

test('scoring: hand game with announcements', () => {
  const a = { hand: true, schneider: true };
  const won = score(finished(twoJacks, 'C7 C8', a, 18, 95, [8, 2]));
  assert.deepEqual([won.won, won.value], [true, 60]); // mit 2, Spiel 3, Hand 4, Schneider 5, angesagt 6
  const missed = score(finished(twoJacks, 'C7 C8', a, 18, 89, [8, 2]));
  assert.deepEqual([missed.won, missed.value], [false, 60]);
  const ouvert = score(finished(twoJacks, 'C7 C8', { ...a, schwarz: true, ouvert: true }, 18, 120, [10, 0]));
  assert.deepEqual([ouvert.won, ouvert.value], [true, 90]);
});

test('scoring: matadors in the skat and overbidding', () => {
  // bid 48 on "ohne 4", but the skat holds the club jack: mit 1, Spiel 2 = 20
  const own = 'HA HT HK HQ H9 H8 SA ST DA DT';
  const r = score(finished(own, 'CJ C7', { hand: false }, 48, 80, [8, 2]));
  assert.deepEqual([r.won, r.overbid, r.value], [false, true, 50]);
  assert.equal(r.scores[0], -150);
  // schneider can rescue a bid
  assert.equal(score(finished(own, 'CJ C7', {}, 30, 95, [8, 2])).won, true);
});

test('null values', () => {
  const value = (hand: boolean, ouvert: boolean) =>
    score(finished(twoJacks, 'C7 C8', { game: 'N', hand, ouvert }, 18, 0, [0, 10])).value;
  assert.deepEqual([value(false, false), value(true, false), value(false, true), value(true, true)], [23, 35, 46, 59]);
});

test('announcement rules', () => {
  assert.equal(announcementError(plain, false, 100), null);
  assert.ok(announcementError({ ...plain, schneider: true }, false, 18));
  assert.ok(announcementError({ ...plain, game: 'N' }, false, 24));
  assert.equal(announcementError({ ...plain, game: 'N', ouvert: true }, false, 46), null);
  assert.ok(announcementError({ ...plain, hand: true, ouvert: true }, true, 18));
});

const run = (s: GameState, ...moves: ('bid' | 'hold' | 'pass')[]) => moves.reduce((x, t) => apply(x, { t }), s);

test('bidding order', () => {
  // dealer 0: forehand 1, middlehand 2, rearhand 0
  const start = newDeal(0);
  assert.equal(start.turn, 2);
  // middlehand 18, forehand passes, dealer 20, middlehand holds, dealer passes
  let s = run(start, 'bid', 'pass', 'bid', 'hold', 'pass');
  assert.deepEqual([s.phase, s.declarer, s.bidding.value, s.bids], ['skat', 2, 20, [20, 0, 20]]);
  // both pass: forehand decides alone
  s = run(start, 'pass', 'pass');
  assert.deepEqual([s.phase, s.turn], ['bid', 1]);
  assert.equal(run(s, 'pass').phase, 'passed');
  s = run(s, 'bid');
  assert.deepEqual([s.phase, s.declarer, s.bidding.value], ['skat', 1, 18]);
  // middlehand passes, dealer bids, forehand passes
  s = run(start, 'pass', 'bid', 'pass');
  assert.deepEqual([s.phase, s.declarer], ['skat', 0]);
});

test('random deals always finish with 120 points', () => {
  const pick = <T,>(x: T[]) => x[Math.floor(Math.random() * x.length)];
  for (let i = 0; i < 300; i++) {
    let s = run(newDeal((i % 3) as Player), 'bid', 'hold', 'pass', 'pass');
    const hand = i % 2 === 0;
    s = apply(s, { t: hand ? 'hand' : 'pickup' });
    const me = s.declarer as Player;
    const game = pick(['D', 'H', 'S', 'C', 'G'] as const);
    s = apply(s, { t: 'declare', contract: { ...plain, game, hand }, discard: hand ? undefined : s.hands[me].slice(0, 2) });
    while (s.phase === 'play') s = apply(s, { t: 'play', card: pick(legalPlays(s)) });
    assert.equal(s.result!.declarerPoints + s.taken[1], 120);
    assert.equal(s.tricks[0] + s.tricks[1], 10);
  }
});

test('null ends with the first trick of the declarer', () => {
  let s = run(newDeal(2), 'pass', 'pass', 'bid'); // forehand is player 0
  s = apply(apply(s, { t: 'hand' }), { t: 'declare', contract: { ...plain, game: 'N', hand: true } });
  while (s.phase === 'play') s = apply(s, { t: 'play', card: legalPlays(s)[0] });
  if (s.tricks[0]) assert.deepEqual([s.tricks[0], s.result!.won], [1, false]);
  else assert.equal(s.trace.length, 30);
});

test('a view never contains hidden cards', () => {
  let s = run(newDeal(2), 'pass', 'pass', 'bid');
  s = apply(s, { t: 'pickup' });
  s = apply(s, { t: 'declare', contract: { ...plain }, discard: s.hands[0].slice(0, 2) });
  const v = viewFor(s, 1);
  assert.deepEqual([v.hand, v.skat, v.open], [s.hands[1], [], []]);
  const text = JSON.stringify(v);
  assert.ok(!text.includes(JSON.stringify(s.hands[0])) && !text.includes(JSON.stringify(s.skat)));
});
