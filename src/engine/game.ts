// Rules of one Skat deal according to the Internationale Skatordnung (ISkO).
// The state is plain JSON so it can be stored after every action.

import { type Card, type Contract, fullDeck, legalCards, matadors, sumPoints, trickWinner } from './cards.ts';

export type Player = 0 | 1 | 2;

export interface Announcement {
  game: Contract;
  hand: boolean;
  ouvert: boolean;
  schneider: boolean; // announced
  schwarz: boolean; // announced
}

export interface Bidding {
  /** the player who names values */
  bidder: Player;
  /** the player who holds or passes */
  holder: Player;
  stage: 0 | 1 | 2; // 2 = everybody else passed without a bid, forehand may still take 18
  awaiting: 'bid' | 'hold';
  value: number;
}

export interface Result {
  won: boolean;
  /** game value incl. all levels, already raised to the bid when overbid */
  value: number;
  declarerPoints: number;
  schneider: boolean;
  schwarz: boolean;
  overbid: boolean;
  matadors: number;
  withTop: boolean;
  multiplier: number;
  /** Seeger-Fabian score of this deal, by player */
  scores: number[];
}

export interface Play {
  p: Player;
  c: Card;
}

export interface GameState {
  phase: 'bid' | 'skat' | 'declare' | 'play' | 'done' | 'passed';
  dealer: Player;
  turn: Player;
  hands: Card[][];
  /** the two face-down cards: dealt skat, later the discard */
  skat: Card[];
  /** the skat as it was dealt, only for looking back; missing in deals saved by older versions */
  dealt?: Card[];
  bidding: Bidding;
  /** highest value each player has named or held, 0 = none */
  bids: number[];
  declarer: Player | -1;
  contract: Announcement | null;
  trace: Play[];
  /** card points taken in tricks: [declarer, defenders] */
  taken: [number, number];
  tricks: [number, number];
  result: Result | null;
}

export type Action =
  | { t: 'bid' }
  | { t: 'hold' }
  | { t: 'pass' }
  | { t: 'hand' }
  | { t: 'pickup' }
  | { t: 'declare'; contract: Announcement; discard?: Card[] }
  | { t: 'play'; card: Card };

export const next = (p: number, by = 1): Player => ((p + by) % 3) as Player;
export const BASE: Record<Contract, number> = { D: 9, H: 10, S: 11, C: 12, G: 24, N: 23 };

export const BID_VALUES: number[] = (() => {
  const values = new Set([23, 35, 46, 59]);
  for (const base of [9, 10, 11, 12]) for (let m = 2; m <= 18; m++) values.add(base * m);
  for (let m = 2; m <= 11; m++) values.add(24 * m);
  return [...values].sort((a, b) => a - b);
})();

export const nextBid = (value: number): number | undefined => BID_VALUES.find((v) => v > value);
export const nullValue = (hand: boolean, ouvert: boolean): number => (ouvert ? (hand ? 59 : 46) : hand ? 35 : 23);

export function newDeal(dealer: Player, random: () => number = Math.random): GameState {
  const deck = fullDeck();
  for (let i = 31; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }
  const middle = next(dealer, 2);
  return {
    phase: 'bid',
    dealer,
    turn: middle,
    hands: [deck.slice(0, 10), deck.slice(10, 20), deck.slice(20, 30)],
    skat: deck.slice(30),
    dealt: deck.slice(30),
    bidding: { bidder: middle, holder: next(dealer), stage: 0, awaiting: 'bid', value: 0 },
    bids: [0, 0, 0],
    declarer: -1,
    contract: null,
    trace: [],
    taken: [0, 0],
    tricks: [0, 0],
    result: null,
  };
}

/** Cards of the current, unfinished trick. */
export const currentTrick = (s: { trace: Play[] }): Play[] => s.trace.slice(s.trace.length - (s.trace.length % 3));

export function legalPlays(s: GameState): Card[] {
  return legalCards(s.hands[s.turn], currentTrick(s)[0]?.c, s.contract!.game);
}

/** Can this contract still satisfy the bid? Null has a fixed value, everything else can grow. */
export function announcementError(a: Announcement, handGame: boolean, bid: number): string | null {
  if (a.hand !== handGame) return 'Handspiel passt nicht zum aufgenommenen Skat.';
  if (a.game === 'N') {
    if (a.schneider || a.schwarz) return 'Beim Null gibt es keine Schneider- oder Schwarz-Ansage.';
    if (nullValue(a.hand, a.ouvert) < bid) return `Dieses Null-Spiel zählt weniger als das Reizgebot ${bid}.`;
    return null;
  }
  if ((a.schneider || a.schwarz || a.ouvert) && !a.hand) return 'Ansagen sind nur beim Handspiel erlaubt.';
  if (a.schwarz && !a.schneider) return 'Schwarz schließt Schneider ein.';
  if (a.ouvert && !a.schwarz) return 'Ouvert schließt Schneider und Schwarz angesagt ein.';
  return null;
}

function fail(message: string): never {
  throw new Error(`Ungültiger Zug: ${message}`);
}

/** Apply an action of the player whose turn it is. Returns a new state. */
export function apply(prev: GameState, action: Action): GameState {
  const s = structuredClone(prev);
  switch (s.phase) {
    case 'bid':
      applyBid(s, action);
      break;
    case 'skat':
      if (action.t === 'pickup') {
        s.hands[s.turn].push(...s.skat);
        s.skat = [];
      } else if (action.t !== 'hand') fail(`${action.t} vor der Skataufnahme`);
      s.phase = 'declare';
      break;
    case 'declare':
      if (action.t !== 'declare') fail(`${action.t} statt Ansage`);
      applyDeclare(s, action.contract, action.discard);
      break;
    case 'play':
      if (action.t !== 'play') fail(`${action.t} während des Spiels`);
      applyPlay(s, action.card);
      break;
    default:
      fail('das Spiel ist beendet');
  }
  return s;
}

function applyBid(s: GameState, action: Action): void {
  const b = s.bidding;
  if (b.awaiting === 'bid') {
    if (action.t === 'bid') {
      const value = nextBid(b.value);
      if (value === undefined) fail('höher geht es nicht');
      b.value = value;
      s.bids[b.bidder] = value;
      if (b.stage === 2) return win(s, b.bidder);
      b.awaiting = 'hold';
      s.turn = b.holder;
      return;
    }
    if (action.t !== 'pass') fail(`${action.t} statt Gebot`);
    if (b.stage === 2) {
      s.phase = 'passed';
      return;
    }
    return advanceBidding(s, b.holder);
  }
  if (action.t === 'hold') {
    s.bids[b.holder] = b.value;
    b.awaiting = 'bid';
    s.turn = b.bidder;
    return;
  }
  if (action.t !== 'pass') fail(`${action.t} statt Antwort`);
  advanceBidding(s, b.bidder);
}

function advanceBidding(s: GameState, survivor: Player): void {
  const b = s.bidding;
  if (b.stage === 0) {
    s.bidding = { bidder: s.dealer, holder: survivor, stage: 1, awaiting: 'bid', value: b.value };
    s.turn = s.dealer;
  } else if (b.value > 0) {
    win(s, survivor);
  } else {
    // nobody has bid: only forehand is left
    s.bidding = { bidder: survivor, holder: survivor, stage: 2, awaiting: 'bid', value: 0 };
    s.turn = survivor;
  }
}

function win(s: GameState, p: Player): void {
  s.declarer = p;
  s.turn = p;
  s.phase = 'skat';
}

function applyDeclare(s: GameState, contract: Announcement, discard: Card[] | undefined): void {
  const hand = s.hands[s.turn];
  const handGame = hand.length === 10;
  const error = announcementError(contract, handGame, s.bidding.value);
  if (error) fail(error);
  if (!handGame) {
    if (!discard || discard.length !== 2 || discard[0] === discard[1] || !discard.every((c) => hand.includes(c))) {
      fail('zwei eigene Karten drücken');
    }
    s.hands[s.turn] = hand.filter((c) => !discard.includes(c));
    s.skat = [...discard];
  }
  s.contract = { ...contract };
  s.phase = 'play';
  s.turn = next(s.dealer);
}

function applyPlay(s: GameState, card: Card): void {
  if (!legalPlays(s).includes(card)) fail('Karte nicht erlaubt');
  const game = s.contract!.game;
  s.hands[s.turn] = s.hands[s.turn].filter((c) => c !== card);
  s.trace.push({ p: s.turn, c: card });
  if (s.trace.length % 3) {
    s.turn = next(s.turn);
    return;
  }
  const trick = s.trace.slice(-3);
  const winner = trick[trickWinner(trick.map((x) => x.c), game)].p;
  const side = winner === s.declarer ? 0 : 1;
  s.taken[side] += sumPoints(trick.map((x) => x.c));
  s.tricks[side]++;
  s.turn = winner;
  const decided = game === 'N' ? s.tricks[0] > 0 : s.contract!.schwarz && s.tricks[1] > 0;
  if (s.trace.length === 30 || decided) finish(s);
}

function finish(s: GameState): void {
  s.phase = 'done';
  s.result = score(s);
}

export function score(s: GameState): Result {
  const a = s.contract!;
  const d = s.declarer as Player;
  const bid = s.bidding.value;
  const declarerPoints = s.taken[0] + sumPoints(s.skat);
  const base = BASE[a.game];
  let won: boolean;
  let value: number;
  let overbid = false;
  let schneider = false;
  let schwarz = false;
  let multiplier = 1;
  let top = { count: 0, withTop: false };

  if (a.game === 'N') {
    won = s.tricks[0] === 0;
    value = nullValue(a.hand, a.ouvert);
  } else {
    const own = [...s.hands[d], ...s.trace.filter((x) => x.p === d).map((x) => x.c), ...s.skat];
    top = matadors(own, a.game);
    const complete = s.trace.length === 30;
    const declarerSchwarz = complete && s.tricks[1] === 0;
    const defenderSchwarz = complete && s.tricks[0] === 0;
    const declarerSchneider = declarerSchwarz || declarerPoints >= 90;
    schwarz = declarerSchwarz || defenderSchwarz;
    schneider = schwarz || declarerSchneider || (complete && declarerPoints <= 30);
    won = declarerPoints >= 61 && (!a.schneider || declarerSchneider) && (!a.schwarz || declarerSchwarz);
    multiplier = top.count + 1 + (a.hand ? 1 : 0);
    // an announced level counts even when it is missed
    multiplier += (schneider || a.schneider ? 1 : 0) + (a.schneider ? 1 : 0);
    multiplier += (schwarz || a.schwarz ? 1 : 0) + (a.schwarz ? 1 : 0) + (a.ouvert ? 1 : 0);
    value = multiplier * base;
    if (value < bid) {
      overbid = true;
      won = false;
      value = Math.ceil(bid / base) * base;
    }
  }
  const scores = [0, 0, 0];
  if (won) scores[d] = value + 50;
  else {
    scores[d] = -2 * value - 50;
    scores[next(d)] = scores[next(d, 2)] = 40;
  }
  return { won, value, declarerPoints, schneider, schwarz, overbid, matadors: top.count, withTop: top.withTop, multiplier, scores };
}

/** Everything player `me` may know. Computer players and hints only ever see this. */
export interface View {
  me: Player;
  phase: GameState['phase'];
  dealer: Player;
  hand: Card[];
  bidValue: number;
  bids: number[];
  declarer: Player | -1;
  contract: Announcement | null;
  /** own discard, only for a declarer who picked up the skat */
  skat: Card[];
  /** the declarer's remaining cards in an open game */
  open: Card[];
  trace: Play[];
  taken: [number, number];
}

export function viewFor(s: GameState, me: Player): View {
  const pickedUp = s.contract !== null && !s.contract.hand;
  return structuredClone({
    me,
    phase: s.phase,
    dealer: s.dealer,
    hand: s.hands[me],
    bidValue: s.bidding.value,
    bids: s.bids,
    declarer: s.declarer,
    contract: s.contract,
    skat: me === s.declarer && pickedUp ? s.skat : [],
    open: s.contract?.ouvert && me !== s.declarer ? s.hands[s.declarer] : [],
    trace: s.trace,
    taken: s.taken,
  });
}
