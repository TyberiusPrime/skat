import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { encode, type NetInput } from '../src/ai/features.ts';
import { evaluate, OBS_SIZE, parseNet, type Net, type NetName } from '../src/ai/net.ts';
import { cardFromCode, suitOf, rankOf, JACK, type Card, type Contract } from '../src/engine/cards.ts';

// Reference data produced by the original SkatZero code, see tools/make_fixtures.py
const path = process.env.FIXTURES ?? new URL('./fixtures/skatzero.json', import.meta.url);
// After the original's suit swap "diamonds with one jack" can stand for 20/22/24, which no single
// bid value reproduces in the swapped view. Those few states are left out.
const fixtures = JSON.parse(readFileSync(path, 'utf8')).filter((f: any) =>
  [1, 2].every((p) => !(f.bids[p].D && f.bid_jacks[p] === 1)),
);
const nets = new Map<NetName, Net>();
const netFor = (name: NetName) => {
  let net = nets.get(name);
  if (!net) {
    const file = readFileSync(new URL(`../public/models/${name}.bin`, import.meta.url));
    net = parseNet(name, file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength) as ArrayBuffer);
    nets.set(name, net);
  }
  return net;
};

const cards = (codes: string[]) => codes.map(cardFromCode);
// any bid that decodes to the recorded suit / jack count
function bidValue(bid: Record<string, number>, jacks: number): number {
  if (bid.N) return 23;
  const s = 'DHSC'.split('').findIndex((x) => bid[x]);
  if (s < 0) return 0;
  const value = (jacks + 1) * (9 + s);
  return jacks === 0 && s === 0 ? 18 : value;
}
const toInput = (f: any): NetInput => ({
  game: f.game,
  me: f.self,
  hand: cards(f.current_hand),
  trace: f.trace.map(([p, c]: [number, string]) => ({ p, c: cardFromCode(c) })),
  skat: cards(f.skat),
  points: f.points,
  bids: [0, 1, 2].map((p) => bidValue(f.bids[p], f.bid_jacks[p])),
  handGame: f.blind_hand,
  ouvert: f.open_hand,
  open: f.open_hand && f.self !== 0 ? cards(f.soloplayer_open_cards) : [],
  forehand: f.pos,
});
const actionsOf = (f: any): Card[][] => f.actions.map((a: string | string[]) => cards(Array.isArray(a) ? a : [a]));
const ones = (x: Uint8Array) => [...x.keys()].filter((i) => x[i]);

test('features match the original encoding bit by bit', () => {
  for (const f of fixtures) {
    const e = encode(toInput(f), OBS_SIZE);
    assert.deepEqual(ones(e.obs), f.obs);
    assert.deepEqual(ones(e.history), f.history);
  }
});

test('network values and chosen moves match onnxruntime', () => {
  let regret = 0;
  let worst = 0;
  let same = 0;
  let error = 0;
  let count = 0;
  for (const f of fixtures) {
    const e = encode(toInput(f), OBS_SIZE);
    const mine = evaluate(netFor(e.net), e.obs, e.history, actionsOf(f).map((a) => a.map(e.slot)));
    const pick = mine.indexOf(Math.max(...mine));
    const loss = (Math.max(...f.values) - f.values[pick]) * (f.self ? 4 : 1);
    same += loss === 0 ? 1 : 0;
    regret += loss;
    worst = Math.max(worst, loss);
    mine.forEach((v, i) => (error += Math.abs(v - f.values[i])));
    count += mine.length;
  }
  const n = fixtures.length;
  console.log(`${n} states: same move ${((100 * same) / n).toFixed(1)} %, mean regret ${(regret / n).toFixed(3)}, worst ${worst.toFixed(2)}, mean |error| ${(error / count).toFixed(3)}`);
  assert.ok(regret / n < 0.3, 'quantisation must not cost playing strength');
  assert.ok(error / count < 2);
});

test('suit games are played alike whatever the trump suit is', () => {
  const f = fixtures.filter((x: any) => x.game === 'D')[5];
  const base = toInput(f);
  const run = (input: NetInput, actions: Card[][]) => {
    const e = encode(input, OBS_SIZE);
    return evaluate(netFor(e.net), e.obs, e.history, actions.map((a) => a.map(e.slot)));
  };
  const swap = (c: Card) => (rankOf(c) === JACK ? c : suitOf(c) === 0 ? 24 + rankOf(c) : suitOf(c) === 3 ? rankOf(c) : c);
  const input = { ...base, bids: [0, 0, 0] };
  const swapped: NetInput = {
    ...input,
    game: 'C' as Contract,
    hand: input.hand.map(swap),
    skat: input.skat.map(swap),
    trace: input.trace.map(({ p, c }) => ({ p, c: swap(c) })),
  };
  assert.deepEqual(run(swapped, actionsOf(f).map((a) => a.map(swap))), run(input, actionsOf(f)));
});

test('the JavaScript fallback computes the same as the SIMD kernel', () => {
  const load = (simd: boolean) => {
    const file = readFileSync(new URL('../public/models/G_1.bin', import.meta.url));
    return parseNet('G_1', file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength) as ArrayBuffer, simd);
  };
  const [simd, plain] = [load(true), load(false)];
  for (const f of fixtures.filter((x: any) => x.game === 'G' && x.self === 1).slice(0, 10)) {
    const e = encode(toInput(f), OBS_SIZE);
    const actions = actionsOf(f).map((a) => a.map(e.slot));
    const a = evaluate(simd, e.obs, e.history, actions);
    const b = evaluate(plain, e.obs, e.history, actions);
    a.forEach((v, i) => assert.ok(Math.abs(v - b[i]) < 0.01, `${v} / ${b[i]}`));
  }
});
