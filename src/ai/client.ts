// Main-thread side of the worker. A worker that crashed or hangs is replaced on the next request.

import type { View } from '../engine/game.ts';
import type { Memory } from './player.ts';
import type { Level } from './skatzero.ts';
import type { Decision, Hint, Message, Request } from './worker.ts';

const TIMEOUT = 60_000;

interface Running {
  worker: Worker;
  ready: Promise<void>;
}

export class Brain {
  private running: Running | null = null;
  private waiting = new Map<number, { resolve: (v: never) => void; reject: (e: Error) => void }>();
  private lastId = 0;
  private onProgress: (share: number) => void;

  constructor(onProgress: (share: number) => void) {
    this.onProgress = onProgress;
  }

  private stop(error: Error): void {
    this.running?.worker.terminate();
    this.running = null;
    for (const w of this.waiting.values()) w.reject(error);
    this.waiting.clear();
  }

  private send<T>(worker: Worker, request: Request, timeout: number): Promise<T> {
    const id = ++this.lastId;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => this.stop(new Error('Zeitüberschreitung beim Rechnen')), timeout);
      const settle = <A,>(f: (x: A) => void) => (x: A) => {
        clearTimeout(timer);
        f(x);
      };
      this.waiting.set(id, { resolve: settle(resolve) as (v: never) => void, reject: settle(reject) });
      worker.postMessage({ id, ...request });
    });
  }

  private start(): Running {
    const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = (e: MessageEvent<Message>) => {
      const m = e.data;
      if ('progress' in m) return this.onProgress(m.progress);
      const w = this.waiting.get(m.id);
      this.waiting.delete(m.id);
      if (m.ok) w?.resolve(m.value as never);
      else w?.reject(new Error(m.error));
    };
    worker.onerror = (e) => this.stop(new Error(`Rechenprozess: ${e.message || 'nicht gestartet'}`));
    const base = new URL('.', document.baseURI).href;
    // slow connections get ten minutes for the first download
    return { worker, ready: this.send<void>(worker, { op: 'load', base }, 600_000) };
  }

  async ready(): Promise<Worker> {
    this.running ??= this.start();
    const { worker, ready } = this.running;
    try {
      await ready;
    } catch (e) {
      if (this.running?.worker === worker) this.stop(e as Error);
      throw e;
    }
    return worker;
  }

  async decide(view: View, awaiting: 'bid' | 'hold', level: Level, memory: Memory): Promise<Decision> {
    return this.send<Decision>(await this.ready(), { op: 'decide', view, awaiting, level, memory }, TIMEOUT);
  }

  async hint(view: View): Promise<Hint> {
    return this.send<Hint>(await this.ready(), { op: 'hint', view }, TIMEOUT);
  }
}
