// Inference for SkatZero's networks: one LSTM over the ten tricks, then six dense layers.
//
// Inputs are 0/1 vectors with few ones, and ReLU zeroes most hidden values. Weights are therefore
// stored by input column and zero inputs are skipped. The inner loop runs as WebAssembly SIMD
// (kernel/kernel.c); browsers without it use the equivalent JavaScript loop.

import { KERNEL } from './kernel/kernel.wasm.ts';

export type NetName = `${'D' | 'G' | 'N'}_${0 | 1 | 2}`;

const HISTORY = 105;
const LSTM = 128;
const GATES = 4 * LSTM;
const HIDDEN = 512;
const CARDS = 32;
export const OBS_SIZE: Record<NetName, number> = {
  D_0: 555, D_1: 573, D_2: 573, G_0: 555, G_1: 573, G_2: 573, N_0: 314, N_1: 364, N_2: 364,
};

/** out[] += x[] · weights; all positions are indices into the network's float memory. */
type Accumulate = (out: number, x: number, nIn: number, weights: number, nOut: number, relu: boolean) => void;

interface Dense {
  weights: number;
  bias: number;
  nIn: number;
  nOut: number;
}

export interface Net {
  obsSize: number;
  mem: Float32Array;
  accumulate: Accumulate;
  w: Dense;
  r: Dense;
  layers: Dense[];
  /** scratch space */
  input: number;
  shared: number;
  hidden: [number, number];
  /** LSTM output for an empty history, which all bidding evaluations share */
  empty: Float32Array | null;
}

const RESERVED = 0x20000; // bytes at the start of the memory left to the kernel's stack

let kernelModule: WebAssembly.Module | null | undefined;
function loadKernel(): WebAssembly.Module | null {
  if (kernelModule !== undefined) return kernelModule;
  try {
    kernelModule = new WebAssembly.Module(Uint8Array.from(atob(KERNEL), (c) => c.charCodeAt(0)));
  } catch {
    kernelModule = null; // no WebAssembly or no SIMD
  }
  return kernelModule;
}

function createMemory(floats: number, simd: boolean): { mem: Float32Array; accumulate: Accumulate } {
  const bytes = RESERVED + 4 * floats;
  const module = simd ? loadKernel() : null;
  if (module) {
    const memory = new WebAssembly.Memory({ initial: Math.ceil(bytes / 0x10000) });
    const { exports } = new WebAssembly.Instance(module, { env: { memory } });
    const run = exports.accumulate as (o: number, x: number, n: number, w: number, m: number, relu: number) => void;
    return {
      mem: new Float32Array(memory.buffer),
      accumulate: (o, x, n, w, m, relu) => run(4 * o, 4 * x, n, 4 * w, m, relu ? 1 : 0),
    };
  }
  const mem = new Float32Array(bytes / 4);
  return { mem, accumulate: (o, x, n, w, m, relu) => accumulateJs(mem, o, x, n, w, m, relu) };
}

function accumulateJs(mem: Float32Array, out: number, x: number, nIn: number, weights: number, nOut: number, relu: boolean): void {
  const col = [0, 0, 0, 0];
  const v = [0, 0, 0, 0];
  let k = 0;
  for (let i = 0; i < nIn; i++) {
    const value = mem[x + i];
    if (value === 0 || (relu && value < 0)) continue;
    v[k] = value;
    col[k++] = weights + i * nOut;
    if (k < 4) continue;
    k = 0;
    const [v0, v1, v2, v3] = v;
    const [c0, c1, c2, c3] = col;
    for (let j = 0; j < nOut; j++) mem[out + j] += v0 * mem[c0 + j] + v1 * mem[c1 + j] + v2 * mem[c2 + j] + v3 * mem[c3 + j];
  }
  for (let n = 0; n < k; n++) for (let j = 0; j < nOut; j++) mem[out + j] += v[n] * mem[col[n] + j];
}

/** Read a file written by tools/convert_models.py. */
export function parseNet(name: NetName, buffer: ArrayBuffer, simd = true): Net {
  const obsSize = OBS_SIZE[name];
  const sizes = [LSTM + obsSize + CARDS, HIDDEN, HIDDEN, HIDDEN, HIDDEN, HIDDEN, 1];
  let floatCount = (HISTORY + LSTM) * GATES + GATES + sizes[0] + 3 * HIDDEN;
  for (let i = 0; i < 6; i++) floatCount += (sizes[i] + 1) * sizes[i + 1];
  const { mem, accumulate } = createMemory(floatCount, simd);

  let at = RESERVED / 4;
  let offset = 0;
  const reserve = (n: number) => (at += n) - n;
  const floats = (n: number) => {
    const out = new Float32Array(buffer, offset, n);
    offset += 4 * n;
    return out;
  };
  const matrix = (nIn: number, nOut: number) => {
    const scale = floats(nOut);
    const raw = new Int8Array(buffer, offset, nIn * nOut);
    offset += Math.ceil(raw.length / 4) * 4;
    const position = reserve(raw.length);
    for (let i = 0; i < raw.length; i++) mem[position + i] = raw[i] * scale[i % nOut];
    return position;
  };
  const bias = (values: Float32Array) => {
    const position = reserve(values.length);
    mem.set(values, position);
    return position;
  };

  const w = matrix(HISTORY, GATES);
  const r = matrix(LSTM, GATES);
  const wBias = floats(GATES);
  const rBias = floats(GATES);
  const gateBias = bias(wBias.map((v, i) => v + rBias[i]));
  const layers: Dense[] = [];
  for (let i = 0; i < 6; i++) {
    const weights = matrix(sizes[i], sizes[i + 1]);
    layers.push({ weights, bias: bias(floats(sizes[i + 1])), nIn: sizes[i], nOut: sizes[i + 1] });
  }
  if (offset !== buffer.byteLength) throw new Error(`Modell ${name}: ${buffer.byteLength} Bytes, erwartet ${offset}`);
  return {
    obsSize,
    mem,
    accumulate,
    w: { weights: w, bias: gateBias, nIn: HISTORY, nOut: GATES },
    r: { weights: r, bias: gateBias, nIn: LSTM, nOut: GATES },
    layers,
    input: reserve(sizes[0]),
    shared: reserve(HIDDEN),
    hidden: [reserve(HIDDEN), reserve(HIDDEN)],
    empty: null,
  };
}

const sigmoid = (v: number) => 1 / (1 + Math.exp(-v));

function runLstm(net: Net, history: Uint8Array): Float32Array {
  const { mem, accumulate, w, r, input } = net;
  const [g] = net.hidden;
  const h = new Float32Array(LSTM);
  const c = new Float32Array(LSTM);
  for (let t = 0; t < history.length; t += HISTORY) {
    mem.copyWithin(g, w.bias, w.bias + GATES);
    mem.set(history.subarray(t, t + HISTORY), input);
    accumulate(g, input, HISTORY, w.weights, GATES, false);
    mem.set(h, input);
    accumulate(g, input, LSTM, r.weights, GATES, false);
    for (let j = 0; j < LSTM; j++) {
      // ONNX gate order: input, output, forget, cell
      c[j] = sigmoid(mem[g + 2 * LSTM + j]) * c[j] + sigmoid(mem[g + j]) * Math.tanh(mem[g + 3 * LSTM + j]);
      h[j] = sigmoid(mem[g + LSTM + j]) * Math.tanh(c[j]);
    }
  }
  return h;
}

/** Value of each action; an action is the list of its card slots (one card, or two when discarding). */
export function evaluate(net: Net, obs: Uint8Array, history: Uint8Array, actions: number[][]): number[] {
  if (obs.length !== net.obsSize) throw new Error(`${obs.length} Merkmale statt ${net.obsSize}`);
  const { mem, accumulate, layers, shared, input } = net;
  const lstm = history.some((v) => v) ? runLstm(net, history) : (net.empty ??= runLstm(net, history));
  const [first] = layers;
  const last = layers[5];
  mem.copyWithin(shared, first.bias, first.bias + HIDDEN);
  mem.set(lstm, input);
  mem.set(obs, input + LSTM);
  accumulate(shared, input, LSTM + obs.length, first.weights, HIDDEN, false);

  return actions.map((slots) => {
    let x = net.hidden[0];
    mem.copyWithin(x, shared, shared + HIDDEN);
    for (const slot of slots) {
      const column = first.weights + (LSTM + net.obsSize + slot) * HIDDEN;
      for (let j = 0; j < HIDDEN; j++) mem[x + j] += mem[column + j];
    }
    for (let i = 1; i < 5; i++) {
      const out = net.hidden[i % 2];
      mem.copyWithin(out, layers[i].bias, layers[i].bias + HIDDEN);
      accumulate(out, x, HIDDEN, layers[i].weights, HIDDEN, true);
      x = out;
    }
    let value = mem[last.bias];
    for (let j = 0; j < HIDDEN; j++) if (mem[x + j] > 0) value += mem[x + j] * mem[last.weights + j];
    return value;
  });
}
