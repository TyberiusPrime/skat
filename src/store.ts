// Everything that survives closing the browser. One localStorage entry, written after every action.

import type { Memory } from './ai/player.ts';
import type { Level } from './ai/skatzero.ts';
import type { Contract } from './engine/cards.ts';
import { type GameState, type Player } from './engine/game.ts';
import { log } from './log.ts';

export const SERIES = 36; // deals in a tournament series with three players

export interface Settings {
  level: Level;
  speed: 'langsam' | 'normal' | 'schnell';
  confirm: boolean; // second tap plays the card
  fourColours: boolean;
}

/** One line of the score list; `scores` are the Seeger-Fabian points of this deal. */
export interface Entry {
  declarer: Player | -1;
  title: string;
  won: boolean;
  scores: number[];
}

/** One finished deal from the human player's point of view. */
export interface Played {
  at: number;
  level: Level;
  role: 'solo' | 'defender' | 'passed';
  game: Contract | null;
  won: boolean;
  score: number;
  hints: number;
}

export interface Saved {
  version: 1;
  settings: Settings;
  series: Entry[];
  state: GameState | null;
  memory: Memory[];
  hints: number;
  history: Played[];
}

const KEY = 'skat.v1';
const HISTORY_LIMIT = 10_000;

const fresh = (): Saved => ({
  version: 1,
  settings: { level: 'mittel', speed: 'normal', confirm: false, fourColours: false },
  series: [],
  state: null,
  memory: [{}, {}, {}],
  hints: 0,
  history: [],
});

export function load(): Saved {
  const base = fresh();
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return base;
    const data = JSON.parse(raw) as Partial<Saved>;
    if (data.version !== 1) throw new Error(`Version ${data.version}`);
    return { ...base, ...data, settings: { ...base.settings, ...data.settings } };
  } catch (e) {
    log('FEHLER Speicherstand', e);
    try {
      localStorage.setItem(`${KEY}.defekt`, localStorage.getItem(KEY) ?? ''); // keep it for a rescue
    } catch {
      /* no storage at all */
    }
    return base;
  }
}

let warned = false;
export function save(data: Saved): void {
  if (data.history.length > HISTORY_LIMIT) data.history = data.history.slice(-HISTORY_LIMIT);
  try {
    localStorage.setItem(KEY, JSON.stringify(data));
  } catch (e) {
    if (!warned) log('FEHLER Speichern', e);
    warned = true;
  }
}
