// Computer against computer: checks that deals finish and measures strength and speed.
// usage: node scripts/selfplay.ts <deals> <level> [<level> <level>]   (one level per seat)

import { readFileSync } from 'node:fs';
import { decide, type Memory } from '../src/ai/player.ts';
import { parseNet, OBS_SIZE, type NetName } from '../src/ai/net.ts';
import type { Level, Nets } from '../src/ai/skatzero.ts';
import { apply, newDeal, viewFor, type Player } from '../src/engine/game.ts';

const names = Object.keys(OBS_SIZE) as NetName[];
const nets = Object.fromEntries(
  names.map((n) => {
    const file = readFileSync(new URL(`../public/models/${n}.bin`, import.meta.url));
    return [n, parseNet(n, file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength) as ArrayBuffer)];
  }),
) as Nets;

const deals = Number(process.argv[2] ?? 20);
const given = process.argv.slice(3) as Level[];
const seats: Level[] = given.length === 3 ? given : Array(3).fill(given[0] ?? 'schwer');
let seed = Number(process.env.SEED ?? 1);
const random = () => {
  // mulberry32
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

const total = [0, 0, 0];
const declared = [0, 0, 0];
const won = [0, 0, 0];
const games: Record<string, number> = {};
const time: Record<string, { n: number; sum: number; max: number }> = {};
let passed = 0;
let overbid = 0;
for (let i = 0; i < deals; i++) {
  let s = newDeal((i % 3) as Player, random);
  const memory: Memory[] = [{}, {}, {}];
  while (s.phase !== 'done' && s.phase !== 'passed') {
    const p = s.turn;
    const start = performance.now();
    const action = decide(nets, viewFor(s, p), s.bidding.awaiting, seats[p], memory[p], random);
    const ms = performance.now() - start;
    const t = (time[s.phase] ??= { n: 0, sum: 0, max: 0 });
    t.n++;
    t.sum += ms;
    t.max = Math.max(t.max, ms);
    s = apply(s, action);
  }
  if (s.phase === 'passed') {
    passed++;
    continue;
  }
  const d = s.declarer as Player;
  declared[d]++;
  if (s.result!.won) won[d]++;
  if (s.result!.overbid) overbid++;
  for (const p of [0, 1, 2]) total[p] += s.result!.scores[p];
  const a = s.contract!;
  const name = a.game + (a.hand ? ' Hand' : '') + (a.ouvert ? ' ouvert' : '');
  games[name] = (games[name] ?? 0) + 1;
}
for (const p of [0, 1, 2]) {
  console.log(`${seats[p]}: ${(total[p] / deals).toFixed(1)} Punkte/Spiel, Alleinspiel ${((100 * declared[p]) / deals).toFixed(0)} %, davon gewonnen ${((100 * won[p]) / (declared[p] || 1)).toFixed(0)} %`);
}
console.log(`eingepasst: ${passed}/${deals}, überreizt: ${overbid}`, games);
for (const [phase, t] of Object.entries(time)) console.log(`${phase}: Ø ${(t.sum / t.n).toFixed(0)} ms, max ${t.max.toFixed(0)} ms`);
