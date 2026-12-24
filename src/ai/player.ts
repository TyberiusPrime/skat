// One decision of a computer player, whatever the phase.

import type { Action, View } from '../engine/game.ts';
import { nextBid } from '../engine/game.ts';
import { announce, bidLimit, choosePlay, chooseGame, handOrSkat, LEVELS, type HandAdvice, type Level, type Nets } from './skatzero.ts';

/** What a player has made up their mind about during one deal. */
export interface Memory {
  limit?: number;
  advice?: HandAdvice;
}

export function decide(nets: Nets, v: View, awaiting: 'bid' | 'hold', level: Level, memory: Memory, random: () => number = Math.random): Action {
  switch (v.phase) {
    case 'bid': {
      memory.limit ??= bidLimit(nets, v, level, random);
      if (awaiting === 'hold') return { t: memory.limit >= v.bidValue ? 'hold' : 'pass' };
      return { t: memory.limit >= (nextBid(v.bidValue) ?? Infinity) ? 'bid' : 'pass' };
    }
    case 'skat':
      memory.advice = handOrSkat(nets, v, LEVELS[level].skats, random);
      return { t: memory.advice.hand ? 'hand' : 'pickup' };
    case 'declare':
      if (v.hand.length === 10) {
        memory.advice ??= handOrSkat(nets, v, LEVELS[level].skats, random);
        return { t: 'declare', contract: announce(memory.advice.choice, true) };
      }
      return { t: 'declare', ...chooseGame(nets, v, level, random) };
    case 'play':
      return { t: 'play', card: choosePlay(nets, v, level, random) };
    default:
      throw new Error(`Kein Zug in Phase ${v.phase}`);
  }
}
