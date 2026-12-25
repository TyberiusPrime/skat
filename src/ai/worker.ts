// Loads the networks and answers questions off the main thread, so the table never freezes.

import type { Action, View } from '../engine/game.ts';
import { decide, type Memory } from './player.ts';
import { OBS_SIZE, parseNet, type NetName } from './net.ts';
import { equalise, handOrSkat, LEVELS, prospects, rateGames, ratePlays, type GameAdvice, type HandAdvice, type Level, type Nets, type Rated } from './skatzero.ts';
import { trickChance, type TrickChance } from './trick.ts';

export type Hint =
  | { t: 'bid'; limit: number; game: GameAdvice['choice'] }
  | { t: 'skat'; advice: HandAdvice }
  | { t: 'declare'; games: GameAdvice[] }
  | { t: 'play'; cards: Rated<number>[]; trick: TrickChance };

export type Request =
  | { op: 'load'; base: string }
  | { op: 'decide'; view: View; awaiting: 'bid' | 'hold'; level: Level; memory: Memory }
  | { op: 'hint'; view: View };

export interface Decision {
  action: Action;
  memory: Memory;
}

export type Message = { id: number; ok: true; value: unknown } | { id: number; ok: false; error: string } | { progress: number };

const post = (m: Message) => self.postMessage(m);
let nets: Nets | undefined;

async function loadNets(base: string): Promise<void> {
  const names = Object.keys(OBS_SIZE) as NetName[];
  let done = 0;
  const entries = await Promise.all(
    names.map(async (name) => {
      const response = await fetch(`${base}models/${name}.bin`);
      if (!response.ok) throw new Error(`Modell ${name}: HTTP ${response.status}`);
      const net = parseNet(name, await response.arrayBuffer());
      post({ progress: ++done / names.length });
      return [name, net] as const;
    }),
  );
  nets = Object.fromEntries(entries) as Nets;
}

function playHint(n: Nets, view: View): Hint {
  const cards = equalise(view, ratePlays(n, view));
  return { t: 'play', cards, trick: trickChance(n, view, cards[0].move, 60) };
}

function hint(n: Nets, view: View): Hint {
  const { skats } = LEVELS.schwer;
  switch (view.phase) {
    case 'bid': {
      const p = prospects(n, view, skats);
      return { t: 'bid', limit: p.limit, game: p.favourite };
    }
    case 'skat':
      return { t: 'skat', advice: handOrSkat(n, view, skats) };
    case 'declare':
      return view.hand.length === 10 ? { t: 'skat', advice: handOrSkat(n, view, skats) } : { t: 'declare', games: rateGames(n, view) };
    case 'play':
      return playHint(n, view);
    default:
      throw new Error(`Kein Tipp in Phase ${view.phase}`);
  }
}

async function handle(r: Request): Promise<unknown> {
  if (r.op === 'load') return loadNets(r.base);
  if (!nets) throw new Error('Modelle nicht geladen');
  if (r.op === 'hint') return hint(nets, r.view);
  const memory = { ...r.memory };
  const action = decide(nets, r.view, r.awaiting, r.level, memory);
  return { action, memory } satisfies Decision;
}

self.onmessage = async (e: MessageEvent<Request & { id: number }>) => {
  const { id } = e.data;
  try {
    post({ id, ok: true, value: await handle(e.data) });
  } catch (error) {
    post({ id, ok: false, error: error instanceof Error ? (error.stack ?? error.message) : String(error) });
  }
};
