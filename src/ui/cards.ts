// French cards as SVG, with the German indices B D K A.

import { type Card, type Contract, rankOf, suitOf } from '../engine/cards.ts';
import type { Announcement } from '../engine/game.ts';

export const SUIT_KEYS = ['karo', 'herz', 'pik', 'kreuz'] as const;
export const SUIT_NAMES = ['Karo', 'Herz', 'Pik', 'Kreuz'];
export const INDEX = ['7', '8', '9', 'D', 'K', '10', 'A', 'B'];
const RANK_NAMES = ['7', '8', '9', 'Dame', 'König', '10', 'Ass', 'Bube'];

export const cardName = (c: Card): string => `${SUIT_NAMES[suitOf(c)]} ${RANK_NAMES[rankOf(c)]}`;

// each symbol fills a 100 x 100 box
const SHAPES = [
  'M50 3C60 22 74 38 88 50C74 62 60 78 50 97C40 78 26 62 12 50C26 38 40 22 50 3Z',
  'M50 95C38 76 6 58 6 31C6 14 18 6 29 6C39 6 47 13 50 23C53 13 61 6 71 6C82 6 94 14 94 31C94 58 62 76 50 95Z',
  'M50 4C60 22 93 40 93 64C93 78 82 85 72 85C64 85 57 81 53 74C54 84 58 91 66 96H34C42 91 46 84 47 74C43 81 36 85 28 85C18 85 7 78 7 64C7 40 40 22 50 4Z',
  'M50 4C62 4 71 13 71 24C71 32 67 38 62 42C66 40 70 39 74 39C86 39 95 48 95 60C95 72 86 81 74 81C65 81 57 76 53 68C54 81 58 90 67 96H33C42 90 46 81 47 68C43 76 35 81 26 81C14 81 5 72 5 60C5 48 14 39 26 39C30 39 34 40 38 42C33 38 29 32 29 24C29 13 38 4 50 4Z',
];

export const suitIcon = (s: number): string => `<svg class="suit ${SUIT_KEYS[s]}" aria-hidden="true"><use href="#s${s}"/></svg>`;

const pip = (s: number, x: number, y: number, size: number, flip = false): string =>
  `<use href="#s${s}" x="${x - size / 2}" y="${y - size / 2}" width="${size}" height="${size}"${flip ? ` transform="rotate(180 ${x} ${y})"` : ''}/>`;

const L = 72, M = 100, R = 128;
const PIPS: Record<string, [number, number][]> = {
  '7': [[L, 62], [R, 62], [M, 101], [L, 140], [R, 140], [L, 218], [R, 218]],
  '8': [[L, 62], [R, 62], [M, 101], [L, 140], [R, 140], [M, 179], [L, 218], [R, 218]],
  '9': [[L, 62], [R, 62], [L, 114], [R, 114], [M, 140], [L, 166], [R, 166], [L, 218], [R, 218]],
  '10': [[L, 62], [R, 62], [M, 88], [L, 114], [R, 114], [L, 166], [R, 166], [M, 192], [L, 218], [R, 218]],
};

/** Put once into the page; everything else refers to these symbols. */
export const symbols = `<svg width="0" height="0" style="position:absolute" aria-hidden="true">${SHAPES.map(
  (d, i) => `<symbol id="s${i}" viewBox="0 0 100 100"><path d="${d}"/></symbol>`,
).join('')}</svg>`;

// Court cards: the upper half of a picture, shown twice, see faces.ts.
const COURT: Record<string, string> = { B: 'J', D: 'Q', K: 'K' };
export const COURT_CARDS = Object.values(COURT).flatMap((rank) => ['D', 'H', 'S', 'C'].map((suit) => suit + rank));
const FRAME = '<path class="belt" d="M40 136H160V144H40Z"/><rect class="frame" x="40" y="20" width="120" height="240" rx="3"/>';

export function cardSvg(c: Card): string {
  const s = suitOf(c);
  const letter = INDEX[rankOf(c)];
  const corner = `<text x="21" y="40" class="${letter === '10' ? 'ten' : ''}">${letter}</text>${pip(s, 21, 60, 25)}`;
  let middle: string;
  if (letter === 'A') middle = pip(s, 100, 140, 96);
  else if (COURT[letter]) middle = FRAME;
  else middle = PIPS[letter].map(([x, y]) => pip(s, x, y, 36, y > 145)).join('');
  const svg = (classes: string) =>
    `<svg${classes} viewBox="0 0 200 280" aria-hidden="true"><rect class="paper" x="1" y="1" width="198" height="278" rx="13"/>${middle}<g>${corner}</g><g transform="rotate(180 100 140)">${corner}</g></svg>`;
  if (!COURT[letter]) return svg(` class="face ${SUIT_KEYS[s]}"`);
  const half = `<court-picture name="${'DHSC'[s]}${COURT[letter]}"></court-picture>`;
  return `<span class="face court ${SUIT_KEYS[s]}">${half}${half}${svg('')}</span>`;
}

export const GAME_NAMES: Record<Contract, string> = { D: 'Karo', H: 'Herz', S: 'Pik', C: 'Kreuz', G: 'Grand', N: 'Null' };

export function contractName(a: Pick<Announcement, 'game'> & Partial<Announcement>): string {
  const extra = [a.hand && 'Hand', a.ouvert ? 'ouvert' : a.schwarz ? 'Schwarz angesagt' : a.schneider && 'Schneider angesagt'];
  return [GAME_NAMES[a.game], ...extra.filter(Boolean)].join(' ');
}

