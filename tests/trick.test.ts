import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { OBS_SIZE, parseNet, type NetName } from '../src/ai/net.ts';
import type { Nets } from '../src/ai/skatzero.ts';
import { guessHands, trickChance } from '../src/ai/trick.ts';
import { cardFromCode, fullDeck, group } from '../src/engine/cards.ts';
import { apply, legalPlays, newDeal, viewFor, type Player, type View } from '../src/engine/game.ts';

const nets = Object.fromEntries(
  (Object.keys(OBS_SIZE) as NetName[]).map((n) => {
    const f = readFileSync(new URL(`../public/models/${n}.bin`, import.meta.url));
    return [n, parseNet(n, f.buffer.slice(f.byteOffset, f.byteOffset + f.byteLength) as ArrayBuffer)];
  }),
) as Nets;
const cards = (text: string) => text.split(' ').map(cardFromCode);
const view = (v: Partial<View>): View => ({
  me: 0, phase: 'play', dealer: 2, hand: [], bidValue: 18, bids: [18, 0, 0], declarer: 0,
  contract: { game: 'D', hand: false, ouvert: false, schneider: false, schwarz: false }, skat: cards('H7 H8'), open: [], trace: [], taken: [0, 0], ...v,
});

test('tricks that are decided by the cards are called certain', () => {
  const hand = cards('CJ SJ DK DQ D9 D8 CQ ST C8 SA');
  assert.deepEqual(trickChance(nets, view({ hand }), cardFromCode('SJ'), 10), { declarer: 1, certain: true });
  const lost = view({ dealer: 0, hand: cards('C8 H9'), trace: [{ p: 1, c: cardFromCode('CA') }, { p: 2, c: cardFromCode('C9') }] });
  assert.deepEqual(trickChance(nets, lost, cardFromCode('C8'), 10), { declarer: 0, certain: true });
  const low = trickChance(nets, view({ hand }), cardFromCode('D8'), 40);
  assert.equal(low.certain, false);
  assert.ok(low.declarer < 0.2, String(low.declarer));
});

test('guessed hands agree with everything the player knows', () => {
  // the discards here are not sensible and often contain jacks
  for (let i = 0; i < 60; i++) {
    let s = newDeal((i % 3) as Player);
    for (const t of ['pass', 'pass', 'bid', i % 2 ? 'hand' : 'pickup'] as const) s = apply(s, { t });
    const game = i % 4 < 2 ? 'S' : 'N';
    s = apply(s, { t: 'declare', contract: { game, hand: i % 2 === 1, ouvert: i % 4 === 2, schneider: false, schwarz: false }, discard: i % 2 ? undefined : s.hands[s.turn].slice(0, 2) });
    while (s.phase === 'play') {
      const v = viewFor(s, s.turn);
      const guess = guessHands(v, Math.random);
      const all = [...guess.flat(), ...s.trace.map((x) => x.c)].sort((a, b) => a - b);
      assert.deepEqual(all, fullDeck().sort((a, b) => a - b));
      assert.deepEqual(guess[v.me], v.hand);
      assert.deepEqual(guess.slice(0, 3).map((h) => h.length), s.hands.map((h) => h.length));
      if (v.open.length) assert.deepEqual(guess[s.declarer], v.open);
      if (v.skat.length) assert.deepEqual(guess[3], v.skat);
      s.trace.forEach(({ p, c }, k) => {
        const lead = group(s.trace[k - (k % 3)].c, game);
        if (p !== v.me && group(c, game) !== lead) assert.ok(!guess[p].some((x) => group(x, game) === lead));
      });
      s = apply(s, { t: 'play', card: legalPlays(s)[Math.floor(Math.random() * legalPlays(s).length)] });
    }
  }
});
