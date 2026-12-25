import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fullDeck, sortHand } from '../src/engine/cards.ts';
import { apply, type GameState, legalPlays, newDeal, viewFor } from '../src/engine/game.ts';
import { reviewSteps, tricksPlayed } from '../src/ui/review.ts';

/** A deal played with random legal cards. */
function play(game: 'H' | 'N', hand: boolean): { start: GameState; end: GameState } {
  const start = newDeal(0);
  let s = start;
  for (const t of ['pass', 'pass', 'bid', hand ? 'hand' : 'pickup'] as const) s = apply(s, { t });
  const discard = hand ? undefined : s.hands[s.turn].slice(4, 6);
  s = apply(s, { t: 'declare', contract: { game, hand, ouvert: false, schneider: false, schwarz: false }, discard });
  while (s.phase === 'play') {
    const legal = legalPlays(s);
    s = apply(s, { t: 'play', card: legal[Math.floor(Math.random() * legal.length)] });
  }
  return { start, end: s };
}

test('the review starts with the cards as dealt and adds up to the result', () => {
  for (let i = 0; i < 200; i++) {
    const hand = i % 2 === 0;
    const { start, end } = play(i % 5 ? 'H' : 'N', hand);
    const steps = reviewSteps(end);
    assert.equal(steps.length, end.trace.length + (hand ? 1 : 2));
    assert.deepEqual(steps[0].hands.map((h) => sortHand(h, null)), start.hands.map((h) => sortHand(h, null)));
    assert.deepEqual(steps[0].skat, start.skat);
    for (const step of steps) assert.deepEqual([...step.hands.flat(), ...step.skat].sort((a, b) => a - b), fullDeck().sort((a, b) => a - b));
    assert.deepEqual(tricksPlayed(end).at(-1)!.total, [end.result!.declarerPoints, end.taken[1]]);
  }
});

test('the dealt skat stays hidden from the players', () => {
  const s = newDeal(0);
  assert.ok(!('dealt' in viewFor(s, 0)));
});
