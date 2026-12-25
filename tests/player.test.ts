import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { OBS_SIZE, parseNet, type NetName } from '../src/ai/net.ts';
import { decide, type Memory } from '../src/ai/player.ts';
import { equalise, prospects, ratePlays, type Level, type Nets } from '../src/ai/skatzero.ts';
import { cardFromCode } from '../src/engine/cards.ts';
import { apply, newDeal, viewFor, type Player, type View } from '../src/engine/game.ts';

const nets = Object.fromEntries(
  (Object.keys(OBS_SIZE) as NetName[]).map((n) => {
    const f = readFileSync(new URL(`../public/models/${n}.bin`, import.meta.url));
    return [n, parseNet(n, f.buffer.slice(f.byteOffset, f.byteOffset + f.byteLength) as ArrayBuffer)];
  }),
) as Nets;
const cards = (text: string) => text.split(' ').map(cardFromCode);
const view = (v: Partial<View>): View => ({
  me: 0, phase: 'play', dealer: 2, hand: [], bidValue: 18, bids: [0, 0, 18], declarer: -1,
  contract: null, skat: [], open: [], trace: [], taken: [0, 0], ...v,
});

test('an unbeatable null ouvert leaves the defenders without a chance', () => {
  const v = view({
    declarer: 1,
    contract: { game: 'N', hand: false, ouvert: true, schneider: false, schwarz: false },
    hand: cards('CA CK CT SA SK HA HK DA DK DJ'),
    open: cards('C7 C8 S7 S8 S9 H7 H8 H9 D7 D8'),
  });
  assert.ok(ratePlays(nets, v)[0].chance < 0.05);
});

test('strong hands are bid, weak ones are passed', () => {
  const limit = (hand: string) => prospects(nets, view({ phase: 'bid', bidValue: 0, bids: [0, 0, 0], hand: cards(hand) }), 20).limit;
  assert.ok(limit('CJ SJ HJ CA CT CK CQ SA ST HA') >= 48);
  assert.equal(limit('DK HK C7 D9 CK H9 S9 CQ ST H8'), 0);
});

test('every level plays complete deals by the rules', () => {
  for (const level of ['leicht', 'mittel', 'schwer'] as Level[]) {
    for (let i = 0; i < 3; i++) {
      let s = newDeal(i as Player);
      const memory: Memory[] = [{}, {}, {}];
      while (s.phase !== 'done' && s.phase !== 'passed') {
        s = apply(s, decide(nets, viewFor(s, s.turn), s.bidding.awaiting, level, memory[s.turn])); // throws on illegal moves
      }
    }
  }
});

test('no ten is wasted on a lost trick when a lower card will do', () => {
  // third hand, the declarer (1) is ahead with the ace: queen, not ten
  for (const taken of [[0, 0], [70, 10], [10, 70]] as [number, number][]) {
    const v = view({
      declarer: 1, taken,
      contract: { game: 'H', hand: false, ouvert: false, schneider: false, schwarz: false },
      hand: cards('DT DQ CK C8 S9'),
      trace: [{ p: 1, c: cardFromCode('DA') }, { p: 2, c: cardFromCode('D7') }],
    });
    assert.equal(ratePlays(nets, v)[0].move, cardFromCode('DQ'));
  }
});

test('cards that do the same job are rated the same', () => {
  const contract = { game: 'D', hand: false, ouvert: false, schneider: false, schwarz: false } as const;
  const v = view({ declarer: 0, contract, hand: cards('CJ SJ DK DQ D9 D8 CQ ST'), skat: cards('H7 H8') });
  const trace = cards('S7 S8 S9 CA C7 C8').map((c, i) => ({ p: (i % 3) as Player, c }));
  const value = (extra: Partial<View>) => {
    const w = { ...v, trace, ...extra };
    const rated = equalise(w, ratePlays(nets, w));
    return (code: string) => rated.find((r) => r.move === cardFromCode(code))!.value;
  };
  const a = value({});
  assert.equal(a('CJ'), a('SJ'));
  assert.equal(a('D9'), a('D8'));
  assert.notEqual(a('DK'), a('DQ')); // different points
  assert.notEqual(a('DQ'), a('D9'));
  const hand = cards('CJ HJ DK DQ D9 D8 CQ ST');
  const b = value({ hand });
  assert.notEqual(b('CJ'), b('HJ')); // the jack of spades is still out
  const c = value({ hand, trace: [...trace, ...cards('DA SJ DT').map((x, i) => ({ p: i as Player, c: x }))] });
  assert.equal(c('CJ'), c('HJ'));
});

test('the dealer is not talked into a hand game by hoping for friendly leads', () => {
  const v = view({ phase: 'bid', dealer: 0, bidValue: 0, bids: [0, 0, 0], hand: cards('HJ DJ HA HT H9 H7 SA S9 DK D8') });
  const { limit } = prospects(nets, v, 40);
  assert.ok(limit >= 18 && limit <= 40, String(limit));
});
