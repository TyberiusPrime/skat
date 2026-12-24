// Input encoding for SkatZero, equivalent to skatzero/env/feature_transformations.py.
//
// The networks see the table relative to the declarer (0 = declarer, 1 = next, 2 = the one after)
// and only know diamonds as trump, so for other suit games the trump suit is swapped with diamonds.
// Quirks of the original are kept on purpose: the networks were trained with them.

import { type Card, type Contract, JACK, fullDeck, pointsOf, rankOf, suitOf } from '../engine/cards.ts';
import type { NetName } from './net.ts';

export interface NetInput {
  game: Contract;
  /** 0 = declarer, 1 / 2 = defenders in playing order after the declarer */
  me: 0 | 1 | 2;
  hand: Card[];
  trace: { p: number; c: Card }[]; // p relative to the declarer
  /** cards I know to be in the skat */
  skat: Card[];
  points: [number, number]; // [declarer, defenders] as far as I know
  bids: number[]; // relative to the declarer
  handGame: boolean;
  ouvert: boolean;
  open: Card[];
  /** relative position of forehand */
  forehand: number;
}

type Slots = (c: Card) => number;

const swapSuit = (c: Card, trump: number): Card => {
  if (rankOf(c) === JACK) return c;
  if (suitOf(c) === trump) return rankOf(c);
  if (suitOf(c) === 0) return trump * 8 + rankOf(c);
  return c;
};

/** What a bid tells about suit (0..3, 4 = null) and number of jacks. */
export function readBid(value: number): { suit: number; jacks: number } | null {
  const suitBids = [[18, 27, 45], [20, 30, 40, 50], [22, 33, 44, 55], [24, 36, 48, 60]];
  for (let s = 0; s < 4; s++) {
    if (suitBids[s].includes(value)) return { suit: s, jacks: value === 18 ? 0 : value / (9 + s) - 1 };
  }
  return [23, 35, 46, 59].includes(value) ? { suit: 4, jacks: 0 } : null;
}

class Writer {
  data: Uint8Array;
  at = 0;
  constructor(size: number) {
    this.data = new Uint8Array(size);
  }
  cards(cards: Card[], slot: Slots) {
    for (const c of cards) this.data[this.at + slot(c)] = 1;
    this.at += 32;
  }
  raw(slots: Iterable<number>) {
    for (const s of slots) this.data[this.at + s] = 1;
    this.at += 32;
  }
  oneHot(index: number, size: number) {
    if (index >= 0) this.data[this.at + Math.min(index, size - 1)] = 1;
    this.at += size;
  }
  flag(on: boolean) {
    this.oneHot(on ? 0 : -1, 1);
  }
}

export interface Encoded {
  net: NetName;
  obs: Uint8Array;
  history: Uint8Array;
  slot: Slots;
}

export function encode(input: NetInput, obsSizes: Record<NetName, number>): Encoded {
  const trumpSuit = 'DHSC'.indexOf(input.game);
  const isNull = input.game === 'N';
  const isSuit = trumpSuit >= 0;
  const norm = (c: Card) => (isSuit ? swapSuit(c, trumpSuit) : c);
  const hand = input.hand.map(norm);
  const skat = input.skat.map(norm);
  const trace = input.trace.map(({ p, c }) => ({ p, c: norm(c) }));
  const gone = new Set([...hand, ...skat, ...trace.map((x) => x.c)]);
  const others = fullDeck().filter((c) => !gone.has(c));
  const drueck = hand.length === 12;

  // Side suits are ordered by how many cards I hold, so equivalent hands look the same.
  const inSuit = (cards: Card[], s: number) => cards.filter((c) => suitOf(c) === s && (isNull || rankOf(c) !== JACK)).length;
  const weight = [0, 1, 2, 3].map((s) => {
    const base = inSuit(hand, s) * 100 - inSuit(others, s) * 10;
    if (isNull) return base - (hand.includes(s * 8) ? 1 : 0);
    if (isSuit && s === 0) return 10000;
    return base + (hand.includes(s * 8 + 6) ? 1 : 0);
  });
  const order = [0, 1, 2, 3].sort((a, b) => weight[b] - weight[a]); // stable, like Python's sorted
  const row = [0, 1, 2, 3].map((s) => order.indexOf(s));
  const slot: Slots = (c) => (rankOf(c) === JACK && !isNull ? (3 - suitOf(c)) * 8 + JACK : row[suitOf(c)] * 8 + rankOf(c));

  const isTrump = (c: Card) => rankOf(c) === JACK || (isSuit && suitOf(c) === 0);
  const played = (p: number) => trace.filter((x) => x.p === p).map((x) => x.c);

  /** Slots a player cannot hold any more because they failed to follow suit. */
  const missing = (p: number): Set<number> => {
    const out = new Set<number>();
    let own = -1;
    let lead = -1;
    trace.forEach((x, i) => {
      if (x.p === p) own = x.c;
      if (i % 3 === 0) lead = x.c;
      if (!(i % 3 === 2 || (i % 3 === 1 && i === trace.length - 1)) || own < 0) return;
      if (suitOf(own) === suitOf(lead) || (!isNull && isTrump(own) && isTrump(lead))) return;
      if (!isNull && isTrump(lead)) {
        if (isSuit) for (let r = 0; r < 7; r++) out.add(row[0] * 8 + r);
        for (let s = 0; s < 4; s++) out.add(s * 8 + JACK);
      } else {
        for (let r = 0; r < (isNull ? 8 : 7); r++) out.add(row[suitOf(lead)] * 8 + r);
      }
    });
    return out;
  };

  const bidSuit = (p: number) => {
    const info = readBid(input.bids[p]);
    if (!info) return -1;
    if (info.suit === 4) return 4;
    const s = !isSuit ? info.suit : info.suit === trumpSuit ? 0 : info.suit === 0 ? trumpSuit : info.suit;
    return row[s];
  };
  const bidJacks = (p: number) => readBid(input.bids[p])?.jacks ?? 0;

  const net = `${isSuit ? 'D' : input.game}_${input.me}` as NetName;
  const w = new Writer(obsSizes[net]);
  const trick = trace.slice(trace.length - (trace.length % 3)).map((x) => x.c);
  w.cards(hand, slot);
  w.cards(others, slot);
  w.cards(trick.slice(0, 1), slot);
  w.cards(trick.slice(1, 2), slot);
  if (input.me === 0) {
    w.cards(input.handGame ? [] : skat, slot);
    w.raw(missing(1));
    w.cards(played(1), slot);
    w.raw(missing(2));
    w.cards(played(2), slot);
    const position = () => {
      w.flag(drueck);
      w.oneHot(drueck ? input.forehand : -1, 3);
    };
    if (!isNull) {
      w.oneHot(input.points[0], 121);
      w.oneHot(input.points[1], 121);
      position();
    }
    w.oneHot(bidSuit(1), 5);
    w.oneHot(bidSuit(2), 5);
    w.oneHot(bidJacks(1), 5);
    w.oneHot(bidJacks(2), 5);
    w.flag(input.handGame);
    if (isNull) {
      w.flag(input.ouvert);
      position();
    }
  } else {
    const mate = 3 - input.me;
    w.raw(missing(0));
    w.cards(played(0), slot);
    w.raw(missing(mate));
    w.cards(played(mate), slot);
    w.cards(played(0).slice(-1), slot);
    w.cards(played(mate).slice(-1), slot);
    if (isNull) w.cards(input.ouvert ? input.open.map(norm) : [], slot);
    else {
      w.oneHot(input.points[1], 121);
      w.oneHot(input.points[0], 121);
    }
    w.oneHot(bidSuit(mate), 5);
    w.oneHot(bidJacks(mate), 5);
    w.flag(input.handGame);
    if (isNull) w.flag(input.ouvert);
  }
  if (w.at !== w.data.length) throw new Error(`Merkmale: ${w.at} statt ${w.data.length}`);

  // History: 30 plays of 3 + 32, right-aligned to complete tricks.
  const steps: { p: number; c: Card | null }[] = [...trace];
  if (trace.length % 3 === 1) steps.push({ p: input.me, c: null }, { p: (input.me + 1) % 3, c: null });
  if (trace.length % 3 === 2) steps.push({ p: input.me, c: null });
  const history = new Uint8Array(1050);
  steps.forEach(({ p, c }, i) => {
    const at = (30 - steps.length + i) * 35;
    history[at + p] = 1;
    if (c !== null) history[at + 3 + slot(c)] = 1;
  });

  return { net, obs: w.data, history, slot: (c) => slot(norm(c)) };
}

/** Card points as SkatZero counts them: only the declarer who picked up the skat knows its points. */
export const knownPoints = (taken: [number, number], skat: Card[]): [number, number] => [
  taken[0] + skat.reduce((s, c) => s + pointsOf(c), 0),
  taken[1],
];
