// Looking back at a finished deal: all hands open, card by card, next to the list of tricks.

import { type Card, rankOf, sortHand, suitOf, sumPoints, trickWinner } from '../engine/cards.ts';
import type { GameState, Play, Player } from '../engine/game.ts';
import { cardName, cardSvg, contractName, INDEX, SUIT_KEYS } from './cards.ts';

export interface Trick {
  plays: Play[];
  winner: Player;
  points: number;
  /** card points so far, [declarer incl. skat, defenders] */
  total: [number, number];
}

/** One position of the review. */
export interface Step {
  /** the cards each player held at the start of this part of the deal */
  hands: Card[][];
  skat: Card[];
  /** number of cards played */
  played: number;
  kind: 'dealt' | 'discarded' | 'play';
}

export function tricksPlayed(s: GameState): Trick[] {
  const total: [number, number] = [sumPoints(s.skat), 0];
  const tricks: Trick[] = [];
  for (let i = 0; i + 3 <= s.trace.length; i += 3) {
    const plays = s.trace.slice(i, i + 3);
    const cards = plays.map((x) => x.c);
    const winner = plays[trickWinner(cards, s.contract!.game)].p;
    const points = sumPoints(cards);
    total[winner === s.declarer ? 0 : 1] += points;
    tricks.push({ plays, winner, points, total: [...total] });
  }
  return tricks;
}

export function reviewSteps(s: GameState): Step[] {
  const hands = s.hands.map((hand, p) => [...hand, ...s.trace.filter((x) => x.p === p).map((x) => x.c)]);
  if (!s.contract) return [{ hands, skat: s.skat, played: 0, kind: 'dealt' }];
  const steps: Step[] = [];
  if (s.contract.hand) steps.push({ hands, skat: s.skat, played: 0, kind: 'dealt' });
  else {
    // deals saved by older versions do not know what the skat was
    if (s.dealt) {
      const before = hands.map((hand, p) => (p === s.declarer ? [...hand, ...s.skat].filter((c) => !s.dealt!.includes(c)) : hand));
      steps.push({ hands: before, skat: s.dealt, played: 0, kind: 'dealt' });
    }
    steps.push({ hands, skat: s.skat, played: 0, kind: 'discarded' });
  }
  for (let n = 1; n <= s.trace.length; n++) steps.push({ hands, skat: s.skat, played: n, kind: 'play' });
  return steps;
}

const chip = (c: Card, classes = ''): string =>
  `<span class="chip ${SUIT_KEYS[suitOf(c)]} ${classes}" role="img" aria-label="${cardName(c)}"><b>${INDEX[rankOf(c)]}</b><svg viewBox="0 0 100 100" aria-hidden="true"><use href="#s${suitOf(c)}"/></svg></span>`;

function caption(s: GameState, step: Step, names: string[]): string {
  if (step.kind === 'dealt') return 'So wurden die Karten verteilt.';
  if (step.kind === 'discarded') return `${names[s.declarer]} ${s.declarer === 0 ? 'hast' : 'hat'} den Skat aufgenommen und gedrückt.`;
  const { p, c } = s.trace[step.played - 1];
  const text = `Stich ${Math.ceil(step.played / 3)}: ${names[p]} ${p === 0 ? 'spielst' : 'spielt'} ${cardName(c)}.`;
  if (step.played % 3) return text;
  const { winner, points } = tricksPlayed(s)[step.played / 3 - 1];
  return `${text} <b>${winner === 0 ? 'Dein Stich' : `Stich für ${names[winner]}`}${s.contract!.game === 'N' ? '' : `, ${points} Augen`}.</b>`;
}

function board(s: GameState, step: Step, names: string[]): string {
  const game = s.contract?.game ?? null;
  const gone = new Set(s.trace.slice(0, step.played).map((x) => x.c));
  const hand = (p: Player) => {
    const notes = [p === s.dealer && 'Geber', p === s.declarer && 'Alleinspieler', s.bids[p] ? `gereizt bis ${s.bids[p]}` : 'gepasst'];
    return `<div class="line${p === s.declarer ? ' solo' : ''}"><p><b>${names[p]}</b> <small>${notes.filter(Boolean).join(' · ')}</small></p>
      <div class="chips">${sortHand(step.hands[p], game).map((c) => chip(c, gone.has(c) ? 'gone' : '')).join('')}</div></div>`;
  };
  let middle: string;
  if (step.kind === 'play') {
    const n = Math.ceil(step.played / 3) - 1;
    const plays = s.trace.slice(3 * n, step.played);
    const winner = plays.length === 3 ? tricksPlayed(s)[n].winner : -1;
    middle = `<div class="trick">${plays.map((x) => `<div class="card at${x.p}${x.p === winner ? ' winner' : ''}">${cardSvg(x.c)}</div>`).join('')}</div>`;
  } else {
    middle = `<div class="skat"><span>${step.kind === 'dealt' ? 'Im Skat lag' : 'Gedrückt'}</span>${step.skat.map((c) => `<span class="card" role="img" aria-label="${cardName(c)}">${cardSvg(c)}</span>`).join('')}</div>`;
  }
  return `${hand(1)}${hand(2)}<div class="middle">${middle}</div>${hand(0)}<p class="caption" role="status">${caption(s, step, names)}</p>`;
}

function trickList(s: GameState, step: Step, names: string[], firstPlay: number): string {
  const points = s.contract!.game !== 'N';
  const now = Math.ceil(step.played / 3) - 1;
  const rows = tricksPlayed(s).map((t, i) => {
    const cells = [0, 1, 2].map((p) => {
      const at = t.plays.findIndex((x) => x.p === p);
      return `<td${at === 0 ? ' class="lead"' : ''}>${chip(t.plays[at].c, t.winner === p ? 'won' : '')}</td>`;
    });
    return `<tr data-do="review" data-arg="${firstPlay + 3 * i + 2}"${i === now ? ' class="now"' : ''}><td>${i + 1}</td>${cells.join('')}${points ? `<td>${t.points}</td><td>${t.total.join(' : ')}</td>` : ''}</tr>`;
  });
  const skat = points ? `<tr><td></td><td colspan="3">${s.contract!.hand ? 'Skat' : 'Gedrückt'} ${s.skat.map((c) => chip(c)).join(' ')}</td><td>${sumPoints(s.skat)}</td><td>${sumPoints(s.skat)} : 0</td></tr>` : '';
  return `<table><thead><tr><th>Stich</th>${names.map((n) => `<th>${n}</th>`).join('')}${points ? '<th>Augen</th><th>Stand</th>' : ''}</tr></thead><tbody>${skat}${rows.join('')}</tbody></table>
    <p class="note">▸ kommt heraus, Gold gewinnt den Stich.${points ? ' Stand: Alleinspieler zu Gegenspiel.' : ''} Ein Stich lässt sich antippen.</p>`;
}

/** `at` is the index into reviewSteps(). */
export function reviewHtml(s: GameState, at: number, names: string[]): string {
  const steps = reviewSteps(s);
  const step = steps[at];
  const here = `<div class="board">${board(s, step, names)}`;
  if (!s.contract) return `${here}</div>`;
  const go = (label: string, to: number, main = false) =>
    `<button data-do="review" data-arg="${to}"${main ? ' class="main"' : ''}${to < 0 || to >= steps.length || to === at ? ' disabled' : ''}>${label}</button>`;
  return `${here}<div class="steps">${go('Anfang', 0)}${go('Zurück', at - 1)}${go('Weiter', at + 1, true)}${go('Ende', steps.length - 1)}</div></div>
    <div class="tricks">${trickList(s, step, names, steps.length - s.trace.length)}</div>`;
}

export const reviewTitle = (s: GameState, names: string[]): string =>
  s.contract ? `${contractName(s.contract)}, ${names[s.declarer]}: ${s.result!.won ? 'gewonnen' : 'verloren'}` : 'Eingepasst';
