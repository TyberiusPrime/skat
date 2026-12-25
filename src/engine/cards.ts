// A card is a number 0..31: suit * 8 + rank.
// Suits: 0 = Karo, 1 = Herz, 2 = Pik, 3 = Kreuz. Ranks: 7 8 9 D K 10 A B.

export type Card = number;
export type Suit = 0 | 1 | 2 | 3;
export type Contract = 'D' | 'H' | 'S' | 'C' | 'G' | 'N';

export const SUITS = 'DHSC';
export const RANKS = '789QKTAJ';
export const JACK = 7;

const POINTS = [0, 0, 0, 3, 4, 10, 11, 2];
const NULL_ORDER = [0, 1, 2, 5, 6, 3, 7, 4];

export const suitOf = (c: Card): Suit => (c >> 3) as Suit;
export const rankOf = (c: Card): number => c & 7;
export const pointsOf = (c: Card): number => POINTS[c & 7];
export const sumPoints = (cards: readonly Card[]): number => cards.reduce((s, c) => s + pointsOf(c), 0);
export const cardFromCode = (code: string): Card => SUITS.indexOf(code[0]) * 8 + RANKS.indexOf(code[1]);
export const codeOf = (c: Card): string => SUITS[suitOf(c)] + RANKS[rankOf(c)];

export const fullDeck = (): Card[] => Array.from({ length: 32 }, (_, i) => i);

/** 0..3 = side suit, 4 = trump. This is what has to be followed. */
export function group(c: Card, game: Contract): number {
  if (game === 'N') return suitOf(c);
  if (rankOf(c) === JACK) return 4;
  return SUITS[suitOf(c)] === game ? 4 : suitOf(c);
}

function strength(c: Card, game: Contract): number {
  if (game === 'N') return NULL_ORDER[rankOf(c)];
  if (rankOf(c) === JACK) return 100 + suitOf(c);
  return rankOf(c);
}

export function legalCards(hand: readonly Card[], lead: Card | undefined, game: Contract): Card[] {
  if (lead === undefined) return [...hand];
  const follow = hand.filter((c) => group(c, game) === group(lead, game));
  return follow.length ? follow : [...hand];
}

/** Index (0..2) of the winning card. */
export function trickWinner(cards: readonly Card[], game: Contract): number {
  let best = 0;
  for (let i = 1; i < cards.length; i++) {
    const g = group(cards[i], game);
    const b = group(cards[best], game);
    if (g === b ? strength(cards[i], game) > strength(cards[best], game) : g === 4 && game !== 'N') best = i;
  }
  return best;
}

/**
 * Do two cards of one hand do exactly the same job? True if they count the same and every card
 * ranking between them is `gone`: in the same hand, or out of play.
 */
export function interchangeable(a: Card, b: Card, game: Contract, gone: ReadonlySet<Card>): boolean {
  if (group(a, game) !== group(b, game)) return false;
  if (game !== 'N' && pointsOf(a) !== pointsOf(b)) return false;
  const [low, high] = [strength(a, game), strength(b, game)].sort((x, y) => x - y);
  return fullDeck().every((c) => gone.has(c) || group(c, game) !== group(a, game) || strength(c, game) <= low || strength(c, game) >= high);
}

/** Number of matadors ("mit" / "ohne" n). `cards` = the declarer's ten cards plus the skat. */
export function matadors(cards: readonly Card[], game: Contract): { count: number; withTop: boolean } {
  const trumps = [31, 23, 15, 7];
  if (game !== 'G' && game !== 'N') {
    const base = SUITS.indexOf(game) * 8;
    for (let r = 6; r >= 0; r--) trumps.push(base + r);
  }
  const has = new Set(cards);
  const withTop = has.has(31);
  let count = 0;
  while (count < trumps.length && has.has(trumps[count]) === withTop) count++;
  return { count, withTop };
}

/** Display order: trumps first (or plain suits in null), strongest first, suits by colour. */
export function sortHand(hand: readonly Card[], game: Contract | null): Card[] {
  const g = game ?? 'G';
  const suitRank = [0, 2, 1, 3]; // black and red alternate
  const key = (c: Card) => (group(c, g) === 4 ? 1000 : suitRank[suitOf(c)] * 100) + strength(c, g);
  return [...hand].sort((a, b) => key(b) - key(a));
}
