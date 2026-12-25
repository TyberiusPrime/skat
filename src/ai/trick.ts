// How likely does a card win the current trick? The networks only judge the whole game, so deal the
// unseen cards at random, in line with what the player knows, and let the networks finish the trick.

import { type Card, type Contract, fullDeck, group, rankOf, trickWinner } from '../engine/cards.ts';
import { currentTrick, next, type Play, type Player, type View } from '../engine/game.ts';
import { type Nets, openingChance, ratePlays } from './skatzero.ts';

type Random = () => number;

const SKAT = 3;
const JACK = 7;
/** how strongly deals with a good declarer's hand are preferred, fitted to computer play */
const BIDDER = 3;

/** Suit groups each player is known not to have. */
function voids(v: View): Set<number>[] {
  const game = v.contract!.game;
  const result = [new Set<number>(), new Set<number>(), new Set<number>()];
  v.trace.forEach(({ p, c }, i) => {
    const lead = group(v.trace[i - (i % 3)].c, game);
    if (group(c, game) !== lead) result[p].add(lead);
  });
  return result;
}

function unseen(v: View): Card[] {
  const seen = new Set([...v.hand, ...v.skat, ...v.open, ...v.trace.map((x) => x.c)]);
  return fullDeck().filter((c) => !seen.has(c));
}

/** A random deal of all cards: [hand 0, hand 1, hand 2, skat]. */
export function guessHands(v: View, random: Random): Card[][] {
  const game = v.contract!.game;
  const without = voids(v);
  const cards = unseen(v);
  const pickedUp = !v.contract!.hand;
  const fits = (c: Card, place: number) =>
    // nobody discards a jack, except in a null game
    place === SKAT ? !(pickedUp && game !== 'N' && rankOf(c) === JACK) : !without[place].has(group(c, game));
  const room = [0, 1, 2].map((p) => 10 - v.trace.filter((x) => x.p === p).length);
  room[v.me] = 0;
  if (v.open.length) room[v.declarer] = 0;
  room.push(v.skat.length ? 0 : 2);
  for (let attempt = 0; ; attempt++) {
    const strict = attempt < 200;
    const places = room.map(() => [] as Card[]);
    const order = cards
      .map((c) => ({ c, choices: strict ? [0, 1, 2, SKAT].filter((p) => room[p] && fits(c, p)).length : 4, r: random() }))
      .sort((a, b) => a.choices - b.choices || a.r - b.r);
    const complete = order.every(({ c }) => {
      const open = [0, 1, 2, SKAT].flatMap((p) => (!strict || fits(c, p) ? Array<number>(room[p] - places[p].length).fill(p) : []));
      if (!open.length) return false;
      places[open[Math.floor(random() * open.length)]].push(c);
      return true;
    });
    if (!complete) continue;
    places[v.me] = [...v.hand];
    if (v.open.length) places[v.declarer] = [...v.open];
    if (v.skat.length) places[SKAT] = [...v.skat];
    return places;
  }
}

const winnerOf = (plays: Play[], game: Contract): Player => plays[trickWinner(plays.map((x) => x.c), game)].p;

/** The networks play the rest of the trick with these cards. Returns the winner. */
export function finish(nets: Nets, v: View, card: Card, places: Card[][]): Player {
  let trace: Play[] = [...v.trace, { p: v.me, c: card }];
  while (trace.length % 3) {
    const p = next(trace[trace.length - 1].p);
    const solo = p === v.declarer;
    const view: View = {
      ...v,
      me: p,
      hand: places[p],
      skat: solo && !v.contract!.hand ? places[SKAT] : [],
      open: v.contract!.ouvert && !solo ? places[v.declarer].filter((c) => c !== card) : [],
      trace,
    };
    trace = [...trace, { p, c: ratePlays(nets, view)[0].move }];
  }
  return winnerOf(trace.slice(-3), v.contract!.game);
}

/** How good the declarer's cards were before the first trick if the unseen cards lie like this. */
export function declarerStrength(nets: Nets, v: View, places: Card[][]): number {
  const played = v.trace.filter((x) => x.p === v.declarer).map((x) => x.c);
  return openingChance(nets, v, [...places[v.declarer], ...played], places[SKAT]);
}

/**
 * Deals to try. Seen from the defence the declarer does not have just any cards but some worth
 * bidding on, so prefer deals where that is the case.
 */
function likelyHands(nets: Nets, v: View, samples: number, random: Random): Card[][][] {
  if (v.me === v.declarer) return Array.from({ length: samples }, () => guessHands(v, random));
  const guesses = Array.from({ length: 4 * samples }, () => guessHands(v, random));
  const weights = guesses.map((g) => declarerStrength(nets, v, g) ** BIDDER + 1e-9);
  const total = weights.reduce((a, b) => a + b, 0);
  // evenly spaced draws from the weighted list
  const result: Card[][][] = [];
  let sum = 0;
  weights.forEach((w, i) => {
    sum += w;
    while (result.length < samples && ((result.length + 0.5) / samples) * total <= sum) result.push(guesses[i]);
  });
  return result;
}

export interface TrickChance {
  /** share of the tricks that go to the declarer */
  declarer: number;
  /** follows from the cards, not an estimate */
  certain: boolean;
}

/** Who gets the current trick if `v.me` plays `card`? */
export function trickChance(nets: Nets, v: View, card: Card, samples: number, random: Random = Math.random): TrickChance {
  const game = v.contract!.game;
  const table: Play[] = [...currentTrick(v), { p: v.me, c: card }];
  const front = winnerOf(table, game);
  const others = [...unseen(v), ...v.open];
  const beaten = others.some((c) => winnerOf([...table, { p: next(v.me), c }], game) === next(v.me));
  if (table.length === 3 || !beaten) return { declarer: front === v.declarer ? 1 : 0, certain: true };
  let count = 0;
  for (const places of likelyHands(nets, v, samples, random)) if (finish(nets, v, card, places) === v.declarer) count++;
  return { declarer: count / samples, certain: false };
}
