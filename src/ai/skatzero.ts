// The computer player: SkatZero's networks for discarding and card play, and its bidding method
// (try many possible skats, take the value of the best game). Works on a View, so it cannot peek.

import { type Card, type Contract, fullDeck, group, interchangeable, legalCards, matadors, rankOf, trickWinner } from '../engine/cards.ts';
import { type Announcement, BASE, BID_VALUES, currentTrick, next, nullValue, type Player, type View } from '../engine/game.ts';
import { encode, knownPoints, type NetInput } from './features.ts';
import { evaluate, OBS_SIZE, type Net, type NetName } from './net.ts';
import outcomes from './outcomes.json' with { type: 'json' };

export type Nets = Record<NetName, Net>;
export type Level = 'leicht' | 'mittel' | 'schwer';

interface LevelSettings {
  /** how far (in game points of the declarer) a move may typically fall short of the best one */
  temperature: number;
  /** spread of the misjudgement when bidding */
  bidNoise: number;
  /** skats tried while bidding */
  skats: number;
}

export const LEVELS: Record<Level, LevelSettings> = {
  leicht: { temperature: 28, bidNoise: 25, skats: 12 },
  mittel: { temperature: 16, bidNoise: 14, skats: 20 },
  schwer: { temperature: 0, bidNoise: 0, skats: 40 },
};

/** A game as considered while bidding. */
export interface GameChoice {
  game: Contract;
  ouvert: boolean;
}

export const CHOICES: GameChoice[] = [
  { game: 'C', ouvert: false },
  { game: 'S', ouvert: false },
  { game: 'H', ouvert: false },
  { game: 'D', ouvert: false },
  { game: 'G', ouvert: false },
  { game: 'N', ouvert: false },
  { game: 'N', ouvert: true },
];

type Random = () => number;

function gaussian(random: Random): number {
  return Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(2 * Math.PI * random());
}

/** Index of the chosen value: the best one, or with temperature a slightly worse one now and then. */
export function choose(values: number[], temperature: number, random: Random): number {
  const best = Math.max(...values);
  if (temperature <= 0) return values.indexOf(best);
  const weights = values.map((v) => Math.exp((v - best) / temperature));
  let r = random() * weights.reduce((a, b) => a + b, 0);
  for (let i = 0; i < weights.length; i++) if ((r -= weights[i]) < 0) return i;
  return values.indexOf(best);
}

// ---------------------------------------------------------------------------
// Values and probabilities

type Outcome = keyof typeof outcomes;
const REWARDS: Record<Outcome, number[]> = {
  // declarer schwarz, declarer schneider, lost, won, schneider, schwarz
  D: [-170, -150, -130, 70, 80, 90],
  DH: [-190, -170, -150, 80, 90, 100],
  G: [-282, -234, -186, 98, 122, 146],
  GH: [-330, -282, -234, 122, 146, 170],
};

const outcomeKey = (game: Contract, hand: boolean): Outcome => `${game === 'G' ? 'G' : 'D'}${hand ? 'H' : ''}`;

/** Probabilities of the six outcomes for a declarer value, interpolated in SkatZero's tables. */
function distribution(key: Outcome, value: number): number[] {
  const { values, dists } = outcomes[key];
  const reward = REWARDS[key];
  const xs = [reward[0] - 2, ...values, reward[5] + 2];
  const ys = [[1, 0, 0, 0, 0, 0], ...dists, [0, 0, 0, 0, 0, 1]];
  if (value <= xs[0]) return ys[0];
  for (let i = 1; i < xs.length; i++) {
    if (value > xs[i]) continue;
    const f = (value - xs[i - 1]) / (xs[i] - xs[i - 1]);
    return ys[i].map((y, k) => ys[i - 1][k] * (1 - f) + y * f);
  }
  return ys[ys.length - 1];
}

/** Estimated chance that the declarer wins, given the declarer's expected value. */
export function winChance(game: Contract, hand: boolean, ouvert: boolean, value: number): number {
  let p: number;
  if (game === 'N') {
    const v = nullValue(hand, ouvert);
    p = (value + 2 * v + 90) / (3 * v + 140);
  } else {
    const d = distribution(outcomeKey(game, hand), value);
    p = d[3] + d[4] + d[5];
  }
  return Math.min(1, Math.max(0, p));
}

/**
 * SkatZero's tables describe the declarer at the first card. Seen from the defence they are too
 * optimistic for the defenders, so correct the declarer's chance by a logistic fit to 1000 deals of
 * computer play. `progress` is the share of the 30 cards already played.
 */
function seenByDefence(declarerChance: number, progress: number): number {
  const p = Math.min(0.99, Math.max(0.01, declarerChance));
  const x = Math.log(p / (1 - p));
  return 1 / (1 + Math.exp(-(1.102 + 0.502 * x - 0.865 * progress + 0.78 * x * progress)));
}

/** Expected value of a game for a given bid: a high bid may force schneider or make it unwinnable. */
function valueForBid(cards: Card[], choice: GameChoice, hand: boolean, value: number, bid: number): number {
  if (choice.game === 'N') {
    const v = nullValue(hand, choice.ouvert);
    return bid <= v ? value : -2 * v - 90;
  }
  const key = outcomeKey(choice.game, hand);
  const levels = matadors(cards, choice.game).count + 1 + (hand ? 1 : 0);
  const base = BASE[choice.game];
  if (bid <= levels * base) return value;
  const reward = [...REWARDS[key]];
  if (bid > (levels + 2) * base) return reward[0];
  reward[3] = -130;
  if (bid > (levels + 1) * base) reward[4] = -130;
  return distribution(key, value).reduce((s, p, i) => s + p * reward[i], 0);
}

// ---------------------------------------------------------------------------
// Card play

export interface Rated<T> {
  move: T;
  /** expected Seeger-Fabian points of the declarer; defenders want it low */
  value: number;
  /** estimated chance that *my* side wins */
  chance: number;
}

const relative = (p: number, declarer: number): 0 | 1 | 2 => ((p - declarer + 3) % 3) as 0 | 1 | 2;

function playInput(v: View): NetInput {
  const d = v.declarer as Player;
  const a = v.contract!;
  return {
    game: a.game,
    me: relative(v.me, d),
    hand: v.hand,
    trace: v.trace.map(({ p, c }) => ({ p: relative(p, d), c })),
    skat: v.skat,
    points: knownPoints(v.taken, v.skat),
    bids: [0, 1, 2].map((i) => v.bids[next(d, i)]),
    handGame: a.hand,
    ouvert: a.game === 'N' && a.ouvert,
    open: v.open,
    forehand: relative(next(v.dealer), d),
  };
}

function rate(nets: Nets, input: NetInput, actions: Card[][]): number[] {
  const e = encode(input, OBS_SIZE);
  return evaluate(nets[e.net], e.obs, e.history, actions.map((cards) => cards.map(e.slot)));
}

/** The declarer's winning chance before the first card, given the ten cards in hand and the skat. */
export function openingChance(nets: Nets, v: View, hand: Card[], skat: Card[]): number {
  const { game, hand: handGame, ouvert } = v.contract!;
  const start: View = { ...v, me: v.declarer as Player, hand, skat: handGame ? [] : skat, open: [], trace: [], taken: [0, 0] };
  const values = rate(nets, playInput(start), hand.map((c) => [c]));
  return winChance(game, handGame, ouvert, Math.max(...values));
}

/** Cards closer together than this are shown as equally good. */
export const EQUAL = 1.5;

/**
 * SkatZero only cares about winning, schneider and schwarz. Where that is settled it plays any card,
 * even a ten into a lost trick. Replace `chosen` by a more sensible card of the same suit. Wider
 * rules (saving points across suits) were tried and cost playing strength.
 */
function economical(v: View, rated: Rated<Card>[], chosen: Rated<Card>): Rated<Card> {
  const game = v.contract!.game;
  const suit = group(chosen.move, game);
  if (game === 'N' || suit === 4) return chosen;
  const table = currentTrick(v);
  const ours = (c: Card) => {
    const plays = [...table, { p: v.me, c }];
    const winner = plays[trickWinner(plays.map((x) => x.c), game)].p;
    return (winner === v.declarer) === (v.me === v.declarer);
  };
  const last = table.length === 2;
  const lost = last && !ours(chosen.move);
  const decided = chosen.chance > 0.985 || chosen.chance < 0.015;
  const options = rated.filter((r) => {
    if (group(r.move, game) !== suit) return false;
    // into a lost trick the lowest card is always right, otherwise only swap equals in a decided game
    if (lost) return !ours(r.move);
    return r === chosen || (decided && Math.abs(r.value - chosen.value) < EQUAL && (!last || ours(r.move)));
  });
  const rank = (r: Rated<Card>) => (last && !lost ? -rankOf(r.move) : rankOf(r.move));
  return options.reduce((a, b) => (rank(b) < rank(a) ? b : a), chosen);
}

/** All legal cards, the recommended one first, then by value. */
export function ratePlays(nets: Nets, v: View): Rated<Card>[] {
  const a = v.contract!;
  const legal = legalCards(v.hand, currentTrick(v)[0]?.c, a.game);
  const defender = v.me !== v.declarer;
  // defenders were trained on -1/4 of the declarer's points
  const scale = defender ? -4 : 1;
  const rated = rate(nets, playInput(v), legal.map((c) => [c]))
    .map((raw, i) => {
      const value = raw * scale;
      const chance = winChance(a.game, a.hand, a.ouvert, value);
      if (!defender) return { move: legal[i], value, chance };
      return { move: legal[i], value, chance: 1 - (a.game === 'N' ? chance : seenByDefence(chance, v.trace.length / 30)) };
    })
    .sort((x, y) => (defender ? x.value - y.value : y.value - x.value));
  const first = economical(v, rated, rated[0]);
  return [first, ...rated.filter((r) => r !== first)];
}

/** For suggestions: cards that do the same job get the same rating, whatever the networks think. */
export function equalise(v: View, rated: Rated<Card>[]): Rated<Card>[] {
  // the cards of the current trick still count, it matters which of them is beaten
  const past = v.trace.slice(0, v.trace.length - (v.trace.length % 3)).map((x) => x.c);
  const gone = new Set([...v.hand, ...v.skat, ...past]);
  return rated.map((r) => {
    const { value, chance } = rated.find((x) => interchangeable(x.move, r.move, v.contract!.game, gone))!;
    return { ...r, value, chance };
  });
}

export function choosePlay(nets: Nets, v: View, level: Level, random: Random = Math.random): Card {
  const rated = ratePlays(nets, v);
  const sign = v.me === v.declarer ? 1 : -1;
  const { temperature } = LEVELS[level];
  if (!temperature) return rated[0].move;
  return economical(v, rated, rated[choose(rated.map((r) => sign * r.value), temperature, random)]).move;
}

// ---------------------------------------------------------------------------
// Bidding and announcing

function declarerInput(v: View, choice: GameChoice, hand: Card[], handGame: boolean): NetInput {
  return {
    game: choice.game,
    me: 0,
    hand,
    trace: [],
    skat: [],
    points: [0, 0],
    bids: [0, v.bids[next(v.me)], v.bids[next(v.me, 2)]],
    handGame,
    ouvert: choice.ouvert,
    open: [],
    forehand: relative(next(v.dealer), v.me),
  };
}

const pairs = (cards: Card[]): Card[][] => cards.flatMap((a, i) => cards.slice(i + 1).map((b) => [a, b]));
const mean = (x: number[]) => x.reduce((a, b) => a + b, 0) / x.length;

/** Value of a hand game. If somebody else leads, average over their possible first cards. */
function handValue(nets: Nets, v: View, choice: GameChoice): number {
  const input = declarerInput(v, choice, v.hand, true);
  const best = (i: NetInput) =>
    Math.max(...rate(nets, i, legalCards(i.hand, i.trace[0]?.c, i.game).map((c) => [c])));
  if (input.forehand === 0) return best(input);
  const unseen = fullDeck().filter((c) => !v.hand.includes(c));
  const values = unseen.map((c) => best({ ...input, trace: [{ p: 2, c }] })).sort((a, b) => a - b);
  // Middlehand is judged by the worst leads as in the original. Rearhand by the average: the original
  // takes the friendliest leads there and bids 72 on hands that are worth 30.
  return input.forehand === 2 ? mean(values.slice(0, 5)) : mean(values);
}

interface Discard {
  cards: Card[];
  value: number;
}

function rateDiscards(nets: Nets, v: View, choice: GameChoice, twelve: Card[]): Discard[] {
  const options = pairs(twelve);
  const values = rate(nets, declarerInput(v, choice, twelve, false), options);
  return options.map((cards, i) => ({ cards, value: values[i] }));
}

function shuffled<T>(items: T[], random: Random): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

export interface Prospects {
  /** highest value worth bidding, 0 = pass */
  limit: number;
  /** best game with the skat, and how often it was the best one */
  favourite: GameChoice;
  /** expected value when picking up the skat, per entry of BID_VALUES */
  pickup: number[];
  /** the same for the best hand game */
  hand: { choice: GameChoice; values: number[] }[];
}

// Bid discounts of the original: opponents who bid higher tend to hold the missing cards.
function penalty(choice: GameChoice, hand: boolean, bid: number): number {
  if (choice.game === 'N' || bid <= 18) return 0;
  const p = choice.game === 'G' ? (hand ? 60 : 40) : hand ? 30 : 15;
  return choice.game === 'G' && !hand && bid > 24 ? p * 1.5 : p;
}

const THRESHOLD = -5;
const HOPELESS = -90;

export function prospects(nets: Nets, v: View, skats: number, random: Random = Math.random, bidding = true): Prospects {
  const unseen = fullDeck().filter((c) => !v.hand.includes(c));
  const samples = shuffled(pairs(unseen), random).slice(0, skats);
  const discount = (choice: GameChoice, hand: boolean, bid: number) => (bidding ? penalty(choice, hand, bid) : 0);

  const handValues = CHOICES.map((choice) => handValue(nets, v, choice));
  const hand = CHOICES.map((choice, i) => ({
    choice,
    values: BID_VALUES.map(
      (bid) => mean(samples.map((s) => valueForBid([...v.hand, ...s], choice, true, handValues[i], bid))) - discount(choice, true, bid),
    ),
  }));

  const pickup = BID_VALUES.map(() => 0);
  const favourites = CHOICES.map(() => 0);
  const history: number[][] = CHOICES.map(() => []);
  for (const skat of samples) {
    const twelve = [...skat, ...v.hand];
    const perGame = CHOICES.map((choice, g) => {
      // after a few skats, stop working on games that would clearly be lost
      if (history[g].length >= 5 && mean(history[g]) < HOPELESS) return BID_VALUES.map(() => HOPELESS);
      const value = Math.max(...rateDiscards(nets, v, choice, twelve).map((d) => d.value));
      history[g].push(value);
      return BID_VALUES.map((bid) => valueForBid(twelve, choice, false, value, bid) - discount(choice, false, bid));
    });
    favourites[choose(perGame.map((x) => x[0]), 0, random)]++;
    BID_VALUES.forEach((_, i) => (pickup[i] += Math.max(...perGame.map((x) => x[i])) / samples.length));
  }

  const limitOf = (values: number[]) =>
    BID_VALUES.filter((bid, i) => values[i] > THRESHOLD + 10 || (values[i] > THRESHOLD && bid < 27)).pop() ?? 0;
  const bestHand = BID_VALUES.map((_, i) => Math.max(...hand.map((h) => h.values[i])));
  return {
    limit: Math.max(limitOf(pickup), limitOf(bestHand)),
    favourite: CHOICES[favourites.indexOf(Math.max(...favourites))],
    pickup,
    hand,
  };
}

export function bidLimit(nets: Nets, v: View, level: Level, random: Random = Math.random): number {
  const { skats, bidNoise } = LEVELS[level];
  const p = prospects(nets, v, skats, random);
  if (!bidNoise) return p.limit;
  const shift = gaussian(random) * bidNoise;
  const values = p.pickup.map((x, i) => Math.max(x, ...p.hand.map((h) => h.values[i])) + shift);
  return BID_VALUES.filter((bid, i) => values[i] > THRESHOLD + 10 || (values[i] > THRESHOLD && bid < 27)).pop() ?? 0;
}

export interface HandAdvice {
  hand: boolean;
  choice: GameChoice;
  handValue: number;
  pickupValue: number;
}

/** Pick up the skat, or play a hand game? */
export function handOrSkat(nets: Nets, v: View, skats: number, random: Random = Math.random): HandAdvice {
  const p = prospects(nets, v, skats, random, false);
  const i = BID_VALUES.indexOf(v.bidValue);
  const best = p.hand.reduce((a, b) => (b.values[i] > a.values[i] ? b : a));
  const pickupValue = p.pickup[i];
  const hand = best.values[i] >= pickupValue;
  return { hand, choice: hand ? best.choice : p.favourite, handValue: best.values[i], pickupValue };
}

export interface GameAdvice {
  choice: GameChoice;
  discard: Card[];
  value: number;
  chance: number;
}

/** With the skat in hand: the best discard for every game, best game first. */
export function rateGames(nets: Nets, v: View): GameAdvice[] {
  return CHOICES.map((choice) => {
    const best = rateDiscards(nets, v, choice, v.hand).reduce((a, b) => (b.value > a.value ? b : a));
    const value = valueForBid(v.hand, choice, false, best.value, v.bidValue);
    const chance = value === best.value ? winChance(choice.game, false, choice.ouvert, value) : 0;
    return { choice, discard: best.cards, value, chance };
  }).sort((a, b) => b.value - a.value);
}

export const announce = (choice: GameChoice, hand: boolean): Announcement => ({
  ...choice,
  hand,
  schneider: false,
  schwarz: false,
});

export function chooseGame(nets: Nets, v: View, level: Level, random: Random = Math.random): { contract: Announcement; discard: Card[] } {
  // an overbid null cannot be announced at all
  const games = rateGames(nets, v).filter((g) => g.choice.game !== 'N' || nullValue(false, g.choice.ouvert) >= v.bidValue);
  const { choice } = games[choose(games.map((g) => g.value), LEVELS[level].temperature / 3, random)];
  const discards = rateDiscards(nets, v, choice, v.hand);
  // 66 discards: many small mistakes add up, so keep the spread smaller than in card play
  const { cards } = discards[choose(discards.map((d) => d.value), LEVELS[level].temperature / 4, random)];
  return { contract: announce(choice, false), discard: cards };
}

