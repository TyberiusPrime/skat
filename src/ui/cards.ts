// French cards drawn as SVG, with the German indices B D K A.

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

/** Put once into the page; everything else refers to these symbols. */
export const symbols = `<svg width="0" height="0" style="position:absolute" aria-hidden="true">${SHAPES.map(
  (d, i) => `<symbol id="s${i}" viewBox="0 0 100 100"><path d="${d}"/></symbol>`,
).join('')}</svg>`;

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

// Court cards: a framed half figure, mirrored. Headgear tells jack, queen and king apart.
const HATS: Record<string, string> = {
  B: '<path class="gold" d="M74 74Q78 50 108 52Q124 54 126 74Z"/><path class="ink" d="M112 54Q132 34 140 44Q134 58 120 62Z"/><path class="line" d="M72 75H128"/>',
  D: '<path class="hair" d="M72 100Q68 62 100 60Q132 62 128 100L134 116H66Z"/><path class="gold" d="M78 66L76 48L88 57L100 44L112 57L124 48L122 66Z"/>',
  K: '<path class="gold" d="M74 72L68 42L85 56L100 36L115 56L132 42L126 72Z"/><path class="line" d="M75 66H125"/>',
};
const BEARD = '<path class="hair" d="M81 92Q84 122 100 124Q116 122 119 92Q110 101 100 98Q90 101 81 92Z"/>';

function court(letter: string, s: number): string {
  const half =
    `<path class="ink" d="M44 140V136Q48 112 78 108L100 122L122 108Q152 112 156 136V140Z"/>` +
    `<path class="gold" d="M84 107L100 140L116 107L108 112H92Z"/>` +
    (letter === 'D' ? HATS.D : '') +
    `<ellipse class="skin" cx="100" cy="86" rx="20" ry="23"/>` +
    (letter === 'D' ? '<path class="gold" d="M78 66L76 48L88 57L100 44L112 57L124 48L122 66Z"/>' : HATS[letter]) +
    (letter === 'K' ? BEARD : '') +
    `<circle cx="92" cy="84" r="2.4"/><circle cx="108" cy="84" r="2.4"/><path class="line" d="M94 98Q100 ${letter === 'K' ? 100 : 102} 106 98"/>` +
    pip(s, 62, 62, 26);
  return (
    `<rect class="frame" x="42" y="38" width="116" height="204" rx="5"/>` +
    `<g>${half}</g><g transform="rotate(180 100 140)">${half}</g><path class="line" d="M42 140H158"/>`
  );
}

export function cardSvg(c: Card): string {
  const s = suitOf(c);
  const letter = INDEX[rankOf(c)];
  const corner = `<text x="22" y="40" class="${letter === '10' ? 'ten' : ''}">${letter}</text>${pip(s, 22, 60, 25)}`;
  let middle: string;
  if (letter === 'A') middle = pip(s, 100, 140, 96);
  else if (HATS[letter]) middle = court(letter, s);
  else middle = PIPS[letter].map(([x, y]) => pip(s, x, y, 36, y > 145)).join('');
  return `<svg class="face ${SUIT_KEYS[s]}" viewBox="0 0 200 280" aria-hidden="true"><rect class="paper" x="1" y="1" width="198" height="278" rx="13"/>${middle}<g>${corner}</g><g transform="rotate(180 100 140)">${corner}</g></svg>`;
}

export const GAME_NAMES: Record<Contract, string> = { D: 'Karo', H: 'Herz', S: 'Pik', C: 'Kreuz', G: 'Grand', N: 'Null' };

export function contractName(a: Pick<Announcement, 'game'> & Partial<Announcement>): string {
  const extra = [a.hand && 'Hand', a.ouvert ? 'ouvert' : a.schwarz ? 'Schwarz angesagt' : a.schneider && 'Schneider angesagt'];
  return [GAME_NAMES[a.game], ...extra.filter(Boolean)].join(' ');
}

